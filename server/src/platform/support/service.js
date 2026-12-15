// Support cases and disputes.
//
// Requesters (customers and vendors, ordinary shop sessions) open cases, see their own cases'
// messages and status history, and reply. Staff (support.view / support.manage) see every case,
// reply, keep INTERNAL notes (a separate table never returned to requesters), assign, escalate,
// resolve and close. Messages and reports are never edited or deleted.
import crypto from "node:crypto";
import prisma from "../../utils/prisma.js";
import * as audit from "../audit.js";
import { AppError } from "../../utils/errors.js";
import { authorize, auditActor, auditDetails, parseId, parseReason, cleanText, paging, pageResult, NOT_FOUND, CONFLICT } from "../actors.js";
import { userRefClauses } from "../userRef.js";
import { routineReason } from "../reasons.js";

export const CATEGORIES = {
  question: "General question",
  order_problem: "Problem with an order",
  payment: "Payment",
  dispute: "Dispute between customer and shop",
  report_listing: "Report a listing",
  report_review: "Report a review",
  account: "Account",
  other: "Other",
};
const OPEN_STATES = ["OPEN", "IN_PROGRESS", "ESCALATED"];
const reference = () => `CS-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

// ── Requester side (customer / vendor) ──

export async function openCase(user, input = {}, req = null) {
  const category = CATEGORIES[input.category] ? input.category : null;
  if (!category) throw new AppError("Choose what the case is about.", 400, "VALIDATION");
  const subject = cleanText(input.subject, { field: "Subject", min: 4, max: 140 });
  const body = cleanText(input.message, { field: "Message", min: 10, max: 5000 });
  let orderId = null;
  let vendorId = null;
  if (input.orderId != null && input.orderId !== "") {
    const id = parseId(String(input.orderId), "Order");
    const o = await prisma.order.findUnique({ where: { id }, select: { id: true, customer_id: true, vendor_id: true, vendor: { select: { user_id: true } } } });
    if (!o || (o.customer_id !== user.id && o.vendor.user_id !== user.id)) throw NOT_FOUND("Order");
    orderId = o.id;
    vendorId = o.vendor_id;
  }
  if (input.vendorId != null && input.vendorId !== "" && !vendorId) {
    const v = await prisma.vendor.findUnique({ where: { id: parseId(String(input.vendorId), "Shop") }, select: { id: true } });
    if (!v) throw NOT_FOUND("Shop");
    vendorId = v.id;
  }
  if (user.role === "VENDOR" && !vendorId) vendorId = (await prisma.vendor.findUnique({ where: { user_id: user.id }, select: { id: true } }))?.id ?? null;
  const c = await prisma.$transaction(async (tx) => {
    const c = await tx.supportCase.create({
      data: { reference: reference(), opened_by_id: user.id, opener_role: user.role, subject, category, order_id: orderId, vendor_id: vendorId, priority: category === "dispute" ? "HIGH" : "NORMAL", messages: { create: { author_id: user.id, author_role: user.role, body } }, events: { create: { action: "opened", actor_label: user.role.toLowerCase() } } },
    });
    await audit.record({ actor: { id: user.id, role: user.role, label: null }, action: "support.case_opened", target: { type: "SupportCase", id: c.id }, details: { reference: c.reference, category }, req }, tx);
    return c;
  });
  return { case: await requesterView(user, c.id) };
}

async function requesterView(user, id) {
  const c = await prisma.supportCase.findFirst({
    where: { id, opened_by_id: user.id },
    select: {
      id: true, reference: true, subject: true, category: true, status: true, created_at: true, updated_at: true, resolved_at: true, resolution: true,
      order: { select: { id: true, code: true } }, vendor: { select: { id: true, shop_name: true } },
      messages: { orderBy: { id: "asc" }, select: { id: true, body: true, author_role: true, created_at: true, author: { select: { name: true } } } },
      // Status history only: no assignee names, no internal notes.
      events: { where: { action: { in: ["opened", "status", "resolved", "closed", "reopened"] } }, orderBy: { id: "asc" }, select: { action: true, details: true, created_at: true } },
    },
  });
  if (!c) throw NOT_FOUND("Case");
  return {
    ...c,
    messages: c.messages.map((m) => ({ id: m.id, body: m.body, from: ["CUSTOMER", "VENDOR"].includes(m.author_role) ? "you" : "IsokoHub support", at: m.created_at, name: ["CUSTOMER", "VENDOR"].includes(m.author_role) ? m.author?.name : "IsokoHub support" })),
    // Only the status change itself: staff reasons (e.g. why it was escalated) stay internal.
    events: c.events.map((e) => ({ action: e.action, created_at: e.created_at, details: e.details ? { from: e.details.from ?? null, to: e.details.to ?? null } : null })),
  };
}

export async function myCases(user) {
  const rows = await prisma.supportCase.findMany({ where: { opened_by_id: user.id }, orderBy: { id: "desc" }, select: { id: true, reference: true, subject: true, category: true, status: true, created_at: true, updated_at: true } });
  return { cases: rows, categories: CATEGORIES };
}

export const myCase = async (user, rawId) => ({ case: await requesterView(user, parseId(rawId, "Case")) });

export async function requesterReply(user, rawId, input = {}) {
  const id = parseId(rawId, "Case");
  const body = cleanText(input.message, { field: "Message", min: 2, max: 5000 });
  await prisma.$transaction(async (tx) => {
    const c = await tx.supportCase.findFirst({ where: { id, opened_by_id: user.id }, select: { status: true } });
    if (!c) throw NOT_FOUND("Case");
    if (c.status === "CLOSED") throw CONFLICT("This case is closed. Open a new case if you need more help.");
    await tx.caseMessage.create({ data: { case_id: id, author_id: user.id, author_role: user.role, body } });
    if (c.status === "RESOLVED") {
      await tx.supportCase.update({ where: { id }, data: { status: "OPEN", resolved_at: null } });
      await tx.caseEvent.create({ data: { case_id: id, action: "reopened", actor_label: user.role.toLowerCase() } });
    } else await tx.supportCase.update({ where: { id }, data: { updated_at: new Date() } });
  });
  return myCase(user, String(id));
}

// ── Staff side ──

export async function list(actor, query = {}) {
  authorize(actor, { permission: "support.view" });
  const p = paging(query);
  const where = {};
  if (["OPEN", "IN_PROGRESS", "ESCALATED", "RESOLVED", "CLOSED"].includes(query.status)) where.status = query.status;
  else if (query.status === "active") where.status = { in: OPEN_STATES };
  if (CATEGORIES[query.category]) where.category = query.category;
  if (query.mine === "1" && actor.kind === "platform") where.assigned_to_id = actor.id;
  if (query.q) where.OR = [{ reference: { contains: String(query.q), mode: "insensitive" } }, { subject: { contains: String(query.q), mode: "insensitive" } }, ...userRefClauses(String(query.q), (ref) => ({ opened_by: { user_ref: ref } }))];
  const [items, total] = await Promise.all([
    prisma.supportCase.findMany({ where, orderBy: [{ updated_at: "desc" }], take: p.take, skip: p.skip, select: { id: true, reference: true, subject: true, category: true, status: true, priority: true, opener_role: true, created_at: true, updated_at: true, opened_by: { select: { id: true, user_ref: true, name: true } }, assigned_to: { select: { id: true, name: true } }, vendor: { select: { id: true, shop_name: true } }, order: { select: { id: true, code: true } }, _count: { select: { messages: true, notes: true } } } }),
    prisma.supportCase.count({ where }),
  ]);
  return { ...pageResult(items, total, p), categories: CATEGORIES };
}

export async function get(actor, rawId) {
  authorize(actor, { permission: "support.view" });
  const id = parseId(rawId, "Case");
  const c = await prisma.supportCase.findUnique({
    where: { id },
    include: {
      opened_by: { select: { id: true, user_ref: true, name: true, email: true, role: true } },
      assigned_to: { select: { id: true, name: true } },
      vendor: { select: { id: true, shop_name: true } },
      order: { select: { id: true, code: true, status: true, total_amount: true, payment_status: true } },
      messages: { orderBy: { id: "asc" }, include: { author: { select: { id: true, name: true } } } },
      notes: { orderBy: { id: "asc" }, include: { author: { select: { id: true, name: true } } } },
      events: { orderBy: { id: "asc" } },
    },
  });
  if (!c) throw NOT_FOUND("Case");
  return { case: c, categories: CATEGORIES };
}

async function withCase(actor, rawId, fn, { permission = "support.manage", kind = "remove" } = {}) {
  authorize(actor, { permission, kind });
  const id = parseId(rawId, "Case");
  await prisma.$transaction(async (tx) => {
    const [c] = await tx.$queryRaw`SELECT id, reference, status::text AS status, assigned_to_id FROM "SupportCase" WHERE id = ${id} FOR UPDATE`;
    if (!c) throw NOT_FOUND("Case");
    await fn(tx, c);
  });
  return get(actor, String(id));
}

const staffLabel = (actor) => (actor.kind === "terminal" ? actor.label : actor.label || actor.role);

export const reply = (actor, rawId, input = {}, req = null) =>
  withCase(actor, rawId, async (tx, c) => {
    if (c.status === "CLOSED") throw CONFLICT("This case is closed.");
    const body = cleanText(input.message, { field: "Message", min: 2, max: 5000 });
    const reason = input.reason ? parseReason(input.reason) : null;
    await tx.caseMessage.create({ data: { case_id: c.id, author_id: auditActor(actor).id, author_role: auditActor(actor).role, body } });
    if (c.status === "OPEN") {
      await tx.supportCase.update({ where: { id: c.id }, data: { status: "IN_PROGRESS" } });
      await tx.caseEvent.create({ data: { case_id: c.id, action: "status", actor_label: staffLabel(actor), details: { from: c.status, to: "IN_PROGRESS" } } });
    } else await tx.supportCase.update({ where: { id: c.id }, data: { updated_at: new Date() } });
    await audit.record({ actor: auditActor(actor), action: "support.replied", target: { type: "SupportCase", id: c.id }, reason, details: auditDetails(actor, { reference: c.reference }), req }, tx);
  });

export const addNote = async (actor, rawId, input = {}, req = null) => {
  const reason = await routineReason(input.reason); // routine: may be empty (owner setting)
  return withCase(actor, rawId, async (tx, c) => {
    const body = cleanText(input.note, { field: "Note", min: 2, max: 5000 });
    await tx.caseNote.create({ data: { case_id: c.id, author_id: auditActor(actor).id, body } });
    await audit.record({ actor: auditActor(actor), action: "support.note_added", target: { type: "SupportCase", id: c.id }, reason, details: auditDetails(actor, { reference: c.reference }), req }, tx);
  });
};

export const assign = async (actor, rawId, input = {}, req = null) => {
  const reason = await routineReason(input.reason); // routine: may be empty (owner setting)
  return withCase(actor, rawId, async (tx, c) => {
    let assignee = null;
    if (input.adminId != null && input.adminId !== "") {
      const id = parseId(String(input.adminId), "Administrator");
      const u = await tx.user.findUnique({ where: { id }, select: { id: true, role: true, name: true, platform_admin: { select: { status: true } } } });
      if (!u || !(u.role === "PLATFORM_OWNER" || (u.role === "PLATFORM_ADMIN" && u.platform_admin?.status === "ACTIVE"))) throw new AppError("Assign to the owner or an active administrator.", 400, "VALIDATION");
      assignee = u;
    }
    await tx.supportCase.update({ where: { id: c.id }, data: { assigned_to_id: assignee?.id ?? null } });
    await tx.caseEvent.create({ data: { case_id: c.id, action: "assigned", actor_label: staffLabel(actor), details: { to: assignee?.name ?? null } } });
    await audit.record({ actor: auditActor(actor), action: "support.assigned", target: { type: "SupportCase", id: c.id }, reason, details: auditDetails(actor, { reference: c.reference, assignee_id: assignee?.id ?? null }), req }, tx);
  });
};

export async function setStatus(actor, rawId, input = {}, req = null) {
  const to = String(input.status || "").toUpperCase();
  const allowed = ["OPEN", "IN_PROGRESS", "ESCALATED", "RESOLVED", "CLOSED"];
  if (!allowed.includes(to)) throw new AppError(`Choose a status: ${allowed.join(", ")}.`, 400, "VALIDATION");
  if (to === "ESCALATED") return escalate(actor, rawId, input, req);
  if (to === "RESOLVED") return resolve(actor, rawId, input, req);
  if (to === "CLOSED") return close(actor, rawId, input, req);
  if (to === "OPEN") return reopen(actor, rawId, input, req);
  const reason = await routineReason(input.reason); // IN_PROGRESS: routine (escalate/resolve/close/reopen keep their own rules)
  return withCase(actor, rawId, async (tx, c) => {
    if (!["OPEN", "ESCALATED"].includes(c.status)) throw CONFLICT(`This case can't transition from ${c.status} to IN_PROGRESS.`);
    await tx.supportCase.update({ where: { id: c.id }, data: { status: to, updated_at: new Date() } });
    await tx.caseEvent.create({ data: { case_id: c.id, action: "status", actor_label: staffLabel(actor), details: { from: c.status, to, reason } } });
    await audit.record({ actor: auditActor(actor), action: "support.status_changed", target: { type: "SupportCase", id: c.id }, reason, details: auditDetails(actor, { reference: c.reference, from: c.status, to }), req }, tx);
  });
}

