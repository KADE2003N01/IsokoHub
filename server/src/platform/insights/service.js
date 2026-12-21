// Overview, orders, payments and analytics for the Owner Control Room and Admin Portal.
// Real rows only. Money is reported for what it is:
//   - "recorded order value": the totals written on orders (what customers agreed to pay);
//   - payment status "as recorded on the order": in this version mobile-money PAID comes from a
//     SIMULATED confirmation and cash is marked paid at pickup by the vendor; no payment provider
//     is connected, so there are NO confirmed received payments to report;
//   - refunds: orders whose payment status was set to REFUNDED (no money movement is recorded);
//   - commissions: IsokoHub has no commission model yet, so none are reported.
import prisma from "../../utils/prisma.js";
import { authorize, can, paging, pageResult, parseId, NOT_FOUND } from "../actors.js";
import { VISIBLE_VENDOR } from "../../utils/marketplace.js";
import { demoScope, genuineVendorWhere, genuineOrderWhere, genuineUserWhere, excludedVendorIds, excludedUserIds } from "../demoScope.js";

const DAY = 864e5;
const since = (days) => new Date(Date.now() - days * DAY);

export const MONEY_NOTES = {
  recorded: "Order totals as recorded on orders. Not confirmed revenue.",
  payments: "Payment status as recorded on each order. Mobile-money confirmations are simulated in this version and no payment provider is connected, so none of this is confirmed received money.",
  refunds: "Orders marked REFUNDED. No refund money movement is recorded by IsokoHub.",
  commissions: "IsokoHub has no commission model yet: no commission figures exist.",
};

// Every figure below leaves demo data out unless the Owner included it (platform/demoScope.js).
async function customerStats(scope) {
  const u = genuineUserWhere(scope);
  const [total, suspended, unverified, new30] = await Promise.all([
    prisma.user.count({ where: { role: "CUSTOMER", ...u } }),
    prisma.user.count({ where: { role: "CUSTOMER", suspended_at: { not: null }, ...u } }),
    prisma.user.count({ where: { role: "CUSTOMER", email_verified_at: null, ...u } }),
    prisma.user.count({ where: { role: "CUSTOMER", created_at: { gte: since(30) }, ...u } }),
  ]);
  return { total, active: total - suspended - unverified, suspended, unverified, new30d: new30 };
}

async function businessStats(scope) {
  const v = genuineVendorWhere(scope);
  const u = genuineUserWhere(scope);
  const [byApproval, suspended, legacyUnverified, visible, vendorAccountsSuspended, total, verified, vendorAccounts] = await Promise.all([
    prisma.vendor.groupBy({ by: ["approval_status"], where: v, _count: true }),
    prisma.vendor.count({ where: { suspended_at: { not: null }, ...v } }),
    prisma.vendor.count({ where: { approval_basis: "LEGACY", identity_verified_at: null, ownership_verified_at: null, ...v } }),
    prisma.vendor.count({ where: { ...VISIBLE_VENDOR, ...v } }),
    prisma.user.count({ where: { role: "VENDOR", suspended_at: { not: null }, ...u } }),
    prisma.vendor.count({ where: v }),
    // Demo shops are never counted as verified, even when demo data is included.
    prisma.vendor.count({ where: { approval_status: "APPROVED", identity_verified_at: { not: null }, ownership_verified_at: { not: null }, ...(scope.vendors.size ? { id: { notIn: [...scope.vendors] } } : {}) } }),
    prisma.user.count({ where: { role: "VENDOR", ...u } }),
  ]);
  const a = Object.fromEntries(byApproval.map((r) => [r.approval_status, r._count]));
  return { total, visible, approved: a.APPROVED || 0, pending: a.PENDING || 0, rejected: a.REJECTED || 0, suspended, legacyUnverified, verified, vendorAccountsSuspended, vendorAccounts };
}

async function orderStats(scope) {
  const o = genuineOrderWhere(scope);
  const [byStatus, last30, today] = await Promise.all([
    prisma.order.groupBy({ by: ["status"], where: o, _count: true }),
    prisma.order.count({ where: { created_at: { gte: since(30) }, ...o } }),
    prisma.order.count({ where: { created_at: { gte: new Date(new Date().setHours(0, 0, 0, 0)) }, ...o } }),
  ]);
  const s = Object.fromEntries(byStatus.map((r) => [r.status, r._count]));
  return { total: Object.values(s).reduce((x, y) => x + y, 0), byStatus: s, last30d: last30, today, inProgress: (s.SUBMITTED || 0) + (s.ACCEPTED || 0) + (s.PREPARING || 0) + (s.READY || 0) };
}

