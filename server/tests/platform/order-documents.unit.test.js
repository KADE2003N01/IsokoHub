// DB-free checks for order documents (Stage 2): Kigali periods, payment categories, which documents
// an order has, phone masking, and CSV safety (src/orders/reportData.js, documentData.js).
import test from "node:test";
import assert from "node:assert/strict";
import { parsePeriod, kigaliDay, paymentCategory, salesReportCsv, MAX_DAYS } from "../../src/orders/reportData.js";
import { availableDocuments, maskPhone, paymentStatement } from "../../src/orders/documentData.js";

test("periods are Kigali calendar days (UTC+2), inclusive", () => {
  const p = parsePeriod("2026-12-01", "2026-12-31");
  assert.equal(p.start.toISOString(), "2026-11-30T22:00:00.000Z");
  assert.equal(p.end.toISOString(), "2026-12-31T22:00:00.000Z");
  assert.equal(p.days, 31);
  assert.equal(kigaliDay("2026-12-22T21:59:59Z"), "2026-12-22");
  assert.equal(kigaliDay("2026-12-22T22:00:00Z"), "2026-12-23");
});

test("bad periods are refused with 400", () => {
  for (const [f, to] of [["2026-02-30", "2026-03-01"], ["2026-12-31", "2026-12-01"], ["", "2026-12-01"], ["2026-1-1", "2026-01-02"], ["2025-01-01", "2026-12-31"]]) {
    assert.throws(() => parsePeriod(f, to), (e) => e.statusCode === 400 || e.status === 400 || /date|period/i.test(e.message), `${f}..${to}`);
  }
  assert.equal(parsePeriod("2026-01-01", "2027-01-01").days, MAX_DAYS);
});

test("payment categories never count simulated money as received", () => {
  const o = (payment_status, payment_method = "MOMO") => ({ payment_status, payment_method });
  assert.equal(paymentCategory(o("PENDING"), [], true), "NOT_PAID");
  assert.equal(paymentCategory(o("REFUNDED"), [], true), "REFUNDED");
  assert.equal(paymentCategory(o("PAID"), [{ kind: "PAID", evidence: "SIMULATED" }], true), "SIMULATED");
  assert.equal(paymentCategory(o("PAID", "CASH"), [{ kind: "PAID", evidence: "RECORDED_BY_SHOP" }], true), "CASH_RECORDED");
  assert.equal(paymentCategory(o("PAID"), [], true), "BEFORE_RECORDS");
  assert.equal(paymentCategory(o("PAID"), [], false), "NOT_AVAILABLE");
  const st = paymentStatement({ payment_status: "PAID", payment_method: "MOMO" }, [{ kind: "PAID", evidence: "SIMULATED", occurred_at: new Date() }]);
  assert.equal(st.moneyCollected, false);
});

test("which documents an order has", () => {
  const t = (o, k) => availableDocuments(o, k).map((d) => d.type).join(",");
  assert.equal(t({ status: "SUBMITTED", payment_status: "PENDING" }, "CUSTOMER"), "order-summary");
  assert.equal(t({ status: "COMPLETED", payment_status: "PAID" }, "CUSTOMER"), "order-summary,payment-receipt");
  assert.equal(t({ status: "CANCELLED", payment_status: "REFUNDED" }, "CUSTOMER"), "order-summary,payment-receipt,cancellation-notice,refund-confirmation");
  assert.equal(t({ status: "CANCELLED", payment_status: "PENDING" }, "VENDOR"), "order-slip,cancellation-notice");
});

test("phone masking", () => {
  assert.equal(maskPhone("0788123456"), "078•••3456");
  assert.equal(maskPhone(null), null);
});

test("CSV: BOM, quoting, and no spreadsheet formulas", () => {
  const out = salesReportCsv({ products: [{ name: '=HYPERLINK("http://x","click")', currentName: "+1", category: "@cat", quantity: 1, sales: 100 }, { name: 'Mats, "big"', currentName: null, category: "-x", quantity: 2, sales: 200 }] }, "products");
  assert.ok(out.startsWith("\uFEFF"));
  const lines = out.slice(1).trim().split("\r\n");
  assert.equal(lines[1], `"'=HYPERLINK(""http://x"",""click"")",'+1,'@cat,1,100`);
  assert.equal(lines[2], `"Mats, ""big""",,'-x,2,200`);
});
