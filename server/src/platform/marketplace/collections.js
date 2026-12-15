// Product collections curated by the platform owner (Owner Control Room → Marketplace).
//
// A collection only POINTS at real listings (MenuItem rows) that belong to their own businesses.
// Adding or removing an entry, reordering, archiving or deleting a collection never changes a
// listing, its business, or any order. Listings that are archived, removed by IsokoHub, or whose
// business is hidden stay in the collection but are skipped when it is shown publicly; the Owner
// sees why each one is hidden.
//
// Owner only: administrators can't manage collections (no platform permission grants it).
// Every change is audited; deleting needs the collection to be unpublished first and its title
// typed back as confirmation.
import prisma from "../../utils/prisma.js";
import * as audit from "../audit.js";
import { deleteImageKitFile } from "../../services/imageKit.js";
import { AppError } from "../../utils/errors.js";
import { isVendorVisible, businessCode } from "../../utils/marketplace.js";
import { authorize, auditActor, auditDetails, parseId, parseReason, cleanText, paging, pageResult, NOT_FOUND, CONFLICT } from "../actors.js";
import { setActor } from "../../sync/actorContext.js";
import { routineReason } from "../reasons.js";

const KIND = "Collection";
const MAX_ITEMS = 60;
const STATUSES = ["DRAFT", "PUBLISHED", "ARCHIVED"];

const slugify = (s) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

async function uniqueSlug(base, tx = prisma, exceptId = null) {
  const root = base || "collection";
  for (let n = 1; n < 500; n++) {
    const slug = n === 1 ? root : `${root}-${n}`;
    const clash = await tx.collection.findFirst({ where: { slug, ...(exceptId && { id: { not: exceptId } }) }, select: { id: true } });
    if (!clash) return slug;
  }
  throw CONFLICT("Choose a more distinctive title.");
}

/** Cover: an uploaded image (/uploads/...) or an https image URL (e.g. a listing's photo). */
function coverUrl(raw) {
  if (raw === null || raw === "") return null;
  const v = String(raw).trim();
  if (/^\/uploads\/[\w.-]+\.(jpg|png|webp)$/.test(v) || /^https:\/\/[^\s"'<>]{4,500}$/.test(v)) return v;
  throw new AppError("The cover must be an uploaded image or an https image link.", 400, "VALIDATION");
}

/** Why a listing is not shown publicly right now (null = shown). */
function hiddenReason(i) {
  if (i.removed_at) return "Removed by IsokoHub";
  if (i.is_archived) return "Deleted by the business";
  if (!isVendorVisible(i.vendor)) return "Business not visible";
  if (!i.is_available) return null; // shown, marked unavailable
  return null;
}

const ITEM_SELECT = {
  id: true, name: true, price: true, category: true, kind: true, image_url: true, is_available: true, is_archived: true, removed_at: true, created_at: true,
  vendor: { select: { id: true, shop_name: true, cuisine: true, approval_status: true, suspended_at: true, user: { select: { suspended_at: true } } } },
};
const entry = (i) => ({
  id: i.id, name: i.name, price: i.price, category: i.category, kind: i.kind, imageUrl: i.image_url, available: i.is_available,
  hiddenReason: hiddenReason(i),
  business: { id: i.vendor.id, code: businessCode(i.vendor.id), name: i.vendor.shop_name, type: i.vendor.cuisine },
});
const summary = (c, counts = {}) => ({
  id: c.id, title: c.title, slug: c.slug, description: c.description, coverUrl: c.cover_url, status: c.status,
  showOnHome: c.show_on_home, homePosition: c.home_position, publishedAt: c.published_at, archivedAt: c.archived_at,
  createdAt: c.created_at, updatedAt: c.updated_at, itemCount: counts.total ?? null, visibleCount: counts.visible ?? null,
});

async function load(id, tx = prisma) {
  const c = await tx.collection.findUnique({ where: { id } });
  if (!c) throw NOT_FOUND(KIND);
  return c;
}

async function detail(id) {
  const c = await load(id);
  const links = await prisma.collectionItem.findMany({ where: { collection_id: id }, orderBy: [{ position: "asc" }, { id: "asc" }], select: { position: true, menu_item: { select: ITEM_SELECT } } });
  const items = links.map((l) => entry(l.menu_item));
  return { collection: { ...summary(c, { total: items.length, visible: items.filter((i) => !i.hiddenReason).length }), items } };
}

const owner = (actor, kind = "read") => authorize(actor, { ownerOnly: true, kind });
const record = (actor, action, id, req, tx, details = {}, reason = null) =>
  audit.record({ actor: auditActor(actor), action, target: { type: KIND, id }, reason, details: auditDetails(actor, details), req }, tx);

export async function list(actor, query = {}) {
  owner(actor);
  const p = paging(query);
  const where = {};
  if (STATUSES.includes(query.status)) where.status = query.status;
  if (query.q) where.title = { contains: String(query.q).slice(0, 80), mode: "insensitive" };
  const [rows, total] = await Promise.all([
    prisma.collection.findMany({ where, orderBy: [{ status: "asc" }, { home_position: "asc" }, { id: "desc" }], take: p.take, skip: p.skip, include: { _count: { select: { items: true } } } }),
    prisma.collection.count({ where }),
  ]);
  return pageResult(rows.map((c) => summary(c, { total: c._count.items })), total, p);
}

export async function get(actor, rawId) {
  owner(actor);
  return detail(parseId(rawId, KIND));
}

export async function create(actor, input = {}, req = null) {
  owner(actor, "grant");
  const title = cleanText(input.title, { field: "Title", min: 3, max: 80 });
  const description = cleanText(input.description, { field: "Description", max: 500, optional: true });
  const data = { title, description, cover_url: input.coverUrl !== undefined ? coverUrl(input.coverUrl) : null, created_by_id: auditActor(actor).id };
  if (typeof input.showOnHome === "boolean") data.show_on_home = input.showOnHome;
  if (input.homePosition !== undefined) data.home_position = Number.parseInt(input.homePosition, 10) || 0;
  const c = await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    const c = await tx.collection.create({ data: { ...data, slug: await uniqueSlug(slugify(title), tx) } });
    await record(actor, "collection.created", c.id, req, tx, { title });
    return c;
  });
  return detail(c.id);
}