async function moneyStats(scope) {
  const o = genuineOrderWhere(scope);
  const [recorded, byPayment, byMethod] = await Promise.all([
    prisma.order.aggregate({ where: { status: { not: "CANCELLED" }, ...o }, _sum: { total_amount: true }, _count: true }),
    prisma.order.groupBy({ by: ["payment_status"], where: o, _sum: { total_amount: true }, _count: true }),
    prisma.order.groupBy({ by: ["payment_method", "payment_status"], where: o, _sum: { total_amount: true }, _count: true }),
  ]);
  const p = Object.fromEntries(byPayment.map((r) => [r.payment_status, { orders: r._count, value: r._sum.total_amount || 0 }]));
  return {
    currency: "RWF",
    recordedOrderValue: { orders: recorded._count, value: recorded._sum.total_amount || 0, note: MONEY_NOTES.recorded },
    paymentStatusAsRecorded: { paid: p.PAID || { orders: 0, value: 0 }, pending: p.PENDING || { orders: 0, value: 0 }, refunded: p.REFUNDED || { orders: 0, value: 0 }, note: MONEY_NOTES.payments },
    byMethod: byMethod.map((r) => ({ method: r.payment_method, status: r.payment_status, orders: r._count, value: r._sum.total_amount || 0 })),
    confirmedReceivedPayments: null,
    commissions: null,
    notes: MONEY_NOTES,
    demo: scope.summary,
  };
}

async function supportStats() {
  const [rows, disputes] = await Promise.all([prisma.supportCase.groupBy({ by: ["status"], _count: true }), prisma.supportCase.count({ where: { category: "dispute", status: { in: ["OPEN", "IN_PROGRESS", "ESCALATED"] } } })]);
  const s = Object.fromEntries(rows.map((r) => [r.status, r._count]));
  return { open: (s.OPEN || 0) + (s.IN_PROGRESS || 0), escalated: s.ESCALATED || 0, resolved: (s.RESOLVED || 0) + (s.CLOSED || 0), disputes };
}

async function recruitmentStats() {
  const [vacancies, apps] = await Promise.all([prisma.vacancy.groupBy({ by: ["status"], _count: true }), prisma.application.groupBy({ by: ["status"], _count: true })]);
  const v = Object.fromEntries(vacancies.map((r) => [r.status, r._count]));
  const a = Object.fromEntries(apps.map((r) => [r.status, r._count]));
  const closed = ["APPOINTED", "REJECTED", "WITHDRAWN", "DECLINED"];
  return { published: v.PUBLISHED || 0, drafts: v.DRAFT || 0, closed: v.CLOSED || 0, applicationsInProgress: Object.entries(a).filter(([k]) => !closed.includes(k)).reduce((x, [, n]) => x + n, 0), byStatus: a };
}

async function adminStats() {
  const rows = await prisma.platformAdmin.groupBy({ by: ["status"], _count: true });
  return Object.fromEntries(rows.map((r) => [r.status, r._count]));
}

/** Only the sections this actor may see are included. */
export async function overview(actor, query = {}) {
  authorize(actor, {});
  const isOwner = actor.kind === "terminal" || actor.isOwner;
  const scope = await demoScope(actor, query);
  const out = { generatedAt: new Date().toISOString(), demo: scope.summary };
  const jobs = [];
  if (can(actor, { permission: "customers.view" })) jobs.push(customerStats(scope).then((v) => (out.customers = v)));
  if (can(actor, { permission: "businesses.view" })) jobs.push(businessStats(scope).then((v) => (out.businesses = v)));
  if (can(actor, { permission: "orders.view" })) jobs.push(orderStats(scope).then((v) => (out.orders = v)));
  if (can(actor, { permission: "payments.view" })) jobs.push(moneyStats(scope).then((v) => (out.payments = v)));
  if (can(actor, { permission: "support.view" })) jobs.push(supportStats().then((v) => (out.support = v)));
  if (can(actor, { permission: "recruitment.view" })) jobs.push(recruitmentStats().then((v) => (out.recruitment = v)));
  if (isOwner) jobs.push(adminStats().then((v) => (out.admins = v)));
  await Promise.all(jobs);
  return out;
}

// ── Orders ──
export async function orders(actor, query = {}) {
  authorize(actor, { permission: "orders.view" });
  const p = paging(query);
  const scope = await demoScope(actor, query);
  const where = { ...genuineOrderWhere(scope) };
  if (["SUBMITTED", "ACCEPTED", "PREPARING", "READY", "COMPLETED", "CANCELLED"].includes(query.status)) where.status = query.status;
  if (["PENDING", "PAID", "REFUNDED"].includes(query.payment)) where.payment_status = query.payment;
  if (query.vendorId && /^\d+$/.test(query.vendorId)) where.vendor_id = Number(query.vendorId);
  if (query.q) where.code = { contains: String(query.q).trim(), mode: "insensitive" };
  const [items, total] = await Promise.all([
    prisma.order.findMany({ where, orderBy: { created_at: "desc" }, take: p.take, skip: p.skip, select: { id: true, code: true, status: true, total_amount: true, discount: true, payment_method: true, payment_status: true, pickup_time: true, fulfilment: true, schedule_status: true, appointment_for: true, requested_for: true, created_at: true, cancel_reason: true, cancelled_by: true, vendor: { select: { id: true, shop_name: true } }, customer: { select: { id: true, name: true } }, _count: { select: { items: true } } } }),
    prisma.order.count({ where }),
  ]);
  return { ...pageResult(items.map((o) => ({ ...o, demo: scope.vendors.has(o.vendor.id) })), total, p), demo: scope.summary };
}

