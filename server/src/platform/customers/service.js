// Customer management (Admin Portal + terminal). Every function takes an `actor` (actors.js)
// and checks it first; the same code serves the API routes and the CLI.
//
// Targets are CUSTOMER accounts only: a vendor, the owner or an administrator is never a valid
// target here. Status changes lock the row, are conditional (a race or a stale view can't
// double-apply) and are audited in the same transaction. Suspension blocks sign-in and ends
// every session; it deletes nothing (orders, reviews, favourites stay).
import prisma from "../../utils/prisma.js";
import { withPresence } from "../../services/presence.js";
import * as audit from "../audit.js";
import * as tokens from "../../services/authTokens.js";
import * as email from "../../services/email/emailService.js";
import { AppError } from "../../utils/errors.js";
import { authorize, can, auditActor, auditDetails, parseId, parseReason, paging, pageResult, NOT_FOUND, CONFLICT } from "../actors.js";
import { auditFor } from "../auditQuery.js";
import { userRefClauses } from "../userRef.js";
import { DELETED_REASON } from "../accounts/deleteService.js";
import { deletedFilter } from "../accounts/deletedFilter.js";
import { routineReason } from "../reasons.js";

const KIND = "Customer";

function searchWhere(q) {
  const s = typeof q === "string" ? q.trim() : "";
  if (!s) return {};
  const or = [{ name: { contains: s, mode: "insensitive" } }, { email: { contains: s, mode: "insensitive" } }, { phone: { contains: s } }];
  if (/^\d+$/.test(s) && s.length < 10) or.push({ id: Number(s) });
  or.push(...userRefClauses(s));
  return { OR: or };
}

export function statusOf(u) {
  if (u.suspended_reason === DELETED_REASON) return "DELETED";
  if (u.suspended_at) return "SUSPENDED";
  if (!u.email_verified_at) return "UNVERIFIED";
  return "ACTIVE";
}

const LIST_SELECT = { id: true, user_ref: true, name: true, avatar_url: true, email: true, phone: true, email_verified_at: true, google_id: true, suspended_at: true, suspended_reason: true, created_at: true, _count: { select: { orders: true } } };

const row = (u) => ({
  id: u.id,
  userRef: u.user_ref,
  name: u.name,
  avatarUrl: u.avatar_url ?? null,
  email: u.email,
  phone: u.phone,
  status: statusOf(u),
  emailVerified: !!u.email_verified_at,
  googleLinked: !!u.google_id,
  suspended: !!u.suspended_at,
  orders: u._count?.orders ?? 0,
  createdAt: u.created_at,
});

export async function list(actor, query = {}) {
  authorize(actor, { permission: "customers.view" });
  const p = paging(query);
  // Deleted accounts are listed only with ?status=deleted (accounts/deletedFilter.js).
  const where = { role: "CUSTOMER", AND: [searchWhere(query.q), deletedFilter(query.status)] };
  if (query.status === "suspended") where.suspended_at = { not: null };
  if (query.status === "active") Object.assign(where, { suspended_at: null, email_verified_at: { not: null } });
  if (query.status === "unverified") where.email_verified_at = null;
  const [items, total] = await Promise.all([
    prisma.user.findMany({ where, select: LIST_SELECT, orderBy: { id: "desc" }, take: p.take, skip: p.skip }),
    prisma.user.count({ where }),
  ]);
  return pageResult(await withPresence(items.map(row)), total, p);
}

async function load(id) {
  const u = await prisma.user.findFirst({
    where: { id, role: "CUSTOMER" },
    select: { ...LIST_SELECT, suspended_reason: true, token_version: true, avatar_url: true, address: true, totp_enabled_at: true, password_hash: true, pending_email: true, candidate_profile: { select: { id: true, _count: { select: { applications: true } } } }, _count: { select: { orders: true, reviews: true, favorites: true } } },
  });
  if (!u) throw NOT_FOUND(KIND);
  return u;
}

export async function get(actor, rawId) {
  authorize(actor, { permission: "customers.view" });
  const id = parseId(rawId, KIND);
  const u = await load(id);
  const [byStatus, spent, recent, cases] = await Promise.all([
    prisma.order.groupBy({ by: ["status"], where: { customer_id: id }, _count: true }),
    prisma.order.aggregate({ where: { customer_id: id, status: "COMPLETED" }, _sum: { total_amount: true } }),
    prisma.order.findMany({ where: { customer_id: id }, orderBy: { created_at: "desc" }, take: 10, select: { id: true, code: true, status: true, total_amount: true, payment_status: true, payment_method: true, created_at: true, vendor: { select: { id: true, shop_name: true } } } }),
    prisma.supportCase.count({ where: { opened_by_id: id } }),
  ]);
  const caseList = can(actor, { permission: "support.view" })
    ? await prisma.supportCase.findMany({ where: { opened_by_id: id }, orderBy: { created_at: "desc" }, take: 20, select: { id: true, reference: true, subject: true, category: true, status: true, created_at: true, resolved_at: true } })
    : null;
  return {
    customer: {
      ...row(u),
      suspendedReason: u.suspended_reason,
      // Profile the customer chose to share. Security state only as yes/no: no hashes, codes or tokens.
      avatarUrl: u.avatar_url,
      address: u.address,
      security: { hasPassword: !!u.password_hash, twoFactor: !!u.totp_enabled_at, emailChangePending: !!u.pending_email },
      supportCaseList: caseList,
      reviews: u._count.reviews,
      favorites: u._count.favorites,
      supportCases: cases,
      candidate: u.candidate_profile ? { applications: u.candidate_profile._count.applications } : null,
      ordersByStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count])),
      completedOrderValue: spent._sum.total_amount || 0,
      recentOrders: recent,
    },
  };
}

