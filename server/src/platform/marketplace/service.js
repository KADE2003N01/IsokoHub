// Marketplace management: listings and promotions (read), managed categories, review moderation.
// Moderation hides; it never deletes. Hidden reviews keep their text and photos for the record
// and stop counting toward the shop's public rating.
import prisma from "../../utils/prisma.js";
import * as audit from "../audit.js";
import { recomputeRating } from "../../utils/helpers.js";
import { businessCode, parseBusinessCode } from "../../utils/marketplace.js";
import { AppError } from "../../utils/errors.js";
import { authorize, auditActor, auditDetails, parseId, parseReason, cleanText, paging, pageResult, NOT_FOUND, CONFLICT } from "../actors.js";
import { setActor } from "../../sync/actorContext.js";
import { routineReason } from "../reasons.js";

export async function listings(actor, query = {}) {
  authorize(actor, { permission: "marketplace.view" });
  const p = paging(query);
  const where = {};
  if (query.q) where.OR = [{ name: { contains: String(query.q), mode: "insensitive" } }, { category: { contains: String(query.q), mode: "insensitive" } }];
  if (query.vendorId && /^\d+$/.test(query.vendorId)) where.vendor_id = Number(query.vendorId);
  const code = parseBusinessCode(query.q);
  if (code) {
    // "SHOP-000124": that business's listings.
    delete where.OR;
    where.vendor_id = code;
  }
  if (query.kind === "PRODUCT" || query.kind === "SERVICE") where.kind = query.kind;
  if (query.state === "archived") where.is_archived = true;
  else if (query.state === "removed") where.removed_at = { not: null };
  else if (query.state === "unavailable") Object.assign(where, { is_archived: false, is_available: false });
  else if (query.state !== "all") where.is_archived = false;
  const [items, total] = await Promise.all([
    prisma.menuItem.findMany({ where, orderBy: { id: "desc" }, take: p.take, skip: p.skip, select: { id: true, name: true, description: true, price: true, category: true, kind: true, is_available: true, is_archived: true, removed_at: true, removed_reason: true, created_at: true, image_url: true, vendor: { select: { id: true, shop_name: true, cuisine: true, approval_status: true, suspended_at: true } } } }),
    prisma.menuItem.count({ where }),
  ]);
  return pageResult(items.map((i) => ({ ...i, vendor: { ...i.vendor, business_code: businessCode(i.vendor.id) } })), total, p);
}

export async function promotions(actor, query = {}) {
  authorize(actor, { permission: "marketplace.view" });
  const p = paging(query);
  const where = query.active === "1" ? { is_active: true } : {};
  const [items, total] = await Promise.all([
    prisma.promo.findMany({ where, orderBy: { id: "desc" }, take: p.take, skip: p.skip, include: { vendor: { select: { id: true, shop_name: true } } } }),
    prisma.promo.count({ where }),
  ]);
  return pageResult(items, total, p);
}

// ── Categories ──
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export async function categories(actor) {
  authorize(actor, { permission: "marketplace.view" });
  const [rows, usage] = await Promise.all([
    prisma.category.findMany({ orderBy: [{ sort_order: "asc" }, { name: "asc" }] }),
    prisma.menuItem.groupBy({ by: ["category"], where: { is_archived: false }, _count: true }),
  ]);
  const used = new Map(usage.map((u) => [String(u.category || "").toLowerCase(), u._count]));
  return { categories: rows.map((c) => ({ ...c, items: used.get(c.name.toLowerCase()) || 0 })) };
}

export async function createCategory(actor, input = {}, req = null) {
  authorize(actor, { permission: "marketplace.manage", kind: "grant" });
  const reason = await routineReason(input.reason);
  const name = cleanText(input.name, { field: "Name", max: 60 });
  const slug = slugify(name);
  if (!slug) throw new AppError("Use letters or numbers in the name.", 400, "VALIDATION");
  const description = cleanText(input.description, { field: "Description", max: 300, optional: true });
  try {
    const c = await prisma.$transaction(async (tx) => {
      await setActor(tx, actor);
      const c = await tx.category.create({ data: { name, slug, description, sort_order: Number.parseInt(input.sortOrder, 10) || 0 } });
      await audit.record({ actor: auditActor(actor), action: "category.created", target: { type: "Category", id: c.id }, reason, details: auditDetails(actor, { name }), req }, tx);
      return c;
    });
    return { category: c };
  } catch (e) {
    if (e?.code === "P2002") throw CONFLICT("A category with that name already exists.");
    throw e;
  }
}

