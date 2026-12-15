// Flexible scheduling (migration w): shops without fixed hours, pickup/delivery by arrangement,
// production period vs ready date vs agreed appointment, the vendor/customer negotiation, its
// history, audit, notifications, authorization, concurrency and backward compatibility.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { Api, prisma, check, prepareDatabase, makeUser, ordinaryToken, cleanup, createdIds, trackCleanup } from "./harness.js";
import { checkRecord, MIRROR_FIELDS, SELECT, TO_MIRROR, checkMirrorPayload } from "../../src/sync/entities.js";

// In-process API: the same middleware and routers as src/index.js. (src/index.js refuses any
// loopback database outside Offline mode, so this suite runs the routes directly against the
// isolated local test database instead of spawning the server.) Console output is captured so
// locally captured emails can be checked.
class SchedulingApi extends Api {
  async start() {
    const express = (await import("express")).default;
    const { sanitizeBody } = await import("../../src/middleware/sanitize.js");
    const { errorHandler } = await import("../../src/middleware/errorHandler.js");
    const routes = {
      catalog: (await import("../../src/routes/catalog.js")).default,
      vendor: (await import("../../src/routes/vendor.js")).default,
      customer: (await import("../../src/routes/customer.js")).default,
    };
    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json({ limit: "1mb" }));
    app.use(sanitizeBody);
    app.use("/api/v1/vendor", routes.vendor);
    app.use("/api/v1", routes.catalog);
    app.use("/api/v1", (req, res, next) => (/^\/(orders|favorites|promos)(\/|$)/.test(req.path) ? routes.customer(req, res, next) : next()));
    app.use(errorHandler);
    const log = console.log, err = console.error;
    console.log = (...a) => { this.output += a.join(" ") + "\n"; };
    console.error = (...a) => { this.output += a.join(" ") + "\n"; };
    this.restore = () => { console.log = log; console.error = err; };
    await new Promise((r) => { this.server = app.listen(this.port, "127.0.0.1", r); });
    this.base = `http://127.0.0.1:${this.port}/api/v1`;
    return this;
  }
  async stop() {
    this.restore?.();
    if (this.server) await new Promise((r) => this.server.close(r));
    this.server = null;
  }
}

const api = new SchedulingApi();
trackCleanup(async (db) => {
  const ids = createdIds();
  if (ids.length) await db.order.deleteMany({ where: { OR: [{ customer_id: { in: ids } }, { vendor: { user_id: { in: ids } } }] } });
});
after(() => cleanup(api));

const DAY = 864e5;
const at = (days, h, m) => { const d = new Date(Date.now() + days * DAY); d.setHours(h, m, 0, 0); return d; };
const pickup = (min = 30) => new Date(Date.now() + min * 60_000).toISOString();
const pad = (n) => String(n).padStart(2, "0");

