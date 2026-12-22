// Order documents, Stage 1: the data foundation (docs/implementation/order-documents-stage1-plan.md).
//
// - OrderSnapshot: what the customer saw when ordering (shop details, product names), frozen.
// - OrderPaymentEvent: every Paid / Refunded change, with its time and its evidence.
// - getOrderDocument(): the ONE place documents read an order, with the access rules applied.
//
// Both tables come from migration y_order_documents_foundation. Code and schema ship separately
// (the developer's server runs against Production), so everything here checks the tables exist
// and switches itself off cleanly when they don't: checkout, payments and cancellations then work
// exactly as before, and the document data falls back to live details (snapshot: null).
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { businessCode } from "../utils/marketplace.js";

// ── Are the tables there? ─────────────────────────────────
// "Missing" is re-checked every 10 s, so once the migration is applied, orders are recorded within
// seconds (a 60 s cache let orders placed right after the migration go unrecorded: found in the
// Stage 1 demo). "Present" is kept 60 s; after a rollback (down.sql), restart the server.
const READY_TTL_MS = 60_000;
const MISSING_TTL_MS = 10_000;
let ready = { value: false, at: 0 };
export async function documentsReady() {
  if (Date.now() - ready.at < (ready.value ? READY_TTL_MS : MISSING_TTL_MS)) return ready.value;
  try {
    const [r] = await prisma.$queryRawUnsafe(`SELECT to_regclass('public."OrderSnapshot"') IS NOT NULL AND to_regclass('public."OrderPaymentEvent"') IS NOT NULL AS ok`);
    ready = { value: !!r?.ok, at: Date.now() };
  } catch {
    ready = { value: false, at: Date.now() };
  }
  return ready.value;
}
/** For tests and scripts: forget the cached answer. */
export const resetDocumentsReady = () => (ready = { value: false, at: 0 });

// ── Snapshot ───────────────────────────────────────────────
/** The snapshot row for an order: shop details and one entry per line, as they are right now. */
export function snapshotData(vendor, menuItems, source) {
  return {
    source,
    shop_name: vendor.shop_name,
    business_code: businessCode(vendor.id),
    shop_location: vendor.location,
    shop_phone: vendor.phone,
    lines: menuItems.map((m) => ({ menu_item_id: m.id, name: m.name, category: m.category ?? null, kind: m.kind ?? null })),
  };
}

/** Inside the checkout transaction: freeze the shop and product details. No-op without the tables. */
export async function captureSnapshot(tx, orderId, vendor, menuItems, isReady) {
  if (!isReady) return null;
  return tx.orderSnapshot.create({ data: { order_id: orderId, ...snapshotData(vendor, menuItems, "CHECKOUT") } });
}

// ── Payment events ─────────────────────────────────────────
/**
 * Inside the same transaction as the payment-status change: append the event. No-op without the
 * tables. `before` and `after` are payment statuses; nothing is written when they're equal.
 */
export async function recordPaymentChange(tx, order, before, after, actorRole, isReady) {
  if (!isReady || before === after) return null;
  const kind = after === "PAID" ? "PAID" : after === "REFUNDED" ? "REFUNDED" : null;
  if (!kind) return null;
  // Cash is recorded by the shop at completion. Mobile money is simulated: no provider is connected.
  // A refund keeps the evidence of the payment it reverses.
  const evidence = order.payment_method === "CASH" ? "RECORDED_BY_SHOP" : "SIMULATED";
  return tx.orderPaymentEvent.create({
    data: { order_id: order.id, kind, method: order.payment_method, amount: order.total_amount, evidence, actor_role: actorRole },
  });
}

/**
 * The words every document uses for the payment, from one place (screen, print, CSV).
 * Never presents simulated mobile money as money collected, and never invents a payment time.
 */