export async function order(actor, rawId) {
  authorize(actor, { permission: "orders.view" });
  const id = parseId(rawId, "Order");
  const o = await prisma.order.findUnique({ where: { id }, include: { items: { include: { menu_item: { select: { name: true } } } }, vendor: { select: { id: true, shop_name: true } }, customer: { select: { id: true, name: true } }, support_cases: { select: { id: true, reference: true, status: true } }, schedule_events: { orderBy: { id: "asc" }, select: { id: true, kind: true, status_after: true, for_at: true, production_from: true, production_to: true, ready_by: true, reason: true, actor_role: true, environment: true, notice_status: true, created_at: true } } } });
  if (!o) throw NOT_FOUND("Order");
  // Neither the mobile-money number nor a delivery address is needed for monitoring.
  const { payment_phone, delivery_address, ...safe } = o;
  return { order: { ...safe, payment_phone_on_file: !!payment_phone, delivery_address_on_file: !!delivery_address } };
}

export async function payments(actor, query = {}) {
  authorize(actor, { permission: "payments.view" });
  return moneyStats(await demoScope(actor, query));
}

/** Transaction history = orders with a payment status, newest first (payments.view). */
export async function transactions(actor, query = {}) {
  authorize(actor, { permission: "payments.view" });
  const p = paging(query);
  const scope = await demoScope(actor, query);
  const where = { ...genuineOrderWhere(scope), ...(query.payment && ["PENDING", "PAID", "REFUNDED"].includes(query.payment) ? { payment_status: query.payment } : {}) };
  if (["MOMO", "AIRTEL", "CASH"].includes(query.method)) where.payment_method = query.method;
  const [items, total] = await Promise.all([
    prisma.order.findMany({ where, orderBy: { updated_at: "desc" }, take: p.take, skip: p.skip, select: { id: true, code: true, total_amount: true, payment_method: true, payment_status: true, status: true, created_at: true, updated_at: true, vendor: { select: { id: true, shop_name: true } } } }),
    prisma.order.count({ where }),
  ]);
  return { ...pageResult(items.map((o) => ({ ...o, demo: scope.vendors.has(o.vendor.id) })), total, p), note: MONEY_NOTES.payments, demo: scope.summary };
}

// ── Analytics ──
// `excluded`: ids left out (demo data), passed as a query parameter, never spliced into the SQL.
async function monthly(table, where = {}, excluded = []) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, count(*)::int AS n FROM "${table}" WHERE created_at >= now() - interval '12 months' ${where.sql || ""} AND NOT (${where.idColumn || "id"} = ANY($1::int[])) GROUP BY 1 ORDER BY 1`,
    excluded,
  );
  return rows;
}

export async function analytics(actor, query = {}) {
  authorize(actor, { permission: "analytics.view" });
  const scope = await demoScope(actor, query);
  const exV = excludedVendorIds(scope);
  const exU = excludedUserIds(scope);
  const [customers, vendors, ordersByMonth, valueByMonth, topShops, categories] = await Promise.all([
    monthly("User", { sql: `AND role = 'CUSTOMER'` }, exU),
    monthly("Vendor", {}, exV),
    monthly("Order", { idColumn: "vendor_id" }, exV),
    prisma.$queryRawUnsafe(`SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, coalesce(sum(total_amount), 0)::int AS value FROM "Order" WHERE status <> 'CANCELLED' AND created_at >= now() - interval '12 months' AND NOT (vendor_id = ANY($1::int[])) GROUP BY 1 ORDER BY 1`, exV),
    prisma.$queryRawUnsafe(`SELECT v.id, v.shop_name, count(o.id)::int AS orders FROM "Vendor" v LEFT JOIN "Order" o ON o.vendor_id = v.id AND o.status <> 'CANCELLED' AND o.created_at >= now() - interval '30 days' WHERE NOT (v.id = ANY($1::int[])) GROUP BY v.id ORDER BY orders DESC, v.id LIMIT 10`, exV),
    prisma.$queryRawUnsafe(`SELECT coalesce(m.category, '(none)') AS category, sum(oi.quantity)::int AS units FROM "OrderItem" oi JOIN "MenuItem" m ON m.id = oi.menu_item_id JOIN "Order" o ON o.id = oi.order_id WHERE o.status <> 'CANCELLED' AND o.created_at >= now() - interval '30 days' AND NOT (o.vendor_id = ANY($1::int[])) GROUP BY 1 ORDER BY units DESC LIMIT 10`, exV),
  ]);
  return {
    customerGrowth: customers,
    vendorGrowth: vendors,
    ordersByMonth,
    recordedOrderValueByMonth: valueByMonth,
    topShops30d: topShops.map((r) => ({ ...r, demo: scope.vendors.has(r.id) })),
    categoryUnits30d: categories,
    notes: { value: MONEY_NOTES.recorded, revenue: MONEY_NOTES.commissions },
    demo: scope.summary,
  };
}
