// Collection/delivery arrangements for orders that are not picked up in a 10-minute slot.
//
// Three things are kept apart (never assumed to be the same moment):
//   production period  production_from .. production_to   (vendor estimate, any length)
//   expected ready     ready_by                            (vendor estimate)
//   appointment        appointment_for                     (agreed by BOTH parties)
//
// Negotiation: the customer's original request (requested_for) is never overwritten. The open
// offer lives in proposal_for/proposal_by until the OTHER party accepts it; only then does it
// become appointment_for and the status CONFIRMED. Every step is appended to OrderScheduleEvent
// (who, what, when, environment) and to the audit log, and bumps schedule_version, which every
// write must quote (concurrent or repeated submissions get a 409 instead of a silent overwrite).
//
// The order lifecycle (SUBMITTED → ACCEPTED → PREPARING → READY → COMPLETED / CANCELLED) is NOT
// duplicated here: "ready" and "completed" are the order's own statuses. An arranged order can't
// be completed before its appointment is confirmed (enforced in the vendor status route).
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import * as audit from "../platform/audit.js";
import * as email from "../services/email/emailService.js";
import { notify, orderEvent } from "../realtime.js";

export const ARRANGED = ["PICKUP_ARRANGED", "DELIVERY_ARRANGED"];
export const METHODS = ["PICKUP_SLOT", ...ARRANGED];
const ACTIVE = ["SUBMITTED", "ACCEPTED", "PREPARING", "READY"];
const DAY = 864e5;
/** Sanity bound on any date typed in (catches typos such as 2062); not a production limit. */
const MAX_AHEAD_DAYS = 3 * 366;

/** Which methods a shop offers (a shop always offers at least one; DB CHECK). */
export function methodsOf(vendor) {
  const out = [];
  if (vendor.pickup_slots !== false) out.push("PICKUP_SLOT");
  if (vendor.pickup_arranged) out.push("PICKUP_ARRANGED");
  if (vendor.delivery_arranged) out.push("DELIVERY_ARRANGED");
  return out;
}

export function parseWhen(value, label, { future = true } = {}) {
  if (value === undefined || value === null || value === "") throw new AppError(`${label} is required`, 400);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new AppError(`${label} is not a valid date and time`, 400);
  if (future && d.getTime() < Date.now() + 60_000) throw new AppError(`${label} must be in the future`, 400);
  if (d.getTime() > Date.now() + MAX_AHEAD_DAYS * DAY) throw new AppError(`${label} is too far ahead. Check the year.`, 400);
  return d;
}

const optionalWhen = (v, label) => (v === undefined || v === null || v === "" ? null : parseWhen(v, label, { future: false }));
const text = (v, max) => (v === undefined || v === null || String(v).trim() === "" ? null : String(v).trim().slice(0, max));

/** Validates the scheduling part of a new arranged order. */
export function checkoutSchedule(vendor, body) {
  const fulfilment = body.fulfilment || "PICKUP_SLOT";
  if (!METHODS.includes(fulfilment)) throw new AppError("Unknown way to receive the order", 400);
  if (!methodsOf(vendor).includes(fulfilment)) {
    const names = { PICKUP_SLOT: "pickup slots", PICKUP_ARRANGED: "pickup by arrangement", DELIVERY_ARRANGED: "delivery" };
    throw new AppError(`${vendor.shop_name} doesn't offer ${names[fulfilment]}. Refresh the page to see how it works.`, 400, "FULFILMENT_NOT_OFFERED");
  }
  if (fulfilment === "PICKUP_SLOT") return { fulfilment };
  const requested = parseWhen(body.requested_for, fulfilment === "DELIVERY_ARRANGED" ? "The delivery date and time" : "The collection date and time");
  // The shop's usual production time: the earliest DAY a customer may ask for. One day of grace
  // covers the customer's time zone (the calendar there already starts at today + lead days).
  if (vendor.lead_days > 0 && requested.getTime() < Date.now() + (vendor.lead_days - 1) * DAY) {
    throw new AppError(`${vendor.shop_name} usually needs ${vendor.lead_days} day${vendor.lead_days === 1 ? "" : "s"} to make an order. Choose a later date.`, 400, "LEAD_TIME");
  }
  const address = text(body.delivery_address, 300);
  if (fulfilment === "DELIVERY_ARRANGED" && (!address || address.length < 4)) throw new AppError("Enter the delivery address", 400);
  return {
    fulfilment,
    schedule_status: "REQUESTED",
    requested_for: requested,
    proposal_for: requested,
    proposal_by: "CUSTOMER",
    schedule_note: text(body.schedule_note, 500),
    delivery_address: fulfilment === "DELIVERY_ARRANGED" ? address : null,
  };
}

