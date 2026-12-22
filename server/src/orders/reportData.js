// Order documents, Stage 2: the Vendor Sales Report and the Customer Purchase Statement
// (docs/implementation/order-documents-stage2-plan.md §4). Every figure is defined here once; the
// screen, the printed/PDF copy and the CSV files are all built from the object these return.
//
// Rules: simulated mobile money is never counted as money collected; a payment time that was never
// recorded stays unknown; no customer phone number or email address appears anywhere in a report.
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { businessCode } from "../utils/marketplace.js";
import { documentsReady, paymentStatement } from "./documentData.js";

// ── Periods: Kigali calendar days ─────────────────────────
// Rwanda is UTC+2 all year (no daylight saving), so a Kigali day is [D 00:00+02:00, D+1 00:00+02:00).
// Done explicitly, never with the server's or the database's time zone (see the Stage 1 UTC finding).
const KIGALI_MS = 2 * 3600e3;
export const MAX_DAYS = 366;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const kigaliDay = (d) => new Date(new Date(d).getTime() + KIGALI_MS).toISOString().slice(0, 10);
const startOf = (day) => new Date(`${day}T00:00:00+02:00`);

/** Validates ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive) and returns the UTC instants. */
export function parsePeriod(from, to) {
  if (!DAY.test(String(from || "")) || !DAY.test(String(to || ""))) throw new AppError("Choose a start and an end date (YYYY-MM-DD).", 400);
  const start = startOf(from);
  const last = startOf(to);
  if (Number.isNaN(start.getTime()) || Number.isNaN(last.getTime()) || kigaliDay(start) !== from || kigaliDay(last) !== to) throw new AppError("That date doesn't exist.", 400);
  if (last < start) throw new AppError("The end date is before the start date.", 400);
  const days = Math.round((last - start) / 864e5) + 1;
  if (days > MAX_DAYS) throw new AppError(`Choose a period of at most ${MAX_DAYS} days.`, 400);
  return { from, to, days, start, end: new Date(last.getTime() + 864e5) };
}

// ── What backs a payment ───────────────────────────────────
// One category per order, used for every split in every report.
export const PAYMENT_CATEGORIES = {
  CASH_RECORDED: "Cash recorded as received by the shop",
  PROVIDER_CONFIRMED: "Confirmed by the payment provider",
  SIMULATED: "Mobile money, simulated (no money moved)",
  BEFORE_RECORDS: "Paid before payment records were kept (time unknown)",
  NOT_AVAILABLE: "Paid (payment records not available in this environment)",
  NOT_PAID: "Not paid",
  REFUNDED: "Refunded",
};
export function paymentCategory(order, events, tablesReady) {
  if (order.payment_status === "PENDING") return "NOT_PAID";
  if (order.payment_status === "REFUNDED") return "REFUNDED";
  const paid = [...events].reverse().find((e) => e.kind === "PAID");
  if (!paid) return tablesReady ? "BEFORE_RECORDS" : "NOT_AVAILABLE";
  return paid.evidence === "RECORDED_BY_SHOP" ? "CASH_RECORDED" : paid.evidence === "PROVIDER_CONFIRMED" ? "PROVIDER_CONFIRMED" : "SIMULATED";
}
/** Did this refund move money? Only if the refund event says it was recorded (cash) or confirmed. */
function refundSimulated(order, events) {
  const r = [...events].reverse().find((e) => e.kind === "REFUNDED");
  return r ? r.evidence === "SIMULATED" : order.payment_method !== "CASH";
}

async function loadOrders(where) {
  const tablesReady = await documentsReady();
  const orders = await prisma.order.findMany({
    where,
    orderBy: { created_at: "asc" },
    include: {
      customer: { select: { id: true, name: true } },
      vendor: { select: { id: true, shop_name: true, location: true } },
      items: { include: { menu_item: { select: { id: true, name: true, category: true } } }, orderBy: { id: "asc" } },
      ...(tablesReady ? { snapshot: true, payment_events: { orderBy: { occurred_at: "asc" } } } : {}),
    },
  });
  return { tablesReady, orders };
}