export async function update(actor, rawId, input = {}, req = null) {
  owner(actor, "grant");
  const id = parseId(rawId, KIND);
  const before = await load(id);
  const data = {};
  if (input.title !== undefined) {
    data.title = cleanText(input.title, { field: "Title", min: 3, max: 80 });
    // The public link stays stable once published; drafts follow their title.
    if (before.status === "DRAFT" && data.title !== before.title) data.slug = await uniqueSlug(slugify(data.title), prisma, id);
  }
  if (input.description !== undefined) data.description = cleanText(input.description, { field: "Description", max: 500, optional: true });
  if (input.coverUrl !== undefined) {
    data.cover_url = coverUrl(input.coverUrl);
    data.cover_file_id = input.coverFileId || null;
    data.cover_storage_provider = input.coverStorageProvider || null;
  }
  if (typeof input.showOnHome === "boolean") data.show_on_home = input.showOnHome;
  if (input.homePosition !== undefined) data.home_position = Number.parseInt(input.homePosition, 10) || 0;
  if (!Object.keys(data).length) throw new AppError("Nothing to change.", 400, "VALIDATION");
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    await tx.collection.update({ where: { id }, data });
    await record(actor, "collection.updated", id, req, tx, { fields: Object.keys(data) });
  });
  if (input.coverUrl !== undefined && before.cover_file_id && before.cover_file_id !== input.coverFileId) await deleteImageKitFile(before.cover_file_id);
  return detail(id);
}

/** publish | unpublish (back to draft) | archive | restore (archived → draft). */
export async function setStatus(actor, rawId, action, req = null) {
  owner(actor, "grant");
  const id = parseId(rawId, KIND);
  const moves = {
    publish: { from: ["DRAFT"], to: "PUBLISHED" },
    unpublish: { from: ["PUBLISHED"], to: "DRAFT" },
    archive: { from: ["DRAFT", "PUBLISHED"], to: "ARCHIVED" },
    restore: { from: ["ARCHIVED"], to: "DRAFT" },
  };
  const m = moves[action];
  if (!m) throw new AppError("Unknown action.", 400, "VALIDATION");
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    const c = await load(id, tx);
    if (action === "publish") {
      const visible = await tx.collectionItem.count({ where: { collection_id: id, menu_item: { is_archived: false, removed_at: null } } });
      if (!visible) throw CONFLICT("Add at least one listing before publishing.");
    }
    const now = new Date();
    const data = { status: m.to, ...(m.to === "PUBLISHED" && { published_at: c.published_at || now }), ...(m.to === "ARCHIVED" ? { archived_at: now, show_on_home: false } : { archived_at: null }) };
    const { count } = await tx.collection.updateMany({ where: { id, status: { in: m.from } }, data });
    if (count !== 1) throw CONFLICT(`This collection is ${c.status.toLowerCase()}; it can't be ${action === "unpublish" ? "unpublished" : `${action}d`} now.`);
    await record(actor, `collection.${action}${action.endsWith("e") ? "d" : "ed"}`, id, req, tx, { from: c.status, to: m.to });
  });
  return detail(id);
}

