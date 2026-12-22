# Order documents: Stage 2 plan (documents and reports for customers and vendors)

Status: **approved 2026-12-22 and built on the local test environment** (not committed, not deployed).
Decisions: receipts for simulated payments are issued with a "SIMULATED — no money was moved" band;
every document can be downloaded (browser print-to-PDF) at any time; Purchase Statement included;
Order Slip shows the customer's phone only while the order is open (default, same as the Orders board). This plan merges the earlier "Stage 2 (documents)" and
"Stage 3 (Vendor Sales Report)" from §12 of the Stage 1 plan, because both were requested together.

## 1. Goal

Customers and vendors can get a clear document for anything they did on IsokoHub:

- on screen;
- printed on A4;
- saved as a PDF from the browser's print dialog;
- for the vendor's sales report, also as a CSV file.

All of this is built on the Stage 1 data:
- the order records (saved shop details and item names);
- the payment history and what backs each payment.

## 2. Why these are not called "invoices"

You approved the names below and decided that IsokoHub documents must not look like official
EBM/EIS tax invoices.

In Rwanda, a tax invoice comes from the taxpayer's own certified EBM/VSDC. Whether, and how, each
vendor must issue one is still an open compliance question (OD-20).

Every document therefore carries this footer:

> "This document is a record from IsokoHub. It is not an EBM tax invoice."

Customers and vendors still get a receipt-like document for every order. If an official invoice
is needed later, it is added once OD-20 is decided.

## 3. The documents

| Document | Who gets it | When it is available | Content |
|---|---|---|---|
| **Order Summary** | Customer | Any order | Saved shop details, items, totals, status, pickup or arrangement, note |
| **Payment Receipt** | Customer (vendor can view) | Payment status PAID | Amount, method, what backs the payment, payment time (or "not recorded") |
| **Cancellation Notice** | Customer and vendor | Status CANCELLED | Who cancelled, the reason, the time, and what happened to the payment |
| **Refund Confirmation** | Customer (vendor can view) | Payment status REFUNDED | Amount, method, what backs it, the time |
| **Vendor Order Slip** | Vendor | Any order of their shop | Items for preparing or packing, customer name, pickup time, note |
| **Vendor Sales Report** | Vendor (owner and staff with `stats.view`) | Any date range, up to 366 days | Totals, a split by payment type, sales per product, sales per day, a list of orders |

Optional, needs your approval of the name:

| **Customer Purchase Statement** | Customer | Any date range | Every order in the period, with totals and payment status |

### Rules for every document (from your approval)

- **Header.** Each document shows:
  - its type;
  - the order reference (or, for a report, the period);
  - the shop name and business code SHOP-000xxx, as saved;
  - the status;
  - "Generated on <date and time, Kigali time>".
- **Simulated payments are marked as simulated.** A Payment Receipt or Refund Confirmation for a
  simulated payment carries a visible band: "SIMULATED — no money was moved". It never says
  "received". Only "Recorded by the shop" (cash) or, later, "Provider confirmed" can say money was
  received.
- **Unknown payment times stay unknown.** Older orders say "Payment time not recorded". No date
  is ever made up.
- **No phone or email in reports.** Customer phone numbers and email addresses never appear in the
  Sales Report, in the CSV, or in any customer document.
  - Open decision: should the Vendor Order Slip show the customer's phone while the order is open?
    The Orders board shows it today; the default is the same as the board.
- **Same numbers everywhere.** Every amount is computed once, on the server, in whole RWF. The
  screen, the print/PDF and the CSV all use that one result.

## 4. Vendor Sales Report: one definition per figure

The period uses Kigali calendar days, by the date each order was placed. The UTC conversion is
done explicitly; Stage 1 showed why this matters.

| Figure | Definition |
|---|---|
| Orders placed | Orders created in the period |
| Completed | Status COMPLETED |
| Cancelled | Status CANCELLED, with the cancellation rate |
| Gross sales | Sum of `subtotal` over completed orders |
| Promo discounts | Sum of `discount` over completed orders |
| Net sales | Sum of `total_amount` over completed orders (= gross − discounts) |
| **Cash recorded as received** | Completed CASH orders with a PAID event marked "recorded by the shop" |
| **Mobile money, simulated (no money moved)** | Completed MoMo or Airtel orders whose payment is simulated |
| Paid before records were kept (time unknown) | Completed and paid, with no event |
| Not paid | Completed but payment still PENDING (should be zero; shown if not) |
| Refunds | REFUNDED orders, split the same way (simulated or recorded) |
| Per product | Name as saved at checkout, quantity, sales. Renamed items appear under their saved name, with "now listed as" |
| Per day | Orders and net sales per Kigali day |