test("flexible scheduling: hours, methods, negotiation, history, safety", async (t) => {
  await prepareDatabase();
  await api.start();
  const call = (m, p, token, body) => api.call(m, p, { token, body });

  // A shop whose fixed hours exclude "now + 30 min" (a 1-hour window 12 hours away).
  const h = (new Date(Date.now() + 12 * 3600e3)).getHours();
  const window = { opens_at: `${pad(h)}:00`, closes_at: h === 23 ? "23:59" : `${pad(h + 1)}:00` };
  const vu = await makeUser("sc-vendor", { role: "VENDOR" });
  const shop = await prisma.vendor.create({ data: { user_id: vu.id, shop_name: "Steel Doors Ltd", location: "Kigali", phone: "0788000010", is_open: true, prep_minutes: 5, approval_status: "APPROVED", approval_basis: "REVIEWED", ...window } });
  const ou = await makeUser("sc-other", { role: "VENDOR" });
  const other = await prisma.vendor.create({ data: { user_id: ou.id, shop_name: "Other Shop", location: "Kigali", phone: "0788000011", is_open: true, opens_at: "00:00", closes_at: "23:59", prep_minutes: 5, approval_status: "APPROVED", approval_basis: "REVIEWED" } });
  const door = await prisma.menuItem.create({ data: { vendor_id: shop.id, name: "Custom steel door", price: 250000, kind: "PRODUCT" } });
  const snack = await prisma.menuItem.create({ data: { vendor_id: other.id, name: "Samosa", price: 500 } });
  const cu = await makeUser("sc-customer");
  const stranger = await makeUser("sc-stranger");
  const VT = ordinaryToken(vu), OT = ordinaryToken(ou), CT = ordinaryToken(cu), ST = ordinaryToken(stranger);

  // ── 1, 3, 16: existing behaviour is unchanged ──
  await check(t, shop.fixed_hours === true && shop.pickup_slots === true && !shop.pickup_arranged && !shop.delivery_arranged, "a shop created the old way keeps fixed hours and pickup slots only", shop);
  let r = await call("POST", "/orders", CT, { vendor_id: other.id, pickup_time: pickup(), items: [{ menu_item_id: snack.id, quantity: 1 }] });
  await check(t, r.status === 201 && r.data.fulfilment === "PICKUP_SLOT" && r.data.pickup_time && r.data.schedule_status === null, "an old-style checkout (no `fulfilment`) still places a pickup-slot order", r.data);
  const slotOrder = r.data;
  r = await call("POST", "/orders", CT, { vendor_id: shop.id, pickup_time: pickup(), items: [{ menu_item_id: door.id, quantity: 1 }] });
  await check(t, r.status === 400 && /between/.test(r.data?.message || r.data?.error || ""), "fixed hours still refuse a pickup outside them", r.data);
  r = await call("GET", `/vendors/${other.id}/slots`);
  await check(t, r.status === 200 && r.data.slots.length > 0, "pickup slots still work", r.data?.slots?.length);

  // ── 2, 4, 5, 6: no fixed hours; pickup and delivery by arrangement ──
  r = await call("PUT", "/vendor/profile", VT, { pickup_slots: false, pickup_arranged: false, delivery_arranged: false });
  await check(t, r.status === 400, "a shop must keep at least one way to receive orders", r.data);
  r = await call("PUT", "/vendor/profile", VT, { fixed_hours: false, pickup_arranged: true, delivery_arranged: true });
  await check(t, r.status === 200 && r.data.vendor.fixed_hours === false && r.data.vendor.pickup_slots && r.data.vendor.pickup_arranged && r.data.vendor.delivery_arranged, "vendor turns off fixed hours and enables pickup AND delivery by arrangement", r.data?.vendor);
  await check(t, r.data.vendor.opens_at === window.opens_at, "…the stored hours are kept (not deleted), only not applied", r.data?.vendor);
  r = await call("GET", `/vendors/${shop.id}`);
  await check(t, r.status === 200 && r.data.vendor.fixed_hours === false && r.data.vendor.delivery_arranged === true, "the public shop data carries the scheduling choices", r.data?.vendor);
  r = await call("POST", "/orders", CT, { vendor_id: shop.id, pickup_time: pickup(), items: [{ menu_item_id: door.id, quantity: 1 }] });
  await check(t, r.status === 201, "without fixed hours, a slot order is no longer refused for being outside hours", r.data);
  r = await call("GET", `/vendors/${shop.id}/slots`);
  await check(t, r.status === 200 && r.data.slots.length > 0, "…and slots are offered at any time of day", r.data?.slots?.length);
  r = await call("PUT", "/vendor/profile", VT, { pickup_slots: false });
  await check(t, r.status === 200 && r.data.vendor.pickup_slots === false, "the shop switches pickup slots off (arranged only)", r.data?.vendor);
  r = await call("POST", "/orders", CT, { vendor_id: shop.id, pickup_time: pickup(), items: [{ menu_item_id: door.id, quantity: 1 }] });
  await check(t, r.status === 400 && r.data?.code === "FULFILMENT_NOT_OFFERED", "…so a slot order is refused with a clear reason", r.data);
  r = await call("POST", "/orders", CT, { vendor_id: other.id, fulfilment: "DELIVERY_ARRANGED", requested_for: at(2, 10, 0), delivery_address: "KG 1 Ave", items: [{ menu_item_id: snack.id, quantity: 1 }] });
  await check(t, r.status === 400 && r.data?.code === "FULFILMENT_NOT_OFFERED", "a shop that doesn't deliver is never forced to", r.data);

  // ── 7 + validation: a customer requests a date and an HH:mm time ──
  const base = { vendor_id: shop.id, items: [{ menu_item_id: door.id, quantity: 1 }] };
  for (const [label, body] of [
    ["a past time", { fulfilment: "PICKUP_ARRANGED", requested_for: new Date(Date.now() - 3600e3).toISOString() }],
    ["an invalid date", { fulfilment: "PICKUP_ARRANGED", requested_for: "31/02/2027 25:99" }],
    ["a missing date", { fulfilment: "PICKUP_ARRANGED" }],
    ["a typo year", { fulfilment: "PICKUP_ARRANGED", requested_for: "2099-01-01T10:00:00Z" }],
    ["delivery without an address", { fulfilment: "DELIVERY_ARRANGED", requested_for: at(3, 9, 0) }],
  ]) {
    r = await call("POST", "/orders", CT, { ...base, ...body });
    await check(t, r.status === 400, `checkout refuses ${label}`, r.data);
  }
  const wanted = at(7, 15, 30);
  r = await call("POST", "/orders", CT, { ...base, fulfilment: "PICKUP_ARRANGED", requested_for: wanted.toISOString(), schedule_note: "Please call before" });
  await check(t, r.status === 201 && r.data.schedule_status === "REQUESTED" && r.data.pickup_time === null && new Date(r.data.requested_for).getTime() === wanted.getTime(), "an arranged pickup order: requested, no slot, the exact HH:mm kept", r.data);
  await check(t, r.data.appointment_for === null, "…and NOT shown as agreed (no appointment yet)", r.data?.appointment_for);
  await check(t, r.data.schedule_events?.length === 1 && r.data.schedule_events[0].kind === "REQUESTED", "…its history starts with the customer's request", r.data?.schedule_events);
  const A = r.data;
  r = await call("POST", "/orders", CT, { ...base, fulfilment: "DELIVERY_ARRANGED", requested_for: at(5, 9, 0).toISOString(), delivery_address: "KG 12 Ave, house 4" });
  await check(t, r.status === 201 && r.data.fulfilment === "DELIVERY_ARRANGED" && r.data.delivery_address, "an arranged delivery order", r.data);
  const B = r.data;
  await check(t, /\[email: dev console, NOT sent\][^\n]*\nSubject: New order/.test(api.output), "the vendor is notified of the new request (captured locally, not sent)");

  // ── 19: authorization ──
  r = await call("POST", `/vendor/orders/${A.id}/schedule/confirm`, OT, { version: 0 });
  await check(t, r.status === 404, "another shop can't touch this order's arrangement", r.status);
  r = await call("POST", `/orders/${A.id}/schedule/request`, ST, { version: 0, for_at: at(8, 10, 0) });
  await check(t, r.status === 404, "another customer can't either", r.status);
  r = await call("POST", `/orders/${A.id}/schedule/confirm`, CT, { version: 0 });
  await check(t, r.status === 400, "a customer can't use the vendor's actions", r.status);
  r = await call("POST", `/vendor/orders/${slotOrder.id}/schedule/confirm`, OT, { version: 0 });
  await check(t, r.status === 400, "a pickup-slot order has nothing to arrange", r.data);

  // ── 8: multi-day production, separate from the appointment ──
  r = await call("POST", `/vendor/orders/${A.id}/schedule/estimate`, VT, { version: 0, production_from: at(1, 8, 0), production_to: at(6, 17, 0), ready_by: at(6, 17, 0) });
  await check(t, r.status === 200 && r.data.schedule_status === "REVIEWING" && r.data.production_from && r.data.ready_by && !r.data.appointment_for, "a 6-day production period and ready date are recorded; the appointment stays unconfirmed", r.data);
  r = await call("POST", `/vendor/orders/${A.id}/schedule/estimate`, VT, { version: 1, production_from: at(6, 8, 0), production_to: at(1, 8, 0) });
  await check(t, r.status === 400, "a production period that ends before it starts is refused", r.data);
  r = await call("POST", `/vendor/orders/${A.id}/schedule/estimate`, VT, { version: 0, ready_by: at(6, 17, 0) });
  await check(t, r.status === 409 && r.data?.code === "SCHEDULE_CHANGED", "a write quoting an old version gets 409 (no silent overwrite)", r.data);

  // ── 9: the vendor confirms the original request ──
  r = await call("POST", `/vendor/orders/${A.id}/schedule/confirm`, VT, { version: 1 });
  await check(t, r.status === 200 && r.data.schedule_status === "CONFIRMED" && new Date(r.data.appointment_for).getTime() === wanted.getTime(), "the vendor confirms the customer's requested time", r.data);
  r = await call("GET", `/orders/${A.id}`, CT);
  await check(t, r.data.schedule_status === "CONFIRMED" && new Date(r.data.appointment_for).getTime() === wanted.getTime(), "…and the customer sees it as agreed", r.data);
  r = await call("POST", `/vendor/orders/${A.id}/schedule/confirm`, VT, { version: 1 });
  await check(t, r.status === 409, "a duplicate submission is refused, not applied twice", r.status);

  // ── 10, 11: a proposal and its acceptance; the original request is preserved ──
  r = await call("POST", `/vendor/orders/${B.id}/schedule/propose`, VT, { version: 0, for_at: at(9, 15, 30) });
  await check(t, r.status === 400, "a proposal must explain why", r.data);
  const alt = at(9, 15, 30);
  r = await call("POST", `/vendor/orders/${B.id}/schedule/propose`, VT, { version: 0, for_at: alt, reason: "The paint needs two more days to dry" });
  await check(t, r.status === 200 && r.data.schedule_status === "PROPOSED" && new Date(r.data.proposal_for).getTime() === alt.getTime(), "the vendor proposes a different time", r.data);
  await check(t, new Date(r.data.requested_for).getTime() === new Date(B.requested_for).getTime() && !r.data.appointment_for, "…the original request is kept and nothing is confirmed yet", r.data);
  await check(t, /\[email: dev console, NOT sent\][^\n]*\nSubject: Steel Doors Ltd proposed a different time/.test(api.output), "the customer is notified of the proposal");
  r = await call("PATCH", `/vendor/orders/${B.id}/status`, VT, { status: "ACCEPTED" });
  r = await call("PATCH", `/vendor/orders/${B.id}/status`, VT, { status: "PREPARING" });
  r = await call("PATCH", `/vendor/orders/${B.id}/status`, VT, { status: "READY" });
  r = await call("PATCH", `/vendor/orders/${B.id}/status`, VT, { status: "COMPLETED" });
  await check(t, r.status === 400, "15: an order can't be completed before the appointment is agreed", r.data);
  r = await call("POST", `/orders/${B.id}/schedule/accept`, CT, { version: 1 });
  await check(t, r.status === 200 && r.data.schedule_status === "CONFIRMED" && new Date(r.data.appointment_for).getTime() === alt.getTime(), "the customer accepts the proposal", r.data);

  // ── 12, 13: a change, a decline, then a new negotiated time ──
  r = await call("POST", `/vendor/orders/${B.id}/schedule/propose`, VT, { version: 2, for_at: at(10, 11, 0), reason: "Our truck is in repair" });
  await check(t, r.status === 200 && r.data.schedule_status === "PROPOSED" && r.data.schedule_events.at(-1).kind === "CHANGED", "changing an agreed time is recorded as a change and needs the customer again", r.data);
  r = await call("POST", `/orders/${B.id}/schedule/decline`, CT, { version: 3, reason: "I'm travelling that day" });
  await check(t, r.status === 200 && r.data.schedule_status === "REVIEWING" && !r.data.appointment_for && !r.data.proposal_for, "the customer declines; nothing is agreed", r.data);
  r = await call("POST", `/orders/${B.id}/schedule/request`, CT, { version: 4, for_at: at(11, 16, 45), reason: "Any time after 16:00" });
  await check(t, r.status === 200 && r.data.schedule_status === "REQUESTED", "the customer asks for another time", r.data);
  r = await call("POST", `/vendor/orders/${B.id}/schedule/confirm`, VT, { version: 5 });
  await check(t, r.status === 200 && r.data.schedule_status === "CONFIRMED" && new Date(r.data.appointment_for).getHours() === 16 && new Date(r.data.appointment_for).getMinutes() === 45, "the vendor confirms it: 16:45 agreed", r.data);
  r = await call("PATCH", `/vendor/orders/${B.id}/status`, VT, { status: "COMPLETED" });
  await check(t, r.status === 200 && r.data.status === "COMPLETED", "with an agreed appointment the order can be completed", r.data);
  r = await call("POST", `/vendor/orders/${B.id}/schedule/propose`, VT, { version: 6, for_at: at(12, 9, 0), reason: "late" });
  await check(t, r.status === 400, "a finished order's arrangement can't change", r.data);

  // ── 14: history, audit, immutability ──
  const events = await prisma.orderScheduleEvent.findMany({ where: { order_id: B.id }, orderBy: { id: "asc" } });
  await check(t, events.map((e) => e.kind).join(",") === "REQUESTED,PROPOSED,ACCEPTED,CHANGED,DECLINED,REQUESTED,CONFIRMED", "every step is in the history, in order", events.map((e) => e.kind));
  await check(t, events.every((e) => e.actor_role && e.environment && e.created_at) && events.find((e) => e.kind === "PROPOSED").reason, "…with actor, environment, time and reason", events);
  await check(t, events.find((e) => e.kind === "PROPOSED").notice_status === "CAPTURED", "17: the notification outcome is recorded (captured locally, not sent)", events.map((e) => e.notice_status));
  const audited = await prisma.auditLog.count({ where: { target_type: "Order", target_id: String(B.id), action: { startsWith: "order.schedule." } } });
  await check(t, audited === 6, "each action is in the audit log", audited);
  await assert.rejects(prisma.orderScheduleEvent.update({ where: { id: events[1].id }, data: { reason: "rewritten" } }), /ISOKOHUB_SCHEDULE_HISTORY_IMMUTABLE/);
  await check(t, true, "history rows can't be rewritten (database trigger)");

  // ── cancel an arrangement, then arrange again ──
  r = await call("POST", `/vendor/orders/${A.id}/schedule/cancel`, VT, { version: 2 });
  await check(t, r.status === 400, "cancelling an arrangement needs a reason", r.data);
  r = await call("POST", `/vendor/orders/${A.id}/schedule/cancel`, VT, { version: 2, reason: "Machine broke down" });
  await check(t, r.status === 200 && r.data.schedule_status === "CANCELLED" && !r.data.appointment_for && r.data.status === "SUBMITTED", "the vendor cancels the arrangement (the order itself stays)", r.data);
  r = await call("POST", `/orders/${A.id}/schedule/accept`, CT, { version: 3 });
  await check(t, r.status === 400, "nothing to accept after a cancellation", r.data);
  r = await call("POST", `/vendor/orders/${A.id}/schedule/propose`, VT, { version: 3, for_at: at(14, 10, 0), reason: "Repaired, new date" });
  await check(t, r.status === 200 && r.data.schedule_status === "PROPOSED", "…and proposes a new time later", r.data);

  // ── concurrency: two simultaneous answers, only one wins ──
  const [x, y] = await Promise.all([
    call("POST", `/orders/${A.id}/schedule/accept`, CT, { version: 4 }),
    call("POST", `/orders/${A.id}/schedule/decline`, CT, { version: 4 }),
  ]);
  await check(t, [x.status, y.status].sort().join(",") === "200,409", "two simultaneous answers: one applies, the other gets 409", [x.status, y.status]);

  // ── reports ──
  r = await call("GET", "/vendor/stats", VT);
  await check(t, r.status === 200 && r.data.scheduling && r.data.scheduling.completed_30d === 1 && r.data.scheduling.rescheduled_30d === 1, "vendor stats separate requested/confirmed/rescheduled/completed arrangements", r.data?.scheduling);
  r = await call("GET", "/vendor/orders?status=SUBMITTED,ACCEPTED,PREPARING,READY&board=1", VT);
  await check(t, r.status === 200 && r.data.some((o) => o.id === A.id && o.schedule_events.length) && r.data.some((o) => o.fulfilment === "PICKUP_SLOT"), "the vendor board lists slot and arranged orders together", r.data?.map((o) => o.fulfilment));

  // ── usual production time (days) and the one-step production calendar ──
  r = await call("PUT", "/vendor/profile", VT, { lead_days: 400 });
  await check(t, r.status === 400, "an impossible production time (400 days) is refused", r.data);
  r = await call("PUT", "/vendor/profile", VT, { lead_days: 5 });
  await check(t, r.status === 200 && r.data.vendor.lead_days === 5, "the shop sets its usual production time: 5 days", r.data?.vendor);
  r = await call("GET", `/vendors/${shop.id}`);
  await check(t, r.data?.vendor?.lead_days === 5, "…customers' shop data carries it", r.data?.vendor);
  r = await call("POST", "/orders", CT, { ...base, fulfilment: "DELIVERY_ARRANGED", requested_for: at(2, 10, 0).toISOString(), delivery_address: "KG 3 Ave" });
  await check(t, r.status === 400 && r.data?.code === "LEAD_TIME", "a delivery requested sooner than the shop's 5 days is refused with the reason", r.data);
  r = await call("POST", "/orders", CT, { ...base, fulfilment: "DELIVERY_ARRANGED", requested_for: at(6, 10, 0).toISOString(), delivery_address: "KG 3 Ave" });
  await check(t, r.status === 201, "…6 days ahead is accepted", r.data);
  const C = r.data;
  const day0 = (n) => { const d = new Date(Date.now() + n * DAY); d.setHours(0, 0, 0, 0); return d.toISOString(); };
  r = await call("POST", `/vendor/orders/${C.id}/schedule/propose`, VT, { version: 0, for_at: at(7, 10, 0).toISOString(), reason: "Painting takes an extra day", production_from: day0(1), production_to: day0(8), ready_by: day0(8) });
  await check(t, r.status === 400, "a proposal whose production ends after the proposed delivery is refused", r.data);
  r = await call("POST", `/vendor/orders/${C.id}/schedule/propose`, VT, { version: 0, for_at: at(7, 10, 0).toISOString(), reason: "x", production_from: day0(1), production_to: day0(5), ready_by: day0(3) });
  await check(t, r.status === 400, "a ready date before the last production day is refused", r.data);
  api.output = "";
  r = await call("POST", `/vendor/orders/${C.id}/schedule/propose`, VT, { version: 0, for_at: at(7, 10, 0).toISOString(), reason: "Painting takes an extra day", production_from: day0(1), production_to: day0(5), ready_by: day0(6) });
  await check(t, r.status === 200 && r.data.schedule_status === "PROPOSED" && r.data.production_from && r.data.production_to && r.data.ready_by, "ONE step: production days 1–5, ready day 6, delivery proposed for day 7 at 10:00", r.data);
  const pev = r.data.schedule_events.at(-1);
  await check(t, pev.kind === "PROPOSED" && pev.production_from && pev.production_to && pev.ready_by, "…the proposal's history row carries the production calendar", pev);
  await check(t, /In production \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}; expected ready/.test(api.output), "…and the customer's notice states the production dates (captured locally)");
  r = await call("POST", "/orders", CT, { ...base, fulfilment: "PICKUP_ARRANGED", requested_for: at(9, 14, 0).toISOString() });
  const D = r.data;
  r = await call("POST", `/vendor/orders/${D.id}/schedule/confirm`, VT, { version: 0, production_from: day0(1), production_to: day0(10) });
  await check(t, r.status === 400, "confirming with production that ends after the requested day is refused", r.data);
  r = await call("POST", `/vendor/orders/${D.id}/schedule/confirm`, VT, { version: 0, production_from: day0(1), production_to: day0(8), ready_by: day0(9) });
  await check(t, r.status === 200 && r.data.schedule_status === "CONFIRMED" && r.data.schedule_events.at(-1).production_to, "confirming the requested time with an 8-day production plan, in one step", r.data);
  r = await call("POST", `/vendor/orders/${D.id}/schedule/confirm`, VT, { version: 1 });
  await check(t, r.status === 409 || r.status === 400, "…it can't be confirmed twice", r.status);

  // ── 18: synchronization shape (Production -> Offline mirror) ──
  const row = await prisma.order.findUnique({ where: { id: B.id }, select: SELECT.Order });
  const rec = TO_MIRROR.Order(row);
  assert.doesNotThrow(() => checkRecord("Order", rec, MIRROR_FIELDS));
  await check(t, rec.schedule_events.length === 7 && rec.schedule_events.every((e) => e.actor_label !== undefined && e.environment), "the mirror record carries the full history with actor and environment", rec.schedule_events);
  await check(t, !("delivery_address" in rec), "the delivery address is personal data and is never synchronized", Object.keys(rec));
  assert.throws(() => checkRecord("Order", { ...rec, delivery_address: "x" }, MIRROR_FIELDS), /never synchronized/);
  assert.doesNotThrow(() => checkMirrorPayload({ entities: { Order: [rec] } }));
  const vrow = await prisma.vendor.findUnique({ where: { id: shop.id }, select: SELECT.Vendor });
  const vrec = TO_MIRROR.Vendor(vrow);
  assert.doesNotThrow(() => checkRecord("Vendor", vrec, MIRROR_FIELDS));
  await check(t, vrec.fixed_hours === false && vrec.delivery_arranged === true && vrec.lead_days === 5, "the shop's scheduling choices (and production days) are mirrored", vrec);
});
