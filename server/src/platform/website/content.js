// Website page content: photos, videos and text blocks the Owner (or an administrator holding
// "website.manage") places in fixed SPOTS on the public pages. Spots are fixed on purpose: a
// block can only appear where the page has room for it, so it can never break a page's layout.
//
// Storage (no migration): two PlatformSetting rows.
//   "site.content"  { spots: { "home.top": [block, …], … } }   the published blocks
//   "site.media"    { items: [mediaItem, …] }                   the media library
// Missing or unreadable rows = no blocks: the pages look exactly as they do without this module.
//
// Every write is validated field by field (unknown fields are dropped), needs the
// "website.content" unlock (route), and is audited.
import fs from "node:fs";
import crypto from "node:crypto";
import prisma from "../../utils/prisma.js";
import { AppError } from "../../utils/errors.js";
import * as audit from "../audit.js";
import { authorize, auditActor, auditDetails, parseReason } from "../actors.js";
import { storeImage, deleteImageKitFile } from "../../services/imageKit.js";
import { routineReason } from "../reasons.js";

const CONTENT_KEY = "site.content";
const MEDIA_KEY = "site.media";
export const PERMISSION = "website.manage";

/** Pages and their spots. Keep in step with the <PageSpot> tags in the client pages. */
export const PAGES = [
  {
    key: "home",
    label: "Home page",
    path: "/",
    layout: [
      "B:Top of the page (search and banner photos)",
      "S:home.top",
      "B:How it works (visitors only)",
      "B:Categories",
      "S:home.after_categories",
      "B:Featured products",
      "B:Featured local businesses",
      "S:home.after_businesses",
      "B:Collections, new arrivals, most ordered and category rows",
      "B:Bring your business to IsokoHub (visitors only)",
      "S:home.bottom",
    ],
    spots: {
      "home.top": "Under the top of the page",
      "home.after_categories": "After the categories",
      "home.after_businesses": "After featured businesses",
      "home.bottom": "End of the page",
    },
  },
  {
    key: "shops",
    label: "Shops & categories page",
    path: "/shops",
    layout: ["B:Category banner (when a category is chosen)", "S:shops.top", "B:Search, filters and shop cards", "S:shops.bottom"],
    spots: { "shops.top": "Above the shop list", "shops.bottom": "Under the shop list" },
  },
  {
    key: "products",
    label: "Products & services page",
    path: "/products",
    layout: ["B:Title and search", "S:products.top", "B:Filters and products", "S:products.bottom"],
    spots: { "products.top": "Above the products", "products.bottom": "Under the products" },
  },
];
const SPOT_PAGE = new Map(PAGES.flatMap((p) => Object.keys(p.spots).map((s) => [s, p.key])));

const TYPES = { media: [1, 1], split: [1, 1], row: [2, 4], slides: [2, 8] };
const MAX_PER_SPOT = 6;
const MAX_MEDIA = 300;
const UPLOAD_RE = /^\/uploads\/[\w.-]+\.(jpg|png|webp|mp4|webm)$/;
const IMAGE_RE = /^\/uploads\/[\w.-]+\.(jpg|png|webp)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const bad = (msg) => new AppError(msg, 400, "VALIDATION");
const text = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");
const oneOf = (v, list, dflt) => (list.includes(v) ? v : dflt);