const actorLabel = (user) => (user?.user_ref ? `user ${user.user_ref}` : user ? `user #${user.id}` : null);

/** First history row of a new arranged order (inside the order's transaction). */
export function requestedEvent(order, user) {
  return {
    order_id: order.id, kind: "REQUESTED", status_after: "REQUESTED", for_at: order.requested_for,
    reason: order.schedule_note, actor_id: user.id, actor_role: user.role, actor_label: actorLabel(user),
    environment: audit.auditEnvironment(),
  };
}

// ── Transitions ───────────────────────────────────────────
// Each action: who may do it, from which schedule statuses, and the change it makes.
const ACTIONS = {
  // vendor
  estimate: { by: "VENDOR" },
  confirm: { by: "VENDOR", from: ["REQUESTED", "REVIEWING"] },
  propose: { by: "VENDOR", from: ["REQUESTED", "REVIEWING", "PROPOSED", "CONFIRMED", "CANCELLED"] },
  cancel: { by: "VENDOR", from: ["REQUESTED", "REVIEWING", "PROPOSED", "CONFIRMED"] },
  // customer
  accept: { by: "CUSTOMER", from: ["PROPOSED"] },
  decline: { by: "CUSTOMER", from: ["PROPOSED"] },
  request: { by: "CUSTOMER", from: ["REVIEWING", "CANCELLED", "PROPOSED"] },
};

/**
 * The production period and expected ready date (calendar days), validated. Returns null when
 * none was sent. `required`: the estimate action needs at least one of them.
 */
function readProduction(body, now, { required = false } = {}) {
  const from = optionalWhen(body.production_from, "The production start");
  const to = optionalWhen(body.production_to, "The production end");
  const ready = optionalWhen(body.ready_by, "The expected ready date");
  if (!from && !to && !ready) {
    if (required) throw new AppError("Enter the production period or the expected ready date", 400);
    return null;
  }
  if (from && to && to < from) throw new AppError("The production period must end after it starts", 400);
  if (ready && from && ready < from) throw new AppError("The expected ready date can't be before production starts", 400);
  if (ready && to && ready < to) throw new AppError("The expected ready date can't be before production ends", 400);
  if (ready && ready.getTime() < now.getTime() - DAY) throw new AppError("The expected ready date is in the past", 400);
  return { production_from: from, production_to: to, ready_by: ready };
}