export async function orders(actor, rawId, query = {}) {
  authorize(actor, { permission: "customers.view" });
  const id = parseId(rawId, KIND);
  await load(id);
  const p = paging(query);
  const where = { customer_id: id };
  const [items, total] = await Promise.all([
    prisma.order.findMany({ where, orderBy: { created_at: "desc" }, take: p.take, skip: p.skip, select: { id: true, code: true, status: true, subtotal: true, discount: true, total_amount: true, payment_method: true, payment_status: true, pickup_time: true, fulfilment: true, schedule_status: true, appointment_for: true, requested_for: true, created_at: true, cancel_reason: true, vendor: { select: { id: true, shop_name: true } }, _count: { select: { items: true } } } }),
    prisma.order.count({ where }),
  ]);
  return pageResult(items, total, p);
}

export async function auditHistory(actor, rawId, query = {}) {
  const id = parseId(rawId, KIND);
  await load(id);
  return auditFor(actor, { targetType: "User", targetId: id, query });
}

/** Locks the CUSTOMER row (FOR UPDATE) inside a transaction. */
async function lock(tx, id) {
  const [u] = await tx.$queryRaw`SELECT id, email, role, suspended_at FROM "User" WHERE id = ${id} FOR UPDATE`;
  if (!u || u.role !== "CUSTOMER") throw NOT_FOUND(KIND);
  return u;
}

export async function suspend(actor, rawId, rawReason, req = null) {
  authorize(actor, { permission: "customers.suspend", kind: "remove" });
  const id = parseId(rawId, KIND);
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const u = await lock(tx, id);
    const { count } = await tx.user.updateMany({ where: { id, role: "CUSTOMER", suspended_at: null }, data: { suspended_at: new Date(), suspended_reason: reason, token_version: { increment: 1 } } });
    if (count !== 1) throw CONFLICT("This customer is already suspended.");
    await audit.record({ actor: auditActor(actor), action: "customer.suspended", target: { type: "User", id }, reason, details: auditDetails(actor, { email: u.email, sessions_ended: true }), req }, tx);
  });
  return get(actor, id).catch(() => ({ ok: true }));
}

export async function reinstate(actor, rawId, rawReason, req = null) {
  authorize(actor, { permission: "customers.suspend", kind: "grant" });
  const id = parseId(rawId, KIND);
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const u = await lock(tx, id);
    const { count } = await tx.user.updateMany({ where: { id, role: "CUSTOMER", suspended_at: { not: null }, OR: [{ suspended_reason: null }, { suspended_reason: { not: DELETED_REASON } }] }, data: { suspended_at: null, suspended_reason: null } });
    if (count !== 1) throw CONFLICT("This customer isn't suspended, or the account was deleted.");
    await audit.record({ actor: auditActor(actor), action: "customer.reinstated", target: { type: "User", id }, reason, details: auditDetails(actor, { email: u.email, suspended_since: u.suspended_at }), req }, tx);
  });
  return get(actor, id).catch(() => ({ ok: true }));
}

export async function endSessions(actor, rawId, rawReason, req = null) {
  authorize(actor, { permission: "customers.sessions", kind: "remove" });
  const id = parseId(rawId, KIND);
  const reason = await routineReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const u = await lock(tx, id);
    await tx.user.update({ where: { id }, data: { token_version: { increment: 1 } } });
    await audit.record({ actor: auditActor(actor), action: "customer.sessions_ended", target: { type: "User", id }, reason, details: auditDetails(actor, { email: u.email }), req }, tx);
  });
  return { message: "Every session of this customer has ended. They must sign in again." };
}

/**
 * Starts the normal password reset: a 6-digit code goes to the account's OWN email address.
 * Nobody here ever sees or sets the password, and nothing secret is returned or logged.
 */
export async function sendPasswordReset(actor, rawId, rawReason, req = null, { permission = "customers.password_reset", role = "CUSTOMER", action = "customer.password_reset_sent", kind = "remove", auth = null } = {}) {
  authorize(actor, auth || { permission, kind });
  const id = parseId(rawId, "Account");
  const reason = await routineReason(rawReason);
  const u = await prisma.user.findFirst({ where: { id, role } });
  if (!u) throw NOT_FOUND("Account");
  if (u.suspended_at) throw CONFLICT("This account is suspended. Reinstate it before sending a password reset.");
  if (!u.email_verified_at) throw CONFLICT("This account hasn't confirmed its email, so a reset email can't be trusted to reach its owner.");
  let code;
  try {
    code = await tokens.createCode(u.id, "RESET_PASSWORD");
  } catch (err) {
    if (err instanceof AppError) throw new AppError("A reset code was sent to this account very recently. Wait a minute and try again.", 429, "RESET_TOO_SOON");
    throw err;
  }
  const delivery = await email.sendPasswordResetCode(u, code);
  await audit.record({ actor: auditActor(actor), action, target: { type: "User", id }, reason, details: auditDetails(actor, { email: u.email, delivered_via: delivery?.via ?? null }), req });
  if (!delivery?.via) throw new AppError("The reset email couldn't be sent (email delivery failed). Nothing else was changed; try again later.", 502, "EMAIL_FAILED");
  return { message: `A password-reset code was sent to the account's own email address${delivery.via === "console" ? " (development: printed to the server console, not emailed)" : ""}.`, deliveredVia: delivery.via };
}