The report never shows "money collected" as one total.
- It shows cash recorded by the shop on its own line.
- It shows simulated amounts on a separate line, labelled as simulated.
- This also replaces the History page's current "Z collected" label, which counts simulated MoMo
  as collected. That label changes to "Z in completed orders".

**CSV.**
- Two files: `orders.csv` (one line per order) and `products.csv` (one line per product).
- UTF-8 with a BOM, so Excel opens it correctly.
- Any cell starting with `= + - @` is prefixed with `'`, so a product name can't run a formula in
  Excel.
- Both files come from the same server result as the screen.

## 5. How it works (no database change)

Stage 2 needs **no new tables and no migration**. It reads Order, OrderItem and the Stage 1 tables.

### Server

- **The documents endpoint grows.** The existing `GET /orders/:id/document` and
  `GET /vendor/orders/:id/document` gain a `type` field and the list of documents allowed for that
  order. The access rules stay exactly as they are.
- **Sales Report endpoint.**
  - `GET /vendor/reports/sales?from=YYYY-MM-DD&to=YYYY-MM-DD` returns JSON; `&format=csv&file=orders|products` returns the CSV.
  - It is limited to the signed-in vendor's own shop and needs the `stats.view` permission.
  - It refuses ranges longer than 366 days.
- **Customer statement (if approved).** `GET /orders/statement?from&to`, limited to the
  customer's own orders.
- **Shared code.** The figures in §4 live in one new module, `server/src/orders/reportData.js`.
- **Speed.** The query uses the existing `[vendor_id, status]` index. That is enough at today's
  shop sizes. An extra index on `[vendor_id, created_at]` would help large shops; it would be a
  separate additive migration, and only with your authorization.

### Client

- **One document layout for every document.** A new `components/documents/DocumentSheet.vue`
  holds the header, body, footer and the not-an-EBM-invoice notice. It has A4 print styles
  (`@page { size: A4; margin: 14mm }`) and hides the site's header, navigation and buttons when
  printing.
- **Routes.**
  - Customers: `/orders/:id/documents/:type`.
  - Vendors: `/vendor/orders/:id/documents/:type` and `/vendor/reports/sales`.
- **Buttons.**
  - "Print / Save as PDF" calls `window.print()`.
  - "Download CSV" is on the Sales Report only.
- **Where people find them.**
  - On the customer's order page: a **Documents** list showing only the documents that apply to
    that order.
  - In the vendor's order record: the same list, plus the slip.
  - In the vendor menu: a new **Reports** item.
- **The Stage 1 "Order record" panel stays as it is.** Documents are separate, printable pages
  built from the same data.

### Without the Stage 1 tables

Documents still open. They show "Live details (not saved)", and payment times show as "not
available".

## 6. Testing (test database only), then a live browser demo

- **Server tests.** Each runs on a `platform_test_*` database through the loopback API:
  - the figures in §4 on a fixed set of orders, including a renamed item, a promo discount,
    simulated and cash payments, refunds, older orders with unknown times, and a Kigali midnight
    boundary;
  - CSV totals equal JSON totals; formula cells are escaped;
  - access: other shops get 404, other customers get 404, wrong roles get 403, no sign-in gets
    401; a staff member without `stats.view` gets 403 on the report;
  - no phone number or email anywhere in a report or a CSV;
  - a range over 366 days is refused.
- **Browser, live on your desktop, as in Stage 1.**
  - Each document on screen.
  - The print preview on A4, and a PDF saved from it.
  - The CSV opened.
  - Customer and vendor, desktop and phone.
  - The legacy database without the tables.

## 7. Delivery order (each part shown live before the next)

1. The document layout, then the Order Summary and the Vendor Order Slip.
2. The Payment Receipt, Cancellation Notice and Refund Confirmation, including the simulated
   band.
3. The Vendor Sales Report: screen, print and CSV; plus the History label fix.
4. (If approved) the Customer Purchase Statement.

No commit, push, deploy or Production step happens without your authorization.

## 8. Decisions needed from you

1. Approve Stage 1 as demonstrated?
2. Approve this Stage 2 plan, the scope in §3 and the definitions in §4?
3. Add the **Customer Purchase Statement**, under that name or another?
4. Vendor Order Slip: show the customer's phone while the order is open (as the board does), or
   never?
5. A Payment Receipt for **simulated** payments: issue it with the "SIMULATED — no money was moved"
   band (recommended, so the flow can be tested end to end), or don't issue receipts until real
   payments exist?