function plan(order, action, body) {
  const now = new Date();
  const ev = { kind: null, for_at: null, reason: null };
  const data = {};
  const reason = text(body.reason, 500);
  // confirm / propose may carry the production plan too (one step: "in production 15–19 Dec,
  // delivered 20 Dec at 10:00"); it is stored and recorded on the same history row.
  const prod = action === "estimate" ? readProduction(body, now, { required: true }) : ["confirm", "propose"].includes(action) ? readProduction(body, now) : null;
  // The production must END by the appointment; an estimate's ready date or last day is checked.
  const doneBy = prod ? prod.ready_by || prod.production_to : order.ready_by;
  if (prod) {
    Object.assign(data, prod);
    Object.assign(ev, prod);
  }

  if (action === "estimate") {
    if (doneBy && order.appointment_for && doneBy > order.appointment_for) throw new AppError("The expected ready date is after the agreed appointment. Propose a new appointment first.", 400);
    if (order.schedule_status === "REQUESTED") data.schedule_status = "REVIEWING";
    Object.assign(ev, { kind: "ESTIMATED", reason });
  } else if (action === "confirm") {
    if (order.proposal_by !== "CUSTOMER" || !order.proposal_for) throw new AppError("There is no customer request to confirm. Propose a date and time instead.", 400);
    if (order.proposal_for.getTime() < now.getTime()) throw new AppError("The requested time has passed. Propose a new date and time.", 400);
    if (doneBy && doneBy > order.proposal_for) throw new AppError(prod ? "The order would be ready after the requested time. Propose a later time instead." : "Your expected ready date is after the requested time. Propose a later time or change the estimate.", 400);
    Object.assign(data, { schedule_status: "CONFIRMED", appointment_for: order.proposal_for, proposal_for: null, proposal_by: null });
    Object.assign(ev, { kind: "CONFIRMED", for_at: order.proposal_for, reason });
  } else if (action === "propose") {
    const at = parseWhen(body.for_at, "The proposed date and time");
    if (!reason) throw new AppError("Explain to the customer why you're proposing this time", 400);
    if (doneBy && doneBy > at) throw new AppError(prod ? "The proposed time is before the order would be ready. Choose a later time or earlier production dates." : "The proposed time is before your expected ready date", 400);
    const change = order.schedule_status === "CONFIRMED";
    // A change keeps the previous agreement visible until the customer answers.
    Object.assign(data, { schedule_status: "PROPOSED", proposal_for: at, proposal_by: "VENDOR" });
    Object.assign(ev, { kind: change ? "CHANGED" : "PROPOSED", for_at: at, reason });
  } else if (action === "cancel") {
    if (!reason) throw new AppError("Tell the customer why the arrangement is cancelled", 400);
    Object.assign(data, { schedule_status: "CANCELLED", appointment_for: null, proposal_for: null, proposal_by: null });
    Object.assign(ev, { kind: "CANCELLED", reason });
  } else if (action === "accept") {
    if (order.proposal_by !== "VENDOR" || !order.proposal_for) throw new AppError("There is no proposal from the shop to accept", 400);
    if (order.proposal_for.getTime() < now.getTime()) throw new AppError("The proposed time has passed. Ask the shop for a new time.", 400);
    Object.assign(data, { schedule_status: "CONFIRMED", appointment_for: order.proposal_for, proposal_for: null, proposal_by: null });
    Object.assign(ev, { kind: "ACCEPTED", for_at: order.proposal_for, reason });
  } else if (action === "decline") {
    if (order.proposal_by !== "VENDOR") throw new AppError("There is no proposal from the shop to decline", 400);
    // Declining a CHANGE keeps nothing agreed: the shop said the old time no longer works.
    Object.assign(data, { schedule_status: "REVIEWING", proposal_for: null, proposal_by: null, appointment_for: null });
    Object.assign(ev, { kind: "DECLINED", for_at: order.proposal_for, reason });
  } else if (action === "request") {
    const at = parseWhen(body.for_at, "The requested date and time");
    if (order.schedule_status === "PROPOSED" && order.proposal_by !== "VENDOR") throw new AppError("You've already sent a request. Wait for the shop's answer.", 400);
    Object.assign(data, { schedule_status: "REQUESTED", proposal_for: at, proposal_by: "CUSTOMER", ...(order.schedule_status === "PROPOSED" ? { appointment_for: null } : {}) });
    Object.assign(ev, { kind: "REQUESTED", for_at: at, reason });
  }
  return { data, ev };
}

