// Vendor and business management (Admin Portal + terminal).
//
// Two different things, kept apart:
//   the BUSINESS (Vendor row): approval (PENDING/APPROVED/REJECTED) and business suspension.
//     Suspending it hides the shop and stops new orders. Its owner, staff, menu, orders,
//     reviews and history are untouched, and it reappears when reinstated.
//   the vendor's ACCOUNT (User row, role VENDOR): account suspension blocks that person's
//     sign-in and ends their sessions. (The shop is also hidden while its owner is suspended.)
//
// Legacy shops (approved before the approval system) are "operating, not verified": they are
// never reported as identity- or ownership-verified unless someone records that explicitly.
import prisma from "../../utils/prisma.js";
import { withPresence } from "../../services/presence.js";
import { AppError } from "../../utils/errors.js";
import * as audit from "../audit.js";
import { authorize, can, auditActor, auditDetails, parseId, parseReason, paging, pageResult, NOT_FOUND, CONFLICT } from "../actors.js";
import { auditFor } from "../auditQuery.js";
import { sendPasswordReset } from "../customers/service.js";
import { isVendorVisible, businessCode, parseBusinessCode } from "../../utils/marketplace.js";
import { sectorOfType } from "../../utils/sectors.js";
import { userRefClauses } from "../userRef.js";
import { setActor } from "../../sync/actorContext.js";
import { isOfflineRole } from "../../sync/environment.js";
import { routineReason } from "../reasons.js";
import { demoAccountIds } from "../../utils/demo.js";
import { refuseForDemo } from "../demoScope.js";

const KIND = "Business";

export function verificationLabel(v) {
  if (v.approval_status !== "APPROVED") return v.approval_status === "PENDING" ? "Awaiting review" : "Rejected";
  const id = !!v.identity_verified_at;
  const own = !!v.ownership_verified_at;
  if (id && own) return "Approved, identity and ownership verified";
  if (v.approval_basis === "LEGACY" && !id && !own) return "Legacy, not verified";
  if (id || own) return `Approved, ${id ? "identity" : "ownership"} verified only`;
  return "Approved, not verified";
}

function searchWhere(q) {
  const s = typeof q === "string" ? q.trim() : "";
  if (!s) return {};
  const or = [
    { shop_name: { contains: s, mode: "insensitive" } },
    { location: { contains: s, mode: "insensitive" } },
    { cuisine: { contains: s, mode: "insensitive" } },
    { user: { email: { contains: s, mode: "insensitive" } } },
    { user: { name: { contains: s, mode: "insensitive" } } },
  ];
  if (/^\d+$/.test(s) && s.length < 10) or.push({ id: Number(s) }, { user_id: Number(s) });
  or.push(...userRefClauses(s, (ref) => ({ user: { user_ref: ref } })));
  const code = parseBusinessCode(s);
  if (code) or.push({ id: code });
  return { OR: or };
}

const LIST_SELECT = {
  id: true, shop_name: true, location: true, cuisine: true, phone: true, is_open: true, created_at: true, rating_avg: true, rating_count: true,
  approval_status: true, approval_basis: true, submitted_at: true, reviewed_at: true, rejection_reason: true, identity_verified_at: true, ownership_verified_at: true,
  suspended_at: true, suspended_reason: true,
  sync_source: true, is_local_only: true,
  local_overlay: { select: { suspended_at: true, suspended_reason: true, suspended_by_label: true, note: true, note_updated_at: true, note_updated_by_label: true } },
  user: { select: { id: true, user_ref: true, name: true, avatar_url: true, email: true, phone: true, suspended_at: true, suspended_reason: true, email_verified_at: true, created_at: true } },
  _count: { select: { menu_items: true, orders: true, members: true } },
};