/** Saved names for one order's lines (snapshot), falling back to the live names. */
function savedLines(order) {
  const named = new Map((order.snapshot?.lines || []).map((l) => [l.menu_item_id, l]));
  return order.items.map((i) => {
    const saved = named.get(i.menu_item_id);
    return {
      menuItemId: i.menu_item_id,
      name: saved ? saved.name : i.menu_item.name,
      currentName: saved && saved.name !== i.menu_item.name ? i.menu_item.name : null,
      category: (saved ? saved.category : i.menu_item.category) || null,
      quantity: i.quantity,
      lineTotal: i.subtotal,
    };
  });
}
const itemsText = (lines) => lines.map((l) => `${l.quantity}× ${l.name}`).join("; ");

// ── Vendor Sales Report ────────────────────────────────────
/**
 * vendor: the current shop (id, shop_name, location); hideCustomer(id) -> true hides the name
 * (a demo shop never sees a genuine customer).
 */
export async function salesReport(vendor, period, { hideCustomer = () => false } = {}) {
  const { tablesReady, orders } = await loadOrders({ vendor_id: vendor.id, created_at: { gte: period.start, lt: period.end } });

  const summary = { placed: orders.length, completed: 0, cancelled: 0, open: 0, cancelRate: 0, gross: 0, discounts: 0, net: 0 };
  const split = Object.fromEntries(Object.keys(PAYMENT_CATEGORIES).map((k) => [k, { orders: 0, amount: 0 }]));
  const refunds = { orders: 0, amount: 0, simulated: { orders: 0, amount: 0 }, recorded: { orders: 0, amount: 0 } };
  const products = new Map();
  const days = new Map();
  const rows = [];

  for (const o of orders) {
    const events = tablesReady ? o.payment_events : [];
    const lines = savedLines(o);
    const category = paymentCategory(o, events, tablesReady);
    const day = kigaliDay(o.created_at);
    const d = days.get(day) || { day, placed: 0, completed: 0, net: 0 };
    d.placed++;
    if (o.status === "COMPLETED") {
      summary.completed++;
      summary.gross += o.subtotal;
      summary.discounts += o.discount;
      summary.net += o.total_amount;
      split[category].orders++;
      split[category].amount += o.total_amount;
      d.completed++;
      d.net += o.total_amount;
      for (const l of lines) {
        const key = `${l.menuItemId}|${l.name}`;
        const p = products.get(key) || { name: l.name, currentName: l.currentName, category: l.category, quantity: 0, sales: 0 };
        p.quantity += l.quantity;
        p.sales += l.lineTotal;
        products.set(key, p);
      }
    } else if (o.status === "CANCELLED") summary.cancelled++;
    else summary.open++;
    if (o.payment_status === "REFUNDED") {
      const bucket = refundSimulated(o, events) ? refunds.simulated : refunds.recorded;
      refunds.orders++; refunds.amount += o.total_amount;
      bucket.orders++; bucket.amount += o.total_amount;
    }
    days.set(day, d);
    rows.push({
      reference: o.code,
      placedAt: o.created_at,
      day,
      status: o.status,
      fulfilment: o.fulfilment,
      paymentMethod: o.payment_method,
      paymentCategory: category,
      payment: paymentStatement(o, events, { tablesReady }).label,
      subtotal: o.subtotal,
      discount: o.discount,
      total: o.total_amount,
      customer: hideCustomer(o.customer_id) ? "Customer (hidden)" : o.customer?.name ?? null,
      items: itemsText(lines),
    });
  }
  summary.cancelRate = summary.placed ? Math.round((summary.cancelled / summary.placed) * 1000) / 10 : 0;

  return {
    type: "sales-report",
    title: "Vendor Sales Report",
    generatedAt: new Date(),
    period: { from: period.from, to: period.to, days: period.days, timeZone: "Africa/Kigali" },
    shop: { name: vendor.shop_name, businessCode: businessCode(vendor.id), location: vendor.location },
    currency: "RWF",
    tablesReady,
    summary,
    // Only categories that occur, in a fixed order; the amounts add up to summary.net.
    paymentSplit: Object.entries(split).filter(([, v]) => v.orders).map(([key, v]) => ({ key, label: PAYMENT_CATEGORIES[key], ...v })),
    moneyCollected: split.CASH_RECORDED.amount + split.PROVIDER_CONFIRMED.amount,
    refunds,
    products: [...products.values()].sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name)),
    days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    orders: rows,
  };
}