const NOTICE = {
  CONFIRMED: (o, shop) => ({ to: "customer", subject: `${shop} confirmed your ${o.fulfilment === "DELIVERY_ARRANGED" ? "delivery" : "collection"} time`, line: `Agreed: ${fmt(o.appointment_for)}.` }),
  PROPOSED: (o, shop) => ({ to: "customer", subject: `${shop} proposed a different time for order ${o.code}`, line: `Proposed: ${fmt(o.proposal_for)}. Please accept or decline it.` }),
  CHANGED: (o, shop) => ({ to: "customer", subject: `${shop} needs to change the time for order ${o.code}`, line: `New proposal: ${fmt(o.proposal_for)}. Please accept or decline it.` }),
  CANCELLED: (o, shop) => ({ to: "customer", subject: `${shop} cancelled the arrangement for order ${o.code}`, line: "The order itself is not cancelled; a new time will be arranged." }),
  ESTIMATED: null,
  ACCEPTED: (o) => ({ to: "vendor", subject: `The customer accepted the time for order ${o.code}`, line: `Agreed: ${fmt(o.appointment_for)}.` }),
  DECLINED: (o) => ({ to: "vendor", subject: `The customer declined the proposed time for order ${o.code}`, line: "Propose another time, or wait for the customer's request." }),
  REQUESTED: (o) => ({ to: "vendor", subject: `Order ${o.code}: the customer requested a time`, line: `Requested: ${fmt(o.proposal_for)}.` }),
};

function fmt(d) {
  if (!d) return "—";
  const x = new Date(d);
  const pad = (n) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())} ${pad(x.getHours())}:${pad(x.getMinutes())}`;
}

const day = (d) => fmt(d).slice(0, 10);
/** "In production 2026-12-15 to 2026-12-19; expected ready 2026-12-20." when the step carried a plan. */
function productionLine(ev) {
  if (!ev.production_from && !ev.production_to && !ev.ready_by) return [];
  const span = ev.production_from && ev.production_to ? `In production ${day(ev.production_from)} to ${day(ev.production_to)}` : ev.production_from ? `Production starts ${day(ev.production_from)}` : ev.production_to ? `Production ends ${day(ev.production_to)}` : "";
  const ready = ev.ready_by ? `expected ready ${day(ev.ready_by)}` : "";
  return [`${[span, ready].filter(Boolean).join("; ")} (an estimate).`.replace(/^e/, "E")];
}

/** "SENT" | "CAPTURED" (offline / dev console: nothing left the machine) | "FAILED" | "NONE" (no address). */
async function sendNotice(kind, order, ev) {
  const make = NOTICE[kind];
  if (!make) return null;
  const vendor = await prisma.vendor.findUnique({ where: { id: order.vendor_id }, select: { shop_name: true, user: { select: { id: true, email: true, name: true } } } });
  const n = make(order, vendor.shop_name);
  const person = n.to === "customer" ? await prisma.user.findUnique({ where: { id: order.customer_id }, select: { id: true, email: true, name: true } }) : vendor.user;
  if (!person?.email) return "NONE";
  const res = await email.sendNotice(person, {
    kind: `order-schedule-${kind.toLowerCase()}`,
    subject: n.subject,
    heading: n.subject,
    lines: [n.line, ...productionLine(ev), ...(ev.reason ? [`Note: ${ev.reason}`] : [])],
    link: email.appUrl(n.to === "customer" ? `/orders/${order.id}` : "/vendor/orders"),
    linkLabel: "Open the order",
  });
  return res?.via === "brevo" ? "SENT" : res?.via === "console" ? "CAPTURED" : "FAILED";
}

/**
 * Applies one scheduling action. `who`: { user, role: "VENDOR" | "CUSTOMER", vendorUserId }.
 * `order` must already be authorized for `who` by the caller (vendor's own shop / customer's own order).
 */
export async function act(order, action, body, who, req) {
  const spec = ACTIONS[action];
  if (!spec || spec.by !== who.role) throw new AppError("Unknown scheduling action", 400);
  if (!ARRANGED.includes(order.fulfilment)) throw new AppError("This order uses a pickup slot; there is nothing to arrange", 400);
  if (!ACTIVE.includes(order.status)) throw new AppError("This order is finished; its arrangement can no longer change", 400);
  const version = Number(body.version);
  if (!Number.isInteger(version)) throw new AppError("version is required", 400);
  if (version !== order.schedule_version) throw new AppError("This arrangement just changed. Refresh to see the latest.", 409, "SCHEDULE_CHANGED");
  if (spec.from && !spec.from.includes(order.schedule_status)) throw new AppError(`This can't be done while the arrangement is ${order.schedule_status.toLowerCase()}`, 400);

  const { data, ev } = plan(order, action, body);
  const statusAfter = data.schedule_status || order.schedule_status;
  const event = await prisma.$transaction(async (tx) => {
    // Conditional write: a concurrent change (other tab, other party) bumps the version first.
    const changed = await tx.order.updateMany({
      where: { id: order.id, schedule_version: order.schedule_version, status: { in: ACTIVE } },
      data: { ...data, schedule_version: { increment: 1 } },
    });
    if (changed.count !== 1) throw new AppError("This arrangement just changed. Refresh to see the latest.", 409, "SCHEDULE_CHANGED");
    const e = await tx.orderScheduleEvent.create({
      data: {
        order_id: order.id, kind: ev.kind, status_after: statusAfter, for_at: ev.for_at ?? null,
        production_from: ev.production_from ?? null, production_to: ev.production_to ?? null, ready_by: ev.ready_by ?? null,
        reason: ev.reason, actor_id: who.user.id, actor_role: who.user.role, actor_label: actorLabel(who.user),
        environment: audit.auditEnvironment(),
      },
    });
    await audit.record({
      actor: { id: who.user.id, role: who.user.role, label: actorLabel(who.user) },
      action: `order.schedule.${ev.kind.toLowerCase()}`,
      target: { type: "Order", id: order.id },
      reason: ev.reason,
      details: { code: order.code, status_after: statusAfter, for_at: ev.for_at?.toISOString?.() ?? null, version: order.schedule_version + 1 },
      req,
    }, tx);
    return e;
  });

  const fresh = await prisma.order.findUnique({ where: { id: order.id } });
  // Notifications never undo the change; their outcome is recorded on the history row.
  let notice = null;
  try { notice = await sendNotice(ev.kind, fresh, ev); } catch { notice = "FAILED"; }
  if (notice) await prisma.orderScheduleEvent.update({ where: { id: event.id }, data: { notice_status: notice } }).catch(() => {});
  notify([fresh.customer_id, who.vendorUserId, who.user.id], "order.updated", orderEvent(fresh));
  return fresh;
}