export async function updateCategory(actor, rawId, input = {}, req = null) {
  authorize(actor, { permission: "marketplace.manage", kind: "grant" });
  const id = parseId(rawId, "Category");
  const reason = await routineReason(input.reason);
  const before = await prisma.category.findUnique({ where: { id } });
  if (!before) throw NOT_FOUND("Category");
  const data = {};
  if (input.name !== undefined) {
    data.name = cleanText(input.name, { field: "Name", max: 60 });
    data.slug = slugify(data.name);
  }
  if (input.description !== undefined) data.description = cleanText(input.description, { field: "Description", max: 300, optional: true });
  if (typeof input.isActive === "boolean") data.is_active = input.isActive;
  if (input.sortOrder !== undefined) data.sort_order = Number.parseInt(input.sortOrder, 10) || 0;
  try {
    const c = await prisma.$transaction(async (tx) => {
      await setActor(tx, actor);
      const c = await tx.category.update({ where: { id }, data });
      await audit.record({ actor: auditActor(actor), action: "category.updated", target: { type: "Category", id }, reason, details: auditDetails(actor, { before: { name: before.name, is_active: before.is_active }, after: { name: c.name, is_active: c.is_active } }), req }, tx);
      return c;
    });
    return { category: c };
  } catch (e) {
    if (e?.code === "P2002") throw CONFLICT("A category with that name already exists.");
    throw e;
  }
}

/** Public list (vendors choose from these; MenuItem.category stays free text). */
export const activeCategories = () => prisma.category.findMany({ where: { is_active: true }, orderBy: [{ sort_order: "asc" }, { name: "asc" }], select: { id: true, name: true, slug: true, description: true } });

// ── Reviews ──
export async function reviews(actor, query = {}) {
  authorize(actor, { permission: "reviews.moderate" });
  const p = paging(query);
  const where = query.state === "hidden" ? { hidden_at: { not: null } } : query.state === "visible" ? { hidden_at: null } : {};
  if (query.vendorId && /^\d+$/.test(query.vendorId)) where.vendor_id = Number(query.vendorId);
  if (query.maxRating && /^[1-5]$/.test(query.maxRating)) where.rating = { lte: Number(query.maxRating) };
  const [items, total] = await Promise.all([
    prisma.review.findMany({ where, orderBy: { id: "desc" }, take: p.take, skip: p.skip, include: { user: { select: { id: true, name: true } }, vendor: { select: { id: true, shop_name: true } }, photos: { select: { id: true, url: true } }, hidden_by: { select: { id: true, name: true } } } }),
    prisma.review.count({ where }),
  ]);
  return pageResult(items, total, p);
}

async function setHidden(actor, rawId, rawReason, req, hide) {
  authorize(actor, { permission: "reviews.moderate", kind: hide ? "remove" : "grant" });
  const id = parseId(rawId, "Review");
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    const [r] = await tx.$queryRaw`SELECT id, vendor_id, hidden_at FROM "Review" WHERE id = ${id} FOR UPDATE`;
    if (!r) throw NOT_FOUND("Review");
    const { count } = await tx.review.updateMany({
      where: { id, hidden_at: hide ? null : { not: null } },
      data: hide ? { hidden_at: new Date(), hidden_reason: reason, hidden_by_id: auditActor(actor).id } : { hidden_at: null, hidden_reason: null, hidden_by_id: null },
    });
    if (count !== 1) throw CONFLICT(hide ? "This review is already hidden." : "This review isn't hidden.");
    await recomputeRating(r.vendor_id, tx);
    await audit.record({ actor: auditActor(actor), action: hide ? "review.hidden" : "review.restored", target: { type: "Review", id }, reason, details: auditDetails(actor, { vendor_id: r.vendor_id }), req }, tx);
  });
  return { review: await prisma.review.findUnique({ where: { id }, select: { id: true, hidden_at: true, hidden_reason: true } }) };
}

export const hideReview = (actor, id, reason, req) => setHidden(actor, id, reason, req, true);
export const restoreReview = (actor, id, reason, req) => setHidden(actor, id, reason, req, false);

// ── Listing removal (moderation) ──
// Owner only. Removal hides a listing from the marketplace and blocks new orders for it, and the
// business can't switch it back on. Nothing is deleted: past orders keep their lines and the
// listing can be restored. Both directions are audited with a reason.
async function setRemoved(actor, rawId, rawReason, req, remove) {
  authorize(actor, { ownerOnly: true, kind: remove ? "remove" : "grant" });
  const id = parseId(rawId, "Listing");
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    const [i] = await tx.$queryRaw`SELECT id, vendor_id, removed_at FROM "MenuItem" WHERE id = ${id} FOR UPDATE`;
    if (!i) throw NOT_FOUND("Listing");
    const { count } = await tx.menuItem.updateMany({
      where: { id, removed_at: remove ? null : { not: null } },
      data: remove ? { removed_at: new Date(), removed_reason: reason } : { removed_at: null, removed_reason: null },
    });
    if (count !== 1) throw CONFLICT(remove ? "This listing is already removed." : "This listing isn't removed.");
    await audit.record({ actor: auditActor(actor), action: remove ? "listing.removed" : "listing.restored", target: { type: "MenuItem", id }, reason, details: auditDetails(actor, { vendor_id: i.vendor_id }), req }, tx);
  });
  return { listing: await prisma.menuItem.findUnique({ where: { id }, select: { id: true, name: true, removed_at: true, removed_reason: true, vendor_id: true } }) };
}

export const removeListing = (actor, id, reason, req) => setRemoved(actor, id, reason, req, true);
export const restoreListing = (actor, id, reason, req) => setRemoved(actor, id, reason, req, false);