export function paymentStatement(order, events = [], { tablesReady = true } = {}) {
  const last = (kind) => [...events].reverse().find((e) => e.kind === kind) || null;
  const paid = last("PAID");
  const refunded = last("REFUNDED");
  const method = { MOMO: "MTN MoMo", AIRTEL: "Airtel Money", CASH: "Cash" }[order.payment_method] || order.payment_method;
  const simulatedMethod = order.payment_method !== "CASH";
  const base = { method, status: order.payment_status, simulated: simulatedMethod, moneyCollected: false, paidAt: null, refundedAt: null, timeKnown: false };
  if (order.payment_status === "PENDING") {
    return { ...base, label: "Not paid yet", detail: order.payment_method === "CASH" ? (order.fulfilment === "DELIVERY_ARRANGED" ? "Pay in cash on delivery." : "Pay in cash when you collect.") : "Waiting for the mobile-money confirmation." };
  }
  if (order.payment_status === "PAID") {
    if (!paid) {
      return { ...base, label: "Paid", detail: tablesReady ? "Payment time not recorded: this order was paid before payment times were kept." : "Payment time not available in this environment." };
    }
    if (paid.evidence === "SIMULATED") {
      return { ...base, label: "Paid (simulated)", detail: `${method} confirmation simulated in the app: no money was moved.`, paidAt: paid.occurred_at, timeKnown: true };
    }
    if (paid.evidence === "RECORDED_BY_SHOP") {
      return { ...base, label: "Paid in cash", detail: "Cash recorded as received by the shop.", moneyCollected: true, paidAt: paid.occurred_at, timeKnown: true };
    }
    return { ...base, label: "Paid", detail: "Payment confirmed by the payment provider.", moneyCollected: true, paidAt: paid.occurred_at, timeKnown: true };
  }
  // REFUNDED
  const refundSimulated = refunded ? refunded.evidence === "SIMULATED" : simulatedMethod;
  return {
    ...base,
    label: refundSimulated ? "Refunded (simulated)" : "Refund recorded",
    detail: refundSimulated ? "Refund recorded in the app: no money was moved." : "Refund recorded by the shop.",
    paidAt: paid?.occurred_at ?? null,
    refundedAt: refunded?.occurred_at ?? null,
    timeKnown: !!refunded,
  };
}

// ── Which documents an order has (Stage 2) ────────────────
// Names approved 2026-12-22. None of them is an EBM tax invoice; every one says so.
export const DOCUMENT_TITLES = {
  "order-summary": "Order Summary",
  "payment-receipt": "Payment Receipt",
  "cancellation-notice": "Cancellation Notice",
  "refund-confirmation": "Refund Confirmation",
  "order-slip": "Vendor Order Slip",
};
/** The documents this reader may open for this order, in display order. */
export function availableDocuments(order, viewerKind) {
  const list = [viewerKind === "VENDOR" ? "order-slip" : "order-summary"];
  // A receipt exists once the order was paid; it stays available after a refund (marked refunded).
  if (order.payment_status === "PAID" || order.payment_status === "REFUNDED") list.push("payment-receipt");
  if (order.status === "CANCELLED") list.push("cancellation-notice");
  if (order.payment_status === "REFUNDED") list.push("refund-confirmation");
  return list.map((type) => ({ type, title: DOCUMENT_TITLES[type] }));
}

/** 0788123456 -> 078•••3456 (a printed receipt shouldn't carry the whole number). */
export const maskPhone = (p) => (p && p.length >= 7 ? `${p.slice(0, 3)}•••${p.slice(-4)}` : p || null);

// ── The document reader ────────────────────────────────────
const READER_INCLUDE = {
  customer: { select: { id: true, name: true, phone: true } },
  vendor: { select: { id: true, shop_name: true, location: true, phone: true } },
  items: { include: { menu_item: { select: { id: true, name: true, category: true, kind: true } } }, orderBy: { id: "asc" } },
};

const NOT_FOUND = () => new AppError("Order not found", 404);
const FINISHED = ["COMPLETED", "CANCELLED"];

/**
 * Everything a document needs about one order, for one reader.
 *   viewer: { kind: "CUSTOMER", userId } — only their own orders
 *           { kind: "VENDOR", vendorId, demoHidden? } — only orders of that shop
 * Anything else, or someone else's order: 404 (the order's existence isn't revealed).
 * Money comes from the order row only (nothing is recalculated), so every document agrees.
 */