// Demo shops (utils/demo.js) are labelled, and never shown as verified: the stored check dates
// are kept as they are in the database, but reported apart (storedVerification), so a demo shop
// can't be mistaken for a genuinely verified business.
export const DEMO_VERIFICATION = "Demo shop, not a real business (not verified)";
const row = (v, demoUsers = new Set()) => (demoUsers.has(v.user.id) ? demoRow(v) : genuineRow(v));
const demoRow = (v) => ({
  ...genuineRow(v),
  demo: true,
  verification: DEMO_VERIFICATION,
  identityVerifiedAt: null,
  ownershipVerifiedAt: null,
  storedVerification: { identityVerifiedAt: v.identity_verified_at, ownershipVerifiedAt: v.ownership_verified_at, note: "Stored on the record; not a genuine verification (demo shop)." },
});
const genuineRow = (v) => ({
  demo: false,
  id: v.id,
  businessCode: businessCode(v.id),
  shopName: v.shop_name,
  sector: sectorOfType(v.cuisine),
  location: v.location,
  cuisine: v.cuisine,
  isOpen: v.is_open,
  approvalStatus: v.approval_status,
  approvalBasis: v.approval_basis,
  verification: verificationLabel(v),
  identityVerifiedAt: v.identity_verified_at,
  ownershipVerifiedAt: v.ownership_verified_at,
  businessSuspended: !!v.suspended_at,
  // Offline workspace only: where the record comes from, and local decisions on it.
  origin: v.sync_source === "PRODUCTION" ? "PRODUCTION_MIRROR" : v.is_local_only ? "LOCAL_DRAFT" : "LOCAL",
  localSuspension: v.local_overlay?.suspended_at ? { at: v.local_overlay.suspended_at, reason: v.local_overlay.suspended_reason, by: v.local_overlay.suspended_by_label } : null,
  localNote: v.local_overlay?.note ? { text: v.local_overlay.note, at: v.local_overlay.note_updated_at, by: v.local_overlay.note_updated_by_label } : null,
  visible: isVendorVisible(v),
  owner: { id: v.user.id, userRef: v.user.user_ref, name: v.user.name, avatarUrl: v.user.avatar_url ?? null, email: v.user.email, phone: v.user.phone, deleted: v.user.suspended_reason === "Account deleted", accountSuspended: !!v.user.suspended_at, joinedAt: v.user.created_at, emailVerified: !!v.user.email_verified_at },
  counts: { menuItems: v._count.menu_items, orders: v._count.orders, staff: v._count.members },
  rating: { average: v.rating_avg, count: v.rating_count },
  submittedAt: v.submitted_at,
  createdAt: v.created_at,
});

export async function list(actor, query = {}) {
  authorize(actor, { permission: "businesses.view" });
  const p = paging(query);
  const where = { ...searchWhere(query.q) };
  if (["PENDING", "APPROVED", "REJECTED"].includes(query.approval)) where.approval_status = query.approval;
  if (query.status === "suspended") where.suspended_at = { not: null };
  if (query.status === "legacy") Object.assign(where, { approval_basis: "LEGACY", identity_verified_at: null });
  // Demo shops are listed (labelled) unless filtered: ?demo=exclude | only.
  const demoUsers = await demoAccountIds();
  if (query.demo === "exclude" && demoUsers.size) where.user_id = { notIn: [...demoUsers] };
  if (query.demo === "only") where.user_id = { in: [...demoUsers] };
  const [items, total] = await Promise.all([
    prisma.vendor.findMany({ where, select: LIST_SELECT, orderBy: { id: "desc" }, take: p.take, skip: p.skip }),
    prisma.vendor.count({ where }),
  ]);
  // presence = the owner account's status
  return pageResult(await withPresence(items.map((v) => row(v, demoUsers)), (r) => r.owner.id), total, p);
}

/** Pending (and, with ?status=REJECTED, rejected) applications, oldest first. */
export async function applications(actor, query = {}) {
  authorize(actor, { permission: "businesses.view" });
  const p = paging(query);
  const where = { approval_status: query.status === "REJECTED" ? "REJECTED" : "PENDING", ...searchWhere(query.q) };
  const [items, total] = await Promise.all([
    prisma.vendor.findMany({ where, select: LIST_SELECT, orderBy: [{ submitted_at: "asc" }, { id: "asc" }], take: p.take, skip: p.skip }),
    prisma.vendor.count({ where }),
  ]);
  const demoUsers = await demoAccountIds();
  return pageResult(items.map((v) => row(v, demoUsers)), total, p);
}

async function load(id) {
  const v = await prisma.vendor.findUnique({
    where: { id },
    select: {
      ...LIST_SELECT,
      description: true, opens_at: true, closes_at: true, fixed_hours: true, pickup_slots: true, pickup_arranged: true, delivery_arranged: true, lead_days: true, prep_minutes: true, image_url: true, cover_url: true,
      reviewed_by: { select: { id: true, name: true, role: true } },
      members: { orderBy: { id: "asc" }, select: { id: true, email: true, title: true, status: true, permissions: true, accepted_at: true, suspended_at: true, removed_at: true, created_at: true, user: { select: { id: true, name: true } } } },
    },
  });
  if (!v) throw NOT_FOUND(KIND);
  return v;
}

