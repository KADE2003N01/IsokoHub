// Order documents, Stage 2 (docs/implementation/order-documents-stage2-plan.md §6), through the real
// customer and vendor routes on the throwaway database (needs migration y_order_documents_foundation).
// Orders are placed, paid, completed, cancelled and refunded through the API; then every document,
// the Vendor Sales Report (JSON and CSV) and the Customer Purchase Statement are checked: figures
// agree with each other and with the database, saved names survive a rename, simulated money is
// never counted as received, access is limited to the owner, no phone or email leaks, and periods
// follow Kigali days. Run-scoped users only: their shops and orders go with them (ON DELETE CASCADE).
import { test, after } from "node:test";
import { Api, prisma, check, prepareDatabase, makeUser, ordinaryToken, cleanup, trackCleanup, EXTERNAL_SERVICE_KEYS } from "./harness.js";

const api = new Api();
after(() => cleanup(api));

const kigaliDay = (d) => new Date(new Date(d).getTime() + 2 * 3600e3).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(new Date(`${day}T12:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);

test("Order documents: documents, sales report, purchase statement", async (t) => {
  await check(t, EXTERNAL_SERVICE_KEYS.every((k) => process.env[k] === ""), "safety: every external-service credential is blank");
  const { db } = await prepareDatabase();
  await check(t, /^platform_test_/.test(db), `safety: throwaway database (${db})`);
  const [{ ready }] = await prisma.$queryRawUnsafe(`SELECT to_regclass('public."OrderSnapshot"') IS NOT NULL AS ready`);
  await check(t, ready, "the test database has the Stage 1 tables (migration y)");
  await api.start();

  // ── Setup: two shops, two customers ──
  const CUSTOMER_PHONE = "0788555111";
  const ownerA = await makeUser("docs-vendor-a", { role: "VENDOR" });
  const ownerB = await makeUser("docs-vendor-b", { role: "VENDOR" });
  const shopData = { location: "Kimironko, Kigali", phone: "0788000111", approval_status: "APPROVED", is_open: true, fixed_hours: false, pickup_slots: true };
  const shopA = await prisma.vendor.create({ data: { user_id: ownerA.id, shop_name: "Docs Test Crafts", ...shopData } });
  await prisma.vendor.create({ data: { user_id: ownerB.id, shop_name: "Docs Other Shop", ...shopData } });
  // Orders hold their customer (RESTRICT): remove this run's orders before the users go.
  trackCleanup((d) => d.order.deleteMany({ where: { vendor_id: shopA.id } }));
  const alice = await makeUser("docs-customer-a", { phone: CUSTOMER_PHONE });
  const bob = await makeUser("docs-customer-b");
  const [ta, tb, tva, tvb] = [ordinaryToken(alice), ordinaryToken(bob), ordinaryToken(ownerA), ordinaryToken(ownerB)];
  const item = (name, price, category) => prisma.menuItem.create({ data: { vendor_id: shopA.id, name, price, category, kind: "PRODUCT" } });
  const basket = await item("Docs basket (small)", 6000, "Baskets");
  const art = await item("Docs wall art", 15000, "Wall art");
  const wrap = await item("Docs gift wrap", 1000, "Services");

  let ordering = await api.call("GET", "/platform-notice");
  if (ordering.data?.orderingEnabled === false) {
    await check(t, false, "ordering is switched on in the test database (marketplace.ordering_enabled)", ordering);
    return;
  }
  const place = async (lines, payment_method) => {
    const pickup = new Date(Date.now() + 40 * 60_000);
    pickup.setSeconds(0, 0);
    pickup.setMinutes(Math.ceil(pickup.getMinutes() / 10) * 10);
    const r = await api.call("POST", "/orders", {
      token: ta,
      body: { vendor_id: shopA.id, fulfilment: "PICKUP_SLOT", pickup_time: pickup.toISOString(), payment_method, payment_phone: payment_method === "CASH" ? undefined : CUSTOMER_PHONE, items: lines.map(([m, quantity]) => ({ menu_item_id: m.id, quantity })) },
    });
    if (r.status !== 201 && r.status !== 200) throw new Error(`place order: ${r.status} ${JSON.stringify(r.data)}`);
    return r.data.order || r.data;
  };
  const status = (id, s, extra = {}) => api.call("PATCH", `/vendor/orders/${id}/status`, { token: tva, body: { status: s, ...extra } });
  const complete = async (id) => { for (const s of ["ACCEPTED", "PREPARING", "READY", "COMPLETED"]) await status(id, s); };

  // ── Four orders through the real routes ──
  const o1 = await place([[basket, 2], [wrap, 1]], "MOMO"); // 13,000 simulated MoMo, completed
  await api.call("POST", `/orders/${o1.id}/pay`, { token: ta });
  await complete(o1.id);
  const o2 = await place([[art, 1]], "CASH"); // 15,000 cash, completed (recorded by the shop)
  await complete(o2.id);
  const o3 = await place([[basket, 1]], "AIRTEL"); // 6,000 paid then refunded (simulated)
  await api.call("POST", `/orders/${o3.id}/pay`, { token: ta });
  const cancel = await status(o3.id, "CANCELLED", { reason: "Out of stock" });
  await check(t, cancel.status === 200, "the shop cancels a paid order → 200", cancel);
  const o4 = await place([[wrap, 2]], "CASH"); // 2,000 still open
  const rename = await api.call("PUT", `/vendor/menu/${basket.id}`, { token: tva, body: { name: "Docs basket – renamed", price: 6000, category: "Baskets", kind: "PRODUCT" } });
  await check(t, rename.status === 200, "the shop renames an item after the orders → 200", rename);

  // ── Documents ──
  const cdoc = (id, tk = ta) => api.call("GET", `/orders/${id}/document`, { token: tk });
  const vdoc = (id, tk = tva) => api.call("GET", `/vendor/orders/${id}/document`, { token: tk });
  const types = (r) => (r.data?.documents || []).map((d) => d.type).join(",");
  let r = await cdoc(o1.id);
  await check(t, r.status === 200 && types(r) === "order-summary,payment-receipt", "paid order (customer): Order Summary + Payment Receipt", types(r));
  await check(t, r.data.lines[0].name === "Docs basket (small)" && r.data.lines[0].currentName === "Docs basket – renamed", "documents keep the item name saved at checkout after a rename", r.data.lines[0]);
  await check(t, r.data.payment.label === "Paid (simulated)" && r.data.payment.moneyCollected === false, "simulated MoMo is labelled simulated and not money collected", r.data.payment);
  await check(t, r.data.paymentPhone === "078•••5111", "the customer's receipt masks the paying number", r.data.paymentPhone);
  await check(t, !JSON.stringify(r.data).includes("@example.test"), "no email address in a customer document");
  r = await cdoc(o3.id);
  await check(t, types(r) === "order-summary,payment-receipt,cancellation-notice,refund-confirmation", "refunded order: all four customer documents", types(r));
  await check(t, r.data.paymentHistory.map((e) => `${e.kind}/${e.evidence}`).join(",") === "PAID/SIMULATED,REFUNDED/SIMULATED", "refund history: simulated payment then simulated refund", r.data.paymentHistory);
  r = await cdoc(o4.id);
  await check(t, types(r) === "order-summary", "unpaid open order: Order Summary only (no receipt before payment)", types(r));
  r = await vdoc(o1.id);
  await check(t, types(r) === "order-slip,payment-receipt", "vendor: Vendor Order Slip + Payment Receipt", types(r));
  r = await vdoc(o2.id);
  await check(t, r.data.customer?.phone === null && r.data.deliveryAddress === null, "vendor: no customer phone or address once the order is completed", r.data.customer);
  await check(t, r.data.paymentHistory[0]?.evidence === "RECORDED_BY_SHOP" && r.data.payment.moneyCollected === true, "cash completed by the shop is recorded as received", r.data.paymentHistory);
  r = await vdoc(o4.id);
  await check(t, r.data.customer?.phone === CUSTOMER_PHONE, "vendor: customer phone shown while the order is open (same as the Orders board)", r.data.customer);

  // ── Access ──
  await check(t, (await cdoc(o1.id, tb)).status === 404, "another customer → 404 on the document");
  await check(t, (await vdoc(o1.id, tvb)).status === 404, "another shop → 404 on the document");
  await check(t, (await api.call("GET", `/orders/${o1.id}/document`)).status === 401, "no sign-in → 401");

  // ── Vendor Sales Report ──
  const today = kigaliDay(new Date());
  const report = (from, to, tk = tva) => api.call("GET", `/vendor/reports/sales?from=${from}&to=${to}`, { token: tk });
  r = await report(today, today);
  const s = r.data?.summary;
  await check(t, r.status === 200 && s.placed === 4 && s.completed === 2 && s.cancelled === 1 && s.open === 1, "report counts: 4 placed, 2 completed, 1 cancelled, 1 open", s);
  await check(t, s.gross === 28000 && s.discounts === 0 && s.net === 28000, "report money: net sales 28,000 (completed orders only)", s);
  const split = Object.fromEntries(r.data.paymentSplit.map((p) => [p.key, p.amount]));
  await check(t, split.CASH_RECORDED === 15000 && split.SIMULATED === 13000 && r.data.paymentSplit.reduce((a, p) => a + p.amount, 0) === s.net, "payment split: cash 15,000 + simulated 13,000 = net", r.data.paymentSplit);
  await check(t, r.data.moneyCollected === 15000, "money recorded as received counts only cash recorded by the shop (not simulated MoMo)", r.data.moneyCollected);
  await check(t, r.data.refunds.amount === 6000 && r.data.refunds.simulated.amount === 6000, "refunds: 6,000, simulated", r.data.refunds);
  await check(t, r.data.products.reduce((a, p) => a + p.sales, 0) === s.gross && r.data.products.some((p) => p.name === "Docs basket (small)" && p.currentName === "Docs basket – renamed" && p.quantity === 2), "per-item sales add up to gross and use the saved name", r.data.products);
  const db1 = await prisma.order.aggregate({ where: { vendor_id: shopA.id, status: "COMPLETED" }, _sum: { total_amount: true } });
  await check(t, db1._sum.total_amount === s.net, "report net sales equal the database sum", db1._sum);
  await check(t, !/@example\.test|0788555111/.test(JSON.stringify(r.data)), "no customer email or phone anywhere in the report");

  // CSV: same figures, BOM, attachment, no phone/email
  const csvRes = await fetch(`${api.base}/vendor/reports/sales?from=${today}&to=${today}&format=csv&file=orders`, { headers: { authorization: `Bearer ${tva}` } });
  const bytes = new Uint8Array(await csvRes.arrayBuffer());
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes).replace(/^\uFEFF/, "");
  const rows = [];
  { let row = [], cur = "", q = false; for (let i = 0; i < text.length; i++) { const ch = text[i]; if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ",") { row.push(cur); cur = ""; } else if (ch === "\n") { row.push(cur.replace(/\r$/, "")); rows.push(row); row = []; cur = ""; } else cur += ch; } }
  await check(t, csvRes.status === 200 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf, "orders CSV: 200, UTF-8 with BOM");
  await check(t, /attachment; filename="sales-report-SHOP-\d{6}-/.test(csvRes.headers.get("content-disposition") || ""), "orders CSV is a download with a clear file name", csvRes.headers.get("content-disposition"));
  await check(t, rows.length === 5 && rows.slice(1).filter((c) => c[2] === "COMPLETED").reduce((a, c) => a + Number(c[9]), 0) === s.net, "orders CSV: one row per order; completed totals equal the report's net sales", rows.length);
  await check(t, !/@example\.test|0788555111/.test(text), "no customer email or phone in the CSV");

  // Kigali-day boundary: 1 s before Kigali midnight belongs to the previous day
  const start = new Date(`${today}T00:00:00+02:00`);
  await prisma.order.update({ where: { id: o4.id }, data: { created_at: new Date(start.getTime() - 1000) } });
  r = await report(today, today);
  await check(t, r.data.summary.placed === 3, "an order at 23:59:59 Kigali time the day before is outside today's report", r.data.summary);
  r = await report(addDays(today, -1), today);
  await check(t, r.data.summary.placed === 4 && r.data.days.some((d) => d.day === addDays(today, -1) && d.placed === 1), "…and inside yesterday's day row", r.data.days);
  await prisma.order.update({ where: { id: o4.id }, data: { created_at: start } });
  r = await report(today, today);
  await check(t, r.data.summary.placed === 4, "an order at exactly 00:00 Kigali time is in that day", r.data.summary);

  // Report access and validation
  r = await report(today, today, tvb);
  await check(t, r.status === 200 && r.data.summary.placed === 0, "another shop's report never includes this shop's orders", r.data?.summary);
  await check(t, (await report(today, today, ta)).status === 403, "a customer can't open a vendor report → 403");
  await check(t, (await api.call("GET", `/vendor/reports/sales?from=${today}&to=${today}`)).status === 401, "no sign-in → 401");
  await check(t, (await report(addDays(today, -400), today)).status === 400, "a period over 366 days → 400");
  await check(t, (await report("2026-02-30", "2026-03-01")).status === 400, "a date that doesn't exist → 400");
  await check(t, (await report(today, addDays(today, -1))).status === 400, "an end date before the start → 400");

  // ── Customer Purchase Statement ──
  r = await api.call("GET", `/orders/statement?from=${today}&to=${today}`, { token: ta });
  await check(t, r.status === 200 && r.data.summary.placed === 4 && r.data.summary.spent === 28000 && r.data.summary.refunded === 6000, "statement: 4 orders, 28,000 spent on completed orders, 6,000 refunded", r.data?.summary);
  await check(t, r.data.orders.every((o) => o.shop === "Docs Test Crafts"), "statement uses the shop name saved on each order");
  r = await api.call("GET", `/orders/statement?from=${today}&to=${today}`, { token: tb });
  await check(t, r.status === 200 && r.data.summary.placed === 0, "another customer's statement has none of these orders", r.data?.summary);
  await check(t, (await api.call("GET", `/orders/statement?from=${today}&to=${today}`, { token: tva })).status === 403, "a vendor can't open a customer statement → 403");
});