function transition(to, { from, action, needReason = false, set = {} }) {
  return (actor, rawId, input = {}, req = null) =>
    withCase(actor, rawId, async (tx, c) => {
      if (!from.includes(c.status)) throw CONFLICT(`This case is ${c.status.toLowerCase().replace("_", " ")}; that action doesn't apply.`);
      const reason = needReason ? parseReason(input.reason) : input.reason ? String(input.reason).slice(0, 500) : null;
      const resolution = to === "RESOLVED" ? cleanText(input.resolution, { field: "Resolution", min: 5, max: 2000 }) : undefined;
      await tx.supportCase.update({ where: { id: c.id }, data: { status: to, ...set(), ...(resolution && { resolution }) } });
      await tx.caseEvent.create({ data: { case_id: c.id, action: to === "RESOLVED" ? "resolved" : to === "CLOSED" ? "closed" : to === "OPEN" ? "reopened" : "status", actor_label: staffLabel(actor), details: { from: c.status, to, ...(reason && { reason }) } } });
      await audit.record({ actor: auditActor(actor), action, target: { type: "SupportCase", id: c.id }, reason, details: auditDetails(actor, { reference: c.reference, from: c.status, to }), req }, tx);
    });
}

export const escalate = transition("ESCALATED", { from: ["OPEN", "IN_PROGRESS"], action: "support.escalated", needReason: true, set: () => ({ escalated_at: new Date(), priority: "URGENT" }) });
export const resolve = transition("RESOLVED", { from: ["OPEN", "IN_PROGRESS", "ESCALATED"], action: "support.resolved", set: () => ({ resolved_at: new Date() }) });
export const close = transition("CLOSED", { from: ["RESOLVED"], action: "support.closed", set: () => ({}) });
export const reopen = transition("OPEN", { from: ["RESOLVED", "CLOSED"], action: "support.reopened", needReason: true, set: () => ({ resolved_at: null }) });