// ── Customer Purchase Statement ────────────────────────────
export async function purchaseStatement(user, period) {
  const { tablesReady, orders } = await loadOrders({ customer_id: user.id, created_at: { gte: period.start, lt: period.end } });
  const summary = { placed: orders.length, completed: 0, cancelled: 0, open: 0, spent: 0, discounts: 0, refunded: 0 };
  const split = Object.fromEntries(Object.keys(PAYMENT_CATEGORIES).map((k) => [k, { orders: 0, amount: 0 }]));
  const rows = orders.map((o) => {
    const events = tablesReady ? o.payment_events : [];
    const category = paymentCategory(o, events, tablesReady);
    if (o.status === "COMPLETED") {
      summary.completed++;
      summary.spent += o.total_amount;
      summary.discounts += o.discount;
      split[category].orders++;
      split[category].amount += o.total_amount;
    } else if (o.status === "CANCELLED") summary.cancelled++;
    else summary.open++;
    if (o.payment_status === "REFUNDED") summary.refunded += o.total_amount;
    return {
      orderId: o.id,
      reference: o.code,
      placedAt: o.created_at,
      shop: o.snapshot ? o.snapshot.shop_name : o.vendor.shop_name,
      businessCode: o.snapshot ? o.snapshot.business_code : businessCode(o.vendor.id),
      status: o.status,
      paymentCategory: category,
      payment: paymentStatement(o, events, { tablesReady }).label,
      total: o.total_amount,
      items: itemsText(savedLines(o)),
    };
  });
  return {
    type: "purchase-statement",
    title: "Customer Purchase Statement",
    generatedAt: new Date(),
    period: { from: period.from, to: period.to, days: period.days, timeZone: "Africa/Kigali" },
    customer: { name: user.name },
    currency: "RWF",
    tablesReady,
    summary,
    paymentSplit: Object.entries(split).filter(([, v]) => v.orders).map(([key, v]) => ({ key, label: PAYMENT_CATEGORIES[key], ...v })),
    orders: rows,
  };
}

// ── CSV ────────────────────────────────────────────────────
// UTF-8 with a BOM (Excel opens accents correctly). A cell starting with = + - @ (or tab/CR) is
// prefixed with ' so a product or customer name can't run as a spreadsheet formula.
function cell(v) {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (header, rows) => "\uFEFF" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
const kigaliStamp = (d) => new Date(new Date(d).getTime() + KIGALI_MS).toISOString().slice(0, 16).replace("T", " ");

export function salesReportCsv(report, file) {
  if (file === "products") {
    return csv(
      ["Item (as saved)", "Now listed as", "Category", "Quantity", "Sales (RWF)"],
      report.products.map((p) => [p.name, p.currentName || "", p.category || "", p.quantity, p.sales]),
    );
  }
  return csv(
    ["Reference", "Placed (Kigali time)", "Status", "Fulfilment", "Payment method", "Payment", "Payment evidence", "Subtotal (RWF)", "Discount (RWF)", "Total (RWF)", "Customer", "Items (as saved)"],
    report.orders.map((o) => [o.reference, kigaliStamp(o.placedAt), o.status, o.fulfilment, o.paymentMethod, o.payment, PAYMENT_CATEGORIES[o.paymentCategory], o.subtotal, o.discount, o.total, o.customer || "", o.items]),
  );
}