export async function get(actor, rawId) {
  authorize(actor, { permission: "businesses.view" });
  const id = parseId(rawId, KIND);
  const v = await load(id);
  // Sections the actor's permissions don't cover come back as null (not as empty lists).
  const seeSupport = can(actor, { permission: "support.view" });
  const seeReviews = can(actor, { permission: "reviews.moderate" }) || can(actor, { permission: "marketplace.view" });
  const [byStatus, recent, reviews, listingStates, listings, recentReviews, cases] = await Promise.all([
    prisma.order.groupBy({ by: ["status"], where: { vendor_id: id }, _count: true }),
    prisma.order.findMany({ where: { vendor_id: id }, orderBy: { created_at: "desc" }, take: 10, select: { id: true, code: true, status: true, total_amount: true, payment_status: true, created_at: true, customer: { select: { id: true, name: true } } } }),
    prisma.review.groupBy({ by: ["hidden_at"], where: { vendor_id: id }, _count: true }),
    prisma.menuItem.groupBy({ by: ["is_archived", "is_available", "kind"], where: { vendor_id: id, removed_at: null }, _count: true }),
    prisma.menuItem.findMany({ where: { vendor_id: id, is_archived: false }, orderBy: { created_at: "desc" }, take: 50, select: { id: true, name: true, price: true, category: true, kind: true, image_url: true, is_available: true, removed_at: true, removed_reason: true, created_at: true } }),
    seeReviews ? prisma.review.findMany({ where: { vendor_id: id }, orderBy: { created_at: "desc" }, take: 10, select: { id: true, rating: true, comment: true, vendor_reply: true, created_at: true, hidden_at: true, hidden_reason: true, user: { select: { id: true, name: true } } } }) : null,
    seeSupport ? prisma.supportCase.findMany({ where: { vendor_id: id }, orderBy: { created_at: "desc" }, take: 20, select: { id: true, reference: true, subject: true, category: true, status: true, priority: true, opener_role: true, created_at: true, resolved_at: true } }) : null,
  ]);
  const removedCount = await prisma.menuItem.count({ where: { vendor_id: id, removed_at: { not: null } } });
  const demoUsers = await demoAccountIds();
  const live = listingStates.filter((s) => !s.is_archived);
  return {
    business: {
      ...row(v, demoUsers),
      description: v.description,
      phone: v.phone,
      hours: { fixed: v.fixed_hours, opens: v.fixed_hours ? v.opens_at : null, closes: v.fixed_hours ? v.closes_at : null, prepMinutes: v.prep_minutes },
      fulfilment: { pickupSlots: v.pickup_slots, pickupArranged: v.pickup_arranged, deliveryArranged: v.delivery_arranged, leadDays: v.lead_days },
      images: { logo: v.image_url, cover: v.cover_url },
      reviewedAt: v.reviewed_at,
      reviewedBy: v.reviewed_by,
      rejectionReason: v.rejection_reason,
      suspendedReason: v.suspended_reason,
      // Ownership: the vendor account that created the shop is its owner and (today) its only
      // authorised representative; staff are listed separately with business-only permissions.
      representatives: [{ userId: v.user.id, name: v.user.name, email: v.user.email, role: "Owner" }],
      staff: v.members.map((m) => ({ id: m.id, email: m.email, name: m.user?.name ?? null, title: m.title, status: m.status, permissions: m.permissions, acceptedAt: m.accepted_at })),
      ordersByStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count])),
      recentOrders: recent,
      reviews: { visible: reviews.find((r) => r.hidden_at === null)?._count ?? 0, hidden: reviews.filter((r) => r.hidden_at !== null).reduce((s, r) => s + r._count, 0) },
      listings: {
        counts: {
          live: live.reduce((s, x) => s + x._count, 0),
          available: live.filter((x) => x.is_available).reduce((s, x) => s + x._count, 0),
          products: live.filter((x) => x.kind === "PRODUCT").reduce((s, x) => s + x._count, 0),
          services: live.filter((x) => x.kind === "SERVICE").reduce((s, x) => s + x._count, 0),
          archivedByBusiness: listingStates.filter((x) => x.is_archived).reduce((s, x) => s + x._count, 0),
          removedByIsokoHub: removedCount,
        },
        items: listings,
      },
      recentReviews,
      supportCases: cases,
    },
  };
}

