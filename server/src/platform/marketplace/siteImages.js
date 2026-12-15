// Site images: the platform's own pictures (sign-in/sign-up photos, home page banner, category
// photos that also serve as "Example photo" fallbacks). NOT business photos: shop covers, logos
// and item photos belong to each business and are never set here.
//
// Storage: one PlatformSetting row (key "site.images", value { slot: "/uploads/..." }). Only
// REPLACED slots are stored; a slot that isn't stored shows the built-in photo bundled with the
// web app (client/src/lib/siteImages.js). No row, or an unreadable row = every built-in photo,
// so the site never depends on this module to render.
//
// Who: the Platform Owner, or an administrator holding "website.manage" (Admin Portal → Website).
// Every change needs a fresh two-factor check (route), a reason, and is audited.
import prisma from "../../utils/prisma.js";
import fs from "node:fs/promises";
import { AppError } from "../../utils/errors.js";
import * as audit from "../audit.js";
import { authorize, auditActor, auditDetails, parseReason } from "../actors.js";
import { storeImage, deleteImageKitFile } from "../../services/imageKit.js";
import { routineReason } from "../reasons.js";

const KEY = "site.images";
const PERMISSION = "website.manage";

/** Every slot that can be replaced. Keep in step with client/src/lib/siteImages.js. */
export const SLOTS = [
  { key: "auth.login", group: "Sign-in & sign-up", label: "Log in page" },
  { key: "auth.admin", group: "Sign-in & sign-up", label: "Admin Portal recovery page" },
  { key: "auth.register.shop", group: "Sign-in & sign-up", label: "Sign up: “I want to shop”" },
  { key: "auth.register.sell", group: "Sign-in & sign-up", label: "Sign up: “I want to sell”" },
  { key: "home.hero.1", group: "Home page", label: "Top banner, large photo" },
  { key: "home.hero.2", group: "Home page", label: "Top banner, top-right photo" },
  { key: "home.hero.3", group: "Home page", label: "Top banner, bottom-right photo" },
  { key: "home.sell.1", group: "Home page", label: "“Sell on IsokoHub”, large photo" },
  { key: "home.sell.2", group: "Home page", label: "“Sell on IsokoHub”, small photo 1" },
  { key: "home.sell.3", group: "Home page", label: "“Sell on IsokoHub”, small photo 2" },
  ...[
    ["welding", "Welding & metal fabrication"],
    ["hardware", "Hardware & construction"],
    ["furniture", "Furniture & carpentry"],
    ["electronics", "Electronics & phones"],
    ["fashion", "Fashion & clothing"],
    ["shoes", "Shoes & bags"],
    ["beauty", "Beauty & personal care"],
    ["groceries", "Groceries & general stores"],
    ["services", "Services"],
    ["food", "Restaurants & food"],
    ["other", "Other businesses"],
  ].map(([k, label]) => ({ key: `category.${k}`, group: "Category photos (also the “Example photo”)", label })),
];
const SLOT_KEYS = new Set(SLOTS.map((s) => s.key));

const UPLOAD_RE = /^\/uploads\/[\w.-]+\.(jpg|png|webp)$/;

async function readMap(db = prisma) {
  const row = await db.platformSetting.findUnique({ where: { key: KEY } });
  const v = row?.value;
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  // only known slots with a well-formed upload path ever leave this module
  return Object.fromEntries(Object.entries(v).flatMap(([k, item]) => {
    const entry = typeof item === "string" ? { url: item, fileId: null, provider: null } : item;
    return SLOT_KEYS.has(k) && typeof entry?.url === "string" && (UPLOAD_RE.test(entry.url) || /^https:\/\//.test(entry.url)) ? [[k, { url: entry.url, fileId: entry.fileId || null, provider: entry.provider || null }]] : [];
  }));
}

let cache = null;
const TTL_MS = 30_000;

/** Public: { images: { slot: "/uploads/..." } } for replaced slots only. Never throws. */
export async function publicImages() {
  if (cache && cache.at > Date.now() - TTL_MS) return { images: cache.images };
  try {
    const stored = await readMap();
    const images = Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, v.url]));
    cache = { images, at: Date.now() };
    return { images };
  } catch {
    return { images: cache?.images || {} };
  }
}

/** Admin Portal: every slot with its replacement (or null = built-in photo). */
export async function list(actor) {
  authorize(actor, { permission: PERMISSION });
  const [map, row] = await Promise.all([readMap(), prisma.platformSetting.findUnique({ where: { key: KEY } })]);
  return {
    slots: SLOTS.map((s) => ({ ...s, url: map[s.key]?.url || null })),
    changedAt: row?.updated_at ?? null,
  };
}

function slotOf(raw) {
  const key = String(raw || "");
  if (!SLOT_KEYS.has(key)) throw new AppError("Unknown image.", 404, "NOT_FOUND");
  return key;
}

async function write(actor, slot, url, reason, req) {
  let previous = null;
  await prisma.$transaction(async (tx) => {
    const map = await readMap(tx);
    previous = map[slot] || null;
    if (url) map[slot] = url;
    else delete map[slot];
    const by = auditActor(actor).id;
    await tx.platformSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: map, updated_by_id: by }, update: { value: map, updated_by_id: by } });
    await audit.record(
      {
        actor: auditActor(actor),
        action: url ? "site_image.replaced" : "site_image.reset",
        target: { type: "SiteImage", id: slot },
        reason,
        details: auditDetails(actor, { slot, before: previous, after: url }),
        req,
      },
      tx,
    );
  });
  cache = null;
  return previous;
}

/** Replace one slot with an uploaded file (already saved and byte-checked by the route). */
export async function replace(actor, rawSlot, file, rawReason, req = null) {
  let stored = null;
  let committed = false;
  try {
    authorize(actor, { permission: PERMISSION, kind: "change" });
    const slot = slotOf(rawSlot);
    if (!file) throw new AppError("Choose an image (JPG, PNG or WebP, up to 4 MB).", 400, "VALIDATION");
    const reason = await routineReason(rawReason);
    stored = await storeImage(file, "banners");
    const previous = await write(actor, slot, stored, reason, req);
    committed = true;
    stored = null;
    if (previous?.fileId) await deleteImageKitFile(previous.fileId);
    return list(actor);
  } catch (err) {
    if (file?.path) fs.unlink(file.path).catch(() => {});
    if (!committed && stored?.fileId) await deleteImageKitFile(stored.fileId).catch(() => {});
    throw err;
  }
}

/** Back to the built-in photo. */
export async function reset(actor, rawSlot, rawReason, req = null) {
  authorize(actor, { permission: PERMISSION, kind: "change" });
  const slot = slotOf(rawSlot);
  const reason = await routineReason(rawReason);
  const previous = await write(actor, slot, null, reason, req);
  if (previous?.fileId) await deleteImageKitFile(previous.fileId);
  return list(actor);
}