/** Vendor tells the customer by email that an arranged order is ready (called from the status route). */
export async function noticeReady(order) {
  if (!ARRANGED.includes(order.fulfilment)) return;
  const [vendor, customer] = await Promise.all([
    prisma.vendor.findUnique({ where: { id: order.vendor_id }, select: { shop_name: true } }),
    prisma.user.findUnique({ where: { id: order.customer_id }, select: { id: true, email: true, name: true } }),
  ]);
  if (!customer?.email) return;
  const what = order.fulfilment === "DELIVERY_ARRANGED" ? "delivery" : "collection";
  await email.sendNotice(customer, {
    kind: "order-ready",
    subject: `Order ${order.code} is ready for ${what}`,
    heading: `Your order from ${vendor.shop_name} is ready`,
    lines: [order.appointment_for ? `Agreed ${what} time: ${fmt(order.appointment_for)}.` : `The ${what} time is still being arranged.`],
    link: email.appUrl(`/orders/${order.id}`),
    linkLabel: "Open the order",
  }).catch(() => {});
}

/** Vendor is told by email about a new arranged order (the board also gets the live event). */
export async function noticeNewRequest(order, vendorUser) {
  if (!ARRANGED.includes(order.fulfilment) || !vendorUser?.email) return;
  await email.sendNotice(vendorUser, {
    kind: "order-schedule-requested",
    subject: `New order ${order.code}: ${order.fulfilment === "DELIVERY_ARRANGED" ? "delivery" : "collection"} requested for ${fmt(order.requested_for)}`,
    heading: `New order ${order.code}`,
    lines: ["The customer requested a time. Confirm it, or propose another one.", ...(order.schedule_note ? [`Customer note: ${order.schedule_note}`] : [])],
    link: email.appUrl("/vendor/orders"),
    linkLabel: "Open orders",
  }).catch(() => {});
}

export const SCHEDULE_EVENTS_INCLUDE = { orderBy: { id: "asc" }, select: { id: true, kind: true, status_after: true, for_at: true, production_from: true, production_to: true, ready_by: true, reason: true, actor_role: true, environment: true, notice_status: true, created_at: true } };