export async function auditHistory(actor, rawId, query = {}) {
  const id = parseId(rawId, KIND);
  const v = await load(id);
  // Business records + the owner account's records.
  const biz = await auditFor(actor, { targetType: "Vendor", targetId: id, query });
  const acct = await auditFor(actor, { targetType: "User", targetId: v.user.id, query });
  const items = [...biz.items, ...acct.items].sort((a, b) => b.id - a.id);
  return { ...biz, items, total: biz.total + acct.total };
}

async function lockVendor(tx, id) {
  const [v] = await tx.$queryRaw`SELECT id, user_id, shop_name, approval_status::text AS approval_status, approval_basis::text AS approval_basis, suspended_at, identity_verified_at, ownership_verified_at FROM "Vendor" WHERE id = ${id} FOR UPDATE`;
  if (!v) throw NOT_FOUND(KIND);
  return v;
}

/**
 * Approve or reject a PENDING application. Approval gives market access: it needs the owner,
 * or an admin with businesses.review (+ fresh 2FA on the route), or the Owner's code at the
 * terminal. `identityVerified` / `ownershipVerified` record checks actually done.
 */
export async function review(actor, rawId, input = {}, req = null) {
  const decision = input.decision;
  if (!["approve", "reject"].includes(decision)) throw CONFLICT('Choose "approve" or "reject".');
  authorize(actor, { permission: "businesses.review", kind: decision === "approve" ? "grant" : "remove" });
  const id = parseId(rawId, KIND);
  const reason = parseReason(input.reason);
  const now = new Date();
  const who = auditActor(actor);
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    const v = await lockVendor(tx, id);
    refuseForDemo((await demoAccountIds()).has(v.user_id), "This is an IsokoHub demo shop. Demo shops aren't reviewed or verified.");
    if (v.approval_status !== "PENDING") throw CONFLICT(`This application is ${v.approval_status.toLowerCase()}, not pending.`);
    const data =
      decision === "approve"
        ? {
            approval_status: "APPROVED",
            approval_basis: "REVIEWED",
            reviewed_at: now,
            reviewed_by_id: who.id,
            rejection_reason: null,
            ...(input.identityVerified === true && { identity_verified_at: now }),
            ...(input.ownershipVerified === true && { ownership_verified_at: now }),
          }
        : { approval_status: "REJECTED", reviewed_at: now, reviewed_by_id: who.id, rejection_reason: reason };
    const { count } = await tx.vendor.updateMany({ where: { id, approval_status: "PENDING" }, data });
    if (count !== 1) throw CONFLICT("This application was reviewed meanwhile. Reload and try again.");
    await audit.record(
      {
        actor: who,
        action: decision === "approve" ? "business.approved" : "business.rejected",
        target: { type: "Vendor", id },
        reason,
        details: auditDetails(actor, { shop: v.shop_name, identity_verified: decision === "approve" && input.identityVerified === true, ownership_verified: decision === "approve" && input.ownershipVerified === true }),
        req,
      },
      tx,
    );
  });
  return get(actor, id).catch(() => ({ ok: true }));
}

/** Records identity/ownership checks on an approved (e.g. legacy) business. */
export async function markVerified(actor, rawId, input = {}, req = null) {
  authorize(actor, { permission: "businesses.review", kind: "grant" });
  const id = parseId(rawId, KIND);
  const reason = parseReason(input.reason);
  if (input.identity !== true && input.ownership !== true) throw CONFLICT("Say which check was done: identity and/or ownership.");
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    const v = await lockVendor(tx, id);
    refuseForDemo((await demoAccountIds()).has(v.user_id), "This is an IsokoHub demo shop. It can't be marked verified: it isn't a real business.");
    if (v.approval_status !== "APPROVED") throw CONFLICT("Only an approved business can be marked verified.");
    await tx.vendor.update({ where: { id }, data: { ...(input.identity === true && { identity_verified_at: now }), ...(input.ownership === true && { ownership_verified_at: now }) } });
    await audit.record({ actor: auditActor(actor), action: "business.verified", target: { type: "Vendor", id }, reason, details: auditDetails(actor, { shop: v.shop_name, identity: input.identity === true, ownership: input.ownership === true, basis: v.approval_basis }), req }, tx);
  });
  return get(actor, id).catch(() => ({ ok: true }));
}