export async function getOrderDocument(orderId, viewer) {
  const id = Number(orderId);
  if (!Number.isInteger(id) || id < 1) throw NOT_FOUND();
  const tablesReady = await documentsReady();
  const order = await prisma.order.findUnique({
    where: { id },
    include: { ...READER_INCLUDE, ...(tablesReady ? { snapshot: true, payment_events: { orderBy: { occurred_at: "asc" } } } : {}) },
  });
  if (!order) throw NOT_FOUND();
  if (viewer?.kind === "CUSTOMER") {
    if (order.customer_id !== viewer.userId) throw NOT_FOUND();
  } else if (viewer?.kind === "VENDOR") {
    if (order.vendor_id !== viewer.vendorId) throw NOT_FOUND();
  } else throw NOT_FOUND();

  const snap = tablesReady ? order.snapshot : null;
  const events = tablesReady ? order.payment_events : [];
  const named = new Map((snap?.lines || []).map((l) => [l.menu_item_id, l]));
  const shop = snap
    ? { name: snap.shop_name, businessCode: snap.business_code, location: snap.shop_location, phone: snap.shop_phone }
    : { name: order.vendor.shop_name, businessCode: businessCode(order.vendor.id), location: order.vendor.location, phone: order.vendor.phone };
  const lines = order.items.map((i) => {
    const saved = named.get(i.menu_item_id);
    return {
      name: saved ? saved.name : i.menu_item.name,
      category: saved ? saved.category : i.menu_item.category,
      quantity: i.quantity,
      unitPrice: i.unit_price,
      lineTotal: i.subtotal,
      // For the demo and for Stage 2 notes: the live name, only when it now differs.
      currentName: saved && saved.name !== i.menu_item.name ? i.menu_item.name : null,
    };
  });

  const doc = {
    orderId: order.id,
    reference: order.code,
    placedAt: order.created_at,
    status: order.status,
    fulfilment: order.fulfilment,
    generatedAt: new Date(),
    shop,
    shopNow: snap && (snap.shop_name !== order.vendor.shop_name || snap.shop_location !== order.vendor.location || snap.shop_phone !== order.vendor.phone)
      ? { name: order.vendor.shop_name, location: order.vendor.location, phone: order.vendor.phone }
      : null,
    lines,
    money: { subtotal: order.subtotal, discount: order.discount, promoCode: order.promo_code, total: order.total_amount, currency: "RWF" },
    payment: paymentStatement(order, events, { tablesReady }),
    paymentHistory: events.map((e) => ({ kind: e.kind, method: e.method, amount: e.amount, evidence: e.evidence, by: e.actor_role, at: e.occurred_at })),
    record: {
      // Where the shop and product details come from: frozen at checkout, recorded later, or live
      // (environment without the documents tables: Stage 1 not migrated there).
      source: snap ? snap.source : "LIVE",
      capturedAt: snap ? snap.captured_at : null,
      tablesReady,
    },
    cancelReason: order.status === "CANCELLED" ? order.cancel_reason : null,
    cancelledBy: order.status === "CANCELLED" ? order.cancelled_by : null,
    completedAt: order.completed_at,
    // When and how the order is handed over. Times only; no address here (added per reader below).
    handover: {
      pickupTime: order.pickup_time,
      requestedFor: order.requested_for,
      appointmentFor: order.appointment_for,
      readyBy: order.ready_by,
    },
    documents: availableDocuments(order, viewer.kind),
  };

  if (viewer.kind === "CUSTOMER") {
    doc.customer = { name: order.customer?.name ?? null }; // their own name, for "Issued to"
    doc.note = order.note;
    doc.deliveryAddress = order.delivery_address;
    doc.paymentPhone = maskPhone(order.payment_phone);
    return doc;
  }
  // Vendor view: the customer's name; the phone only while the order is active; never the email.
  doc.customer = viewer.demoHidden
    ? { name: "Customer (hidden)", phone: null }
    : { name: order.customer?.name ?? null, phone: FINISHED.includes(order.status) ? null : order.customer?.phone ?? null };
  doc.note = viewer.demoHidden ? null : order.note;
  // The address follows the phone rule: only while the order is active, and never for a hidden customer.
  doc.deliveryAddress = viewer.demoHidden || FINISHED.includes(order.status) ? null : order.delivery_address;
  return doc;
}