/** A link a block's button may go to: a path on this site only ("/shops?sector=food"). */
function cleanLink(v) {
  const s = text(v, 200);
  if (!s) return "";
  if (!s.startsWith("/") || s.startsWith("//") || /[\s\\<>"']/.test(s)) throw bad("A button link must be a page on IsokoHub, starting with / (for example /shops).");
  return s;
}
function cleanDate(v) {
  const s = text(v, 10);
  if (!s) return "";
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw bad("Dates must be real dates.");
  return s;
}

function cleanMedia(v) {
  if (!v || typeof v !== "object") return null;
  const url = typeof v.url === "string" && (UPLOAD_RE.test(v.url) || isImageKitUrl(v.url)) ? v.url : null;
  if (!url || typeof v.id !== "string" || !/^m_[a-f0-9]{12}$/.test(v.id)) return null;
  const kind = v.kind === "video" || /\.(mp4|webm)(?:\?|$)/.test(url) ? "video" : "image";
  const poster = kind === "video" && typeof v.poster === "string" && (IMAGE_RE.test(v.poster) || isImageKitUrl(v.poster)) ? v.poster : null;
  return { id: v.id, kind, url, poster, fileId: typeof v.fileId === "string" ? v.fileId : null, storageProvider: typeof v.storageProvider === "string" ? v.storageProvider : null, posterFileId: typeof v.posterFileId === "string" ? v.posterFileId : null, posterStorageProvider: typeof v.posterStorageProvider === "string" ? v.posterStorageProvider : null, name: text(v.name, 80) || "Untitled", size: Number(v.size) || 0, uploadedAt: typeof v.uploadedAt === "string" ? v.uploadedAt : null, by: Number(v.by) || null };
}

function isImageKitUrl(value) {
  try {
    const host = new URL(value).hostname;
    const endpointHost = process.env.IMAGEKIT_URL_ENDPOINT ? new URL(process.env.IMAGEKIT_URL_ENDPOINT).hostname : "";
    return value.startsWith("https://") && (host === endpointHost || host.endsWith(".imagekit.io") || host === "imagekit.io");
  } catch { return false; }
}

/** Validates one block against the media library; returns the clean block (or throws). */
function cleanBlock(raw, mediaIds) {
  if (!raw || typeof raw !== "object") throw bad("A block is malformed.");
  const type = raw.type;
  if (!TYPES[type]) throw bad("Unknown kind of block.");
  const [min, max] = TYPES[type];
  const media = Array.isArray(raw.media) ? raw.media.filter((id) => typeof id === "string") : [];
  if (media.length < min || media.length > max) throw bad(type === "row" ? "A row needs 2 to 4 photos or videos." : type === "slides" ? "A slideshow needs 2 to 8 photos or videos." : "Choose a photo or video for every block.");
  for (const id of media) if (!mediaIds.has(id)) throw bad("A block uses a photo or video that is no longer in the library.");
  const from = cleanDate(raw.from);
  const until = cleanDate(raw.until);
  if (from && until && from > until) throw bad("A block's start date is after its end date.");
  const button = text(raw.button, 30);
  const link = cleanLink(raw.link);
  if (button && !link) throw bad(`Say where the "${button}" button goes.`);
  return {
    id: typeof raw.id === "string" && /^b_[a-z0-9]{6,16}$/.test(raw.id) ? raw.id : `b_${crypto.randomBytes(5).toString("hex")}`,
    type,
    media,
    caps: type === "row" ? media.map((_, i) => text(Array.isArray(raw.caps) ? raw.caps[i] : "", 40)) : [],
    side: oneOf(raw.side, ["left", "right"], "left"),
    width: oneOf(raw.width, ["full", "centred"], "full"),
    height: oneOf(raw.height, ["short", "medium", "tall"], "medium"),
    crop: oneOf(raw.crop, ["top", "center", "bottom"], "center"),
    title: text(raw.title, 80),
    text: type === "row" ? "" : text(raw.text, 280),
    button: type === "row" ? "" : button,
    link: type === "row" ? "" : link,
    autoplay: raw.autoplay !== false,
    show: raw.show !== false,
    from,
    until,
  };
}

async function readRow(key, db = prisma) {
  const row = await db.platformSetting.findUnique({ where: { key } });
  const v = row?.value;
  return { value: v && typeof v === "object" && !Array.isArray(v) ? v : {}, updatedAt: row?.updated_at ?? null };
}
async function readMedia(db = prisma) {
  const { value } = await readRow(MEDIA_KEY, db);
  return (Array.isArray(value.items) ? value.items : []).map(cleanMedia).filter(Boolean);
}
/** Published spots, re-checked on read: unknown spots and broken blocks are dropped, never shown. */
async function readSpots(db = prisma, media = null) {
  const lib = media || (await readMedia(db));
  const ids = new Set(lib.map((m) => m.id));
  const { value, updatedAt } = await readRow(CONTENT_KEY, db);
  const spots = {};
  for (const [spot, list] of Object.entries(value.spots || {})) {
    if (!SPOT_PAGE.has(spot) || !Array.isArray(list)) continue;
    spots[spot] = list.flatMap((b) => {
      try {
        return [cleanBlock(b, ids)];
      } catch {
        return [];
      }
    }).slice(0, MAX_PER_SPOT);
  }
  return { spots, updatedAt };
}
const save = (db, key, value, by) => db.platformSetting.upsert({ where: { key }, create: { key, value, updated_by_id: by }, update: { value, updated_by_id: by } });

// ── Public ───────────────────────────────────────────────────────────────────────────────
let cache = null;
const TTL_MS = 30_000;

/**
 * Public: { spots: { spot: [block with media resolved to { kind, url, poster }] } }. Hidden blocks
 * are left out; date windows are applied by the browser (visitor's own day). Never throws.
 */
export async function publicContent() {
  if (cache && cache.at > Date.now() - TTL_MS) return { spots: cache.spots };
  try {
    const media = await readMedia();
    const byId = new Map(media.map((m) => [m.id, m]));
    const { spots } = await readSpots(prisma, media);
    const out = {};
    for (const [spot, list] of Object.entries(spots)) {
      const shown = list
        .filter((b) => b.show)
        .map(({ show, ...b }) => ({ ...b, media: b.media.map((id) => byId.get(id)).map((m) => ({ kind: m.kind, url: m.url, poster: m.poster })) }));
      if (shown.length) out[spot] = shown;
    }
    cache = { spots: out, at: Date.now() };
    return { spots: out };
  } catch {
    return { spots: cache?.spots || {} };
  }
}

/** Where a library file is used in the published content: [{ page, pageLabel, spot, spotLabel, blockId, title }]. */
function usesOf(spots, id) {
  const out = [];
  for (const [spot, list] of Object.entries(spots)) {
    const page = PAGES.find((p) => p.key === SPOT_PAGE.get(spot));
    for (const b of list) if (b.media.includes(id)) out.push({ page: page.key, pageLabel: page.label, spot, spotLabel: page.spots[spot], blockId: b.id, title: b.title || "", type: b.type, hidden: !b.show });
  }
  return out;
}

// ── Admin Portal ─────────────────────────────────────────────────────────────────────────
export async function overview(actor) {
  authorize(actor, { permission: PERMISSION });
  const media = await readMedia();
  const { spots, updatedAt } = await readSpots(prisma, media);
  const used = new Set(Object.values(spots).flat().flatMap((b) => b.media));
  return {
    pages: PAGES,
    spots,
    media: media.map((m) => ({ ...m, used: used.has(m.id), usedIn: usesOf(spots, m.id) })),
    limits: { photoMB: 4, videoMB: 50, perSpot: MAX_PER_SPOT, library: MAX_MEDIA },
    changedAt: updatedAt,
  };
}

/** Permission check used by the routes BEFORE an upload is accepted. */
export const assertCanManage = (actor) => authorize(actor, { permission: PERMISSION, kind: "change" });

function removeFile(url) {
  // Legacy local files are intentionally retained; only ImageKit files with a stored file ID
  // are eligible for provider deletion.
}

/** Adds an uploaded photo, or a video with its cover photo, to the media library. */
export async function addMedia(actor, files, rawName, req = null) {
  const file = files?.file?.[0];
  const poster = files?.poster?.[0];
  const all = [file, poster].filter(Boolean);
  let storedImage = null;
  let storedPoster = null;
  let committed = false;
  try {
    assertCanManage(actor);
    if (!file) throw bad("Choose a photo or video.");
    const isVideo = file.mimetype.startsWith("video/");
    if (isVideo && !poster) throw bad("A video needs a cover photo. It shows while the video loads and on slow connections.");
    if (poster && !poster.mimetype.startsWith("image/")) throw bad("The cover must be a photo.");
    if (!isVideo && poster) throw bad("Only videos have a cover photo.");
    if (!isVideo) storedImage = await storeImage(file, "banners");
    if (poster) storedPoster = await storeImage(poster, "banners");
    const by = auditActor(actor).id;
    const item = {
      id: `m_${crypto.randomBytes(6).toString("hex")}`,
      kind: isVideo ? "video" : "image",
      url: storedImage?.url || `/uploads/${file.filename}`,
      poster: storedPoster?.url || (poster ? `/uploads/${poster.filename}` : null),
      fileId: storedImage?.fileId || null,
      storageProvider: storedImage?.provider || null,
      posterFileId: storedPoster?.fileId || null,
      posterStorageProvider: storedPoster?.provider || null,
      name: text(rawName, 80) || text(file.originalname, 80) || "Untitled",
      size: file.size + (poster?.size || 0),
      uploadedAt: new Date().toISOString(),
      by,
    };
    await prisma.$transaction(async (tx) => {
      const media = await readMedia(tx);
      if (media.length >= MAX_MEDIA) throw bad(`The library is full (${MAX_MEDIA} files). Delete some unused ones first.`);
      await save(tx, MEDIA_KEY, { items: [item, ...media] }, by);
      await audit.record(
        { actor: auditActor(actor), action: "site_media.uploaded", target: { type: "SiteMedia", id: item.id }, details: auditDetails(actor, { kind: item.kind, name: item.name, url: item.url, size: item.size }), req },
        tx,
      );
    });
    committed = true;
    return overview(actor);
  } catch (err) {
    if (!committed) {
      for (const f of all) if (f?.path) fs.promises.unlink(f.path).catch(() => {});
      if (storedImage?.fileId) await deleteImageKitFile(storedImage.fileId).catch(() => {});
      if (storedPoster?.fileId) await deleteImageKitFile(storedPoster.fileId).catch(() => {});
    }
    throw err;
  }
}

/**
 * Deletes a library file. When published blocks still use it, `removeFromBlocks: true` (with a
 * reason) takes it out of them in the same step: a block left with too few pictures is removed.
 * Without it, the answer is 409 with the list of places (`usedIn`).
 */
export async function deleteMedia(actor, rawId, input = {}, req = null) {
  assertCanManage(actor);
  const id = String(rawId || "");
  let gone = null;
  await prisma.$transaction(async (tx) => {
    const media = await readMedia(tx);
    gone = media.find((m) => m.id === id);
    if (!gone) throw new AppError("That file is not in the library.", 404, "NOT_FOUND");
    const { spots } = await readSpots(tx, media);
    const usedIn = usesOf(spots, id);
    const by = auditActor(actor).id;
    let reason = null;
    if (usedIn.length) {
      if (!input?.removeFromBlocks) {
        const err = new AppError("This file is used on the website.", 409, "MEDIA_IN_USE");
        err.extra = { usedIn };
        throw err;
      }
      reason = await routineReason(input.reason);
      const next = {};
      const changes = [];
      for (const [spot, list] of Object.entries(spots)) {
        const kept = [];
        for (const b of list) {
          if (!b.media.includes(id)) {
            kept.push(b);
            continue;
          }
          const idx = b.media.map((m, i) => (m === id ? i : -1)).filter((i) => i >= 0);
          const media2 = b.media.filter((m) => m !== id);
          if (media2.length < TYPES[b.type][0]) {
            changes.push({ spot, block: b.id, removed: true });
            continue;
          }
          kept.push({ ...b, media: media2, caps: b.type === "row" ? b.caps.filter((_, i) => !idx.includes(i)) : [] });
          changes.push({ spot, block: b.id, removed: false });
        }
        if (kept.length) next[spot] = kept;
      }
      await save(tx, CONTENT_KEY, { spots: next }, by);
      await audit.record(
        { actor: auditActor(actor), action: "page_content.media_removed", target: { type: "SiteMedia", id }, reason, details: auditDetails(actor, { name: gone.name, url: gone.url, changes }), req },
        tx,
      );
    }
    await save(tx, MEDIA_KEY, { items: media.filter((m) => m.id !== id) }, by);
    await audit.record(
      { actor: auditActor(actor), action: "site_media.deleted", target: { type: "SiteMedia", id }, reason, details: auditDetails(actor, { kind: gone.kind, name: gone.name, url: gone.url, wasUsedIn: usedIn.length }), req },
      tx,
    );
  });
  cache = null;
  if (gone.fileId) await deleteImageKitFile(gone.fileId); else removeFile(gone.url);
  if (gone.posterFileId) await deleteImageKitFile(gone.posterFileId); else removeFile(gone.poster);
  return overview(actor);
}

/** Publishes one page: replaces the blocks of that page's spots (other pages are untouched). */
export async function publishPage(actor, rawPage, input, req = null) {
  assertCanManage(actor);
  const page = PAGES.find((p) => p.key === rawPage);
  if (!page) throw new AppError("Unknown page.", 404, "NOT_FOUND");
  const reason = await routineReason(input?.reason);
  const incoming = input?.spots && typeof input.spots === "object" ? input.spots : {};
  for (const spot of Object.keys(incoming)) if (SPOT_PAGE.get(spot) !== page.key) throw bad("A block was placed in a spot that isn't on this page.");
  await prisma.$transaction(async (tx) => {
    const media = await readMedia(tx);
    const ids = new Set(media.map((m) => m.id));
    const { spots: current } = await readSpots(tx, media);
    const next = { ...current };
    const summary = {};
    for (const spot of Object.keys(page.spots)) {
      const list = Array.isArray(incoming[spot]) ? incoming[spot] : [];
      if (list.length > MAX_PER_SPOT) throw bad(`A spot can hold up to ${MAX_PER_SPOT} blocks.`);
      // Say which block is wrong, so the editor can be fixed without guessing.
      const clean = list.map((b, i) => {
        try {
          return cleanBlock(b, ids);
        } catch (e) {
          if (e?.code === "VALIDATION") e.message = `${page.spots[spot]}, block ${i + 1}: ${e.message}`;
          throw e;
        }
      });
      const seen = new Set();
      for (const b of clean) {
        if (seen.has(b.id)) b.id = `b_${crypto.randomBytes(5).toString("hex")}`;
        seen.add(b.id);
      }
      summary[spot] = { before: (current[spot] || []).length, after: clean.length, visible: clean.filter((b) => b.show).length };
      if (clean.length) next[spot] = clean;
      else delete next[spot];
    }
    const by = auditActor(actor).id;
    await save(tx, CONTENT_KEY, { spots: next }, by);
    await audit.record(
      { actor: auditActor(actor), action: "page_content.published", target: { type: "WebsitePage", id: page.key }, reason, details: auditDetails(actor, { page: page.key, spots: summary }), req },
      tx,
    );
  });
  cache = null;
  return overview(actor);
}