export async function suspendBusiness(actor, rawId, rawReason, req = null) {
  authorize(actor, { permission: "businesses.suspend", kind: "remove" });
  const id = parseId(rawId, KIND);
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    const v = await lockVendor(tx, id);
    if (await isMirror(tx, id)) return suspendLocally(tx, actor, v, id, reason, req);
    const { count } = await tx.vendor.updateMany({ where: { id, suspended_at: null }, data: { suspended_at: new Date(), suspended_reason: reason } });
    if (count !== 1) throw CONFLICT("This business is already suspended.");
    await audit.record({ actor: auditActor(actor), action: "business.suspended", target: { type: "Vendor", id }, reason, details: auditDetails(actor, { shop: v.shop_name, hidden: true, new_orders_blocked: true, data_kept: true }), req }, tx);
  });
  return get(actor, id).catch(() => ({ ok: true }));
}

// ── Offline workspace: local decisions on Production businesses (VendorLocalOverlay) ──
// A mirrored business row is read-only offline (D-7 b). Suspension there is LOCAL: it hides the
// business in this workspace only, is never sent to Production and is never overwritten by an
// import. It is audited like any other suspension, marked local_only.
async function isMirror(tx, id) {
  if (!isOfflineRole()) return false;
  const row = await tx.vendor.findUnique({ where: { id }, select: { sync_source: true } });
  return row?.sync_source === "PRODUCTION";
}

async function suspendLocally(tx, actor, v, id, reason, req) {
  const a = auditActor(actor);
  const existing = await tx.vendorLocalOverlay.findUnique({ where: { vendor_id: id } });
  if (existing?.suspended_at) throw CONFLICT("This business is already suspended in this workspace.");
  const data = { suspended_at: new Date(), suspended_reason: reason, suspended_by_id: a.id, suspended_by_label: a.label, updated_at: new Date() };
  await tx.vendorLocalOverlay.upsert({ where: { vendor_id: id }, create: { vendor_id: id, ...data }, update: data });
  await audit.record({ actor: a, action: "business.suspended.local", target: { type: "Vendor", id }, reason, details: auditDetails(actor, { shop: v.shop_name, local_only: true, production_unchanged: true, hidden_in_workspace: true }), req }, tx);
}

async function reinstateLocally(tx, actor, v, id, reason, req) {
  const existing = await tx.vendorLocalOverlay.findUnique({ where: { vendor_id: id } });
  if (!existing?.suspended_at) throw CONFLICT(v.suspended_at ? "This business is suspended on Production; only Production can reinstate it." : "This business isn't suspended in this workspace.");
  await tx.vendorLocalOverlay.update({ where: { vendor_id: id }, data: { suspended_at: null, suspended_reason: null, suspended_by_id: null, suspended_by_label: null, updated_at: new Date() } });
  await audit.record({ actor: auditActor(actor), action: "business.reinstated.local", target: { type: "Vendor", id }, reason, details: auditDetails(actor, { shop: v.shop_name, local_only: true, suspended_since: existing.suspended_at }), req }, tx);
}

/** Offline: an internal note on a business (any business), kept in this workspace only. */
export async function setLocalNote(actor, rawId, rawNote, rawReason, req = null) {
  authorize(actor, { permission: "businesses.suspend", kind: "remove" });
  const id = parseId(rawId, KIND);
  const reason = await routineReason(rawReason);
  if (!isOfflineRole()) throw new AppError("Local notes exist only in the offline workspace.", 409, "SYNC_WRONG_ENVIRONMENT");
  const note = typeof rawNote === "string" ? rawNote.trim().slice(0, 2000) : "";
  await prisma.$transaction(async (tx) => {
    const v = await lockVendor(tx, id);
    const a = auditActor(actor);
    const data = { note: note || null, note_updated_at: new Date(), note_updated_by_id: a.id, note_updated_by_label: a.label, updated_at: new Date() };
    await tx.vendorLocalOverlay.upsert({ where: { vendor_id: id }, create: { vendor_id: id, ...data }, update: data });
    await audit.record({ actor: a, action: note ? "business.note.local.set" : "business.note.local.cleared", target: { type: "Vendor", id }, reason, details: auditDetails(actor, { shop: v.shop_name, local_only: true, note_length: note.length }), req }, tx);
  });
  return { ok: true, vendorId: id, note: note || null };
}