export async function addItems(actor, rawId, input = {}, req = null) {
  owner(actor, "grant");
  const id = parseId(rawId, KIND);
  const ids = [...new Set((Array.isArray(input.itemIds) ? input.itemIds : []).map(Number))].filter((n) => Number.isSafeInteger(n) && n > 0);
  if (!ids.length) throw new AppError("Choose at least one listing.", 400, "VALIDATION");
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    await load(id, tx);
    const found = await tx.menuItem.findMany({ where: { id: { in: ids }, is_archived: false, removed_at: null }, select: { id: true } });
    if (found.length !== ids.length) throw new AppError("Some of those listings no longer exist or were removed.", 400, "VALIDATION");
    const existing = await tx.collectionItem.findMany({ where: { collection_id: id }, select: { menu_item_id: true, position: true } });
    const have = new Set(existing.map((e) => e.menu_item_id));
    const fresh = ids.filter((i) => !have.has(i));
    if (existing.length + fresh.length > MAX_ITEMS) throw new AppError(`A collection can hold up to ${MAX_ITEMS} listings.`, 400, "VALIDATION");
    let pos = existing.reduce((m, e) => Math.max(m, e.position), -1);
    if (fresh.length) await tx.collectionItem.createMany({ data: fresh.map((menu_item_id) => ({ collection_id: id, menu_item_id, position: ++pos })) });
    await record(actor, "collection.items_added", id, req, tx, { item_ids: fresh });
  });
  return detail(id);
}

export async function removeItem(actor, rawId, rawItemId, req = null) {
  owner(actor, "remove");
  const id = parseId(rawId, KIND);
  const itemId = parseId(rawItemId, "Listing");
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    await load(id, tx);
    // Only the link goes; the listing itself is never touched.
    const { count } = await tx.collectionItem.deleteMany({ where: { collection_id: id, menu_item_id: itemId } });
    if (count !== 1) throw NOT_FOUND("Listing in this collection");
    await record(actor, "collection.item_removed", id, req, tx, { item_id: itemId });
  });
  return detail(id);
}

/** itemIds: every listing in the collection, in the new order. */
export async function reorder(actor, rawId, input = {}, req = null) {
  owner(actor, "grant");
  const id = parseId(rawId, KIND);
  const order = (Array.isArray(input.itemIds) ? input.itemIds : []).map(Number);
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    await load(id, tx);
    const current = await tx.collectionItem.findMany({ where: { collection_id: id }, select: { id: true, menu_item_id: true } });
    const same = order.length === current.length && new Set(order).size === order.length && current.every((c) => order.includes(c.menu_item_id));
    if (!same) throw CONFLICT("The collection changed. Reload it and try again.");
    const byItem = new Map(current.map((c) => [c.menu_item_id, c.id]));
    for (const [i, itemId] of order.entries()) await tx.collectionItem.update({ where: { id: byItem.get(itemId) }, data: { position: i } });
    await record(actor, "collection.reordered", id, req, tx, { count: order.length });
  });
  return detail(id);
}

/** Deletes the collection and its entries only. Must not be published; title typed to confirm. */
export async function remove(actor, rawId, input = {}, req = null) {
  owner(actor, "remove");
  const id = parseId(rawId, KIND);
  const reason = await routineReason(input.reason);
  let coverFileId = null;
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    const c = await load(id, tx);
    coverFileId = c.cover_file_id;
    if (c.status === "PUBLISHED") throw CONFLICT("Unpublish or archive the collection before deleting it.");
    if (String(input.confirmTitle || "").trim() !== c.title) throw new AppError("Type the collection's title exactly to confirm.", 400, "CONFIRMATION_REQUIRED");
    const entries = await tx.collectionItem.count({ where: { collection_id: id } });
    await tx.collection.delete({ where: { id } }); // entries cascade; listings untouched
    await record(actor, "collection.deleted", id, req, tx, { title: c.title, slug: c.slug, entries }, reason);
  });
  if (coverFileId) await deleteImageKitFile(coverFileId);
  return { deleted: true };
}