export async function reinstateBusiness(actor, rawId, rawReason, req = null) {
  authorize(actor, { permission: "businesses.suspend", kind: "grant" });
  const id = parseId(rawId, KIND);
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    const v = await lockVendor(tx, id);
    if (await isMirror(tx, id)) return reinstateLocally(tx, actor, v, id, reason, req);
    const { count } = await tx.vendor.updateMany({ where: { id, suspended_at: { not: null } }, data: { suspended_at: null, suspended_reason: null } });
    if (count !== 1) throw CONFLICT("This business isn't suspended.");
    await audit.record({ actor: auditActor(actor), action: "business.reinstated", target: { type: "Vendor", id }, reason, details: auditDetails(actor, { shop: v.shop_name, suspended_since: v.suspended_at }), req }, tx);
  });
  return get(actor, id).catch(() => ({ ok: true }));
}

/** The vendor's own account (sign-in). `rawId` is the BUSINESS id; acts on its owner account. */
async function ownerOf(id) {
  const v = await prisma.vendor.findUnique({ where: { id }, select: { user_id: true, shop_name: true } });
  if (!v) throw NOT_FOUND(KIND);
  return v;
}

async function setAccountSuspension(actor, rawId, rawReason, req, suspend) {
  authorize(actor, { permission: "businesses.suspend", kind: suspend ? "remove" : "grant" });
  const id = parseId(rawId, KIND);
  const reason = parseReason(rawReason);
  const { user_id: userId, shop_name: shop } = await ownerOf(id);
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    const [u] = await tx.$queryRaw`SELECT id, role, email, suspended_at FROM "User" WHERE id = ${userId} FOR UPDATE`;
    if (!u || u.role !== "VENDOR") throw NOT_FOUND("Vendor account");
    const { count } = await tx.user.updateMany({
      where: { id: userId, role: "VENDOR", suspended_at: suspend ? null : { not: null }, ...(!suspend && { OR: [{ suspended_reason: null }, { suspended_reason: { not: "Account deleted" } }] }) },
      data: suspend ? { suspended_at: new Date(), suspended_reason: reason, token_version: { increment: 1 } } : { suspended_at: null, suspended_reason: null },
    });
    if (count !== 1) throw CONFLICT(suspend ? "This vendor account is already suspended." : "This vendor account isn't suspended, or it was deleted.");
    await audit.record({ actor: auditActor(actor), action: suspend ? "vendor.account_suspended" : "vendor.account_reinstated", target: { type: "User", id: userId }, reason, details: auditDetails(actor, { email: u.email, business_id: id, shop, ...(suspend && { sessions_ended: true }) }), req }, tx);
  });
  return get(actor, id).catch(() => ({ ok: true }));
}

export const suspendAccount = (actor, id, reason, req) => setAccountSuspension(actor, id, reason, req, true);
export const reinstateAccount = (actor, id, reason, req) => setAccountSuspension(actor, id, reason, req, false);

export async function endSessions(actor, rawId, rawReason, req = null) {
  authorize(actor, { permission: "businesses.sessions", kind: "remove" });
  const id = parseId(rawId, KIND);
  const reason = await routineReason(rawReason);
  const { user_id: userId, shop_name: shop } = await ownerOf(id);
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    await tx.user.update({ where: { id: userId }, data: { token_version: { increment: 1 } } });
    await audit.record({ actor: auditActor(actor), action: "vendor.sessions_ended", target: { type: "User", id: userId }, reason, details: auditDetails(actor, { business_id: id, shop }), req }, tx);
  });
  return { message: "Every session of this vendor has ended. They must sign in again." };
}

export async function passwordReset(actor, rawId, rawReason, req = null) {
  const id = parseId(rawId, KIND);
  const { user_id: userId } = await ownerOf(id);
  refuseForDemo((await demoAccountIds()).has(userId), "This is an IsokoHub demo shop. Its sign-in details never change, so no password reset is sent.");
  return sendPasswordReset(actor, String(userId), rawReason, req, { permission: "businesses.sessions", role: "VENDOR", action: "vendor.password_reset_sent" });
}
