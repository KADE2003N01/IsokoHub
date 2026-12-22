# Order documents — Stage 1 plan: the data foundation

Status: **proposal, awaiting approval.** Nothing in this plan has been implemented, migrated,
committed or deployed. Written 22 Dec 2026.

## 1. What was approved, and what Stage 1 covers

Approved on 22 Dec 2026:

- **Six documents:** Order Summary, Payment Receipt, Cancellation Notice, Refund Confirmation,
  Vendor Order Slip, Vendor Sales Report.
- **No IsokoHub document is ever presented as an official EBM/EIS tax invoice.**
- **Tax and invoicing (OD-20) stays an open compliance decision.** Vendors' tax status differs,
  and the question waits for professional advice. A future certified EBM/VSDC integration is
  investigated in §9.
- **A snapshot migration,** approved in principle under these rules:
  - additive;
  - backward-compatible;
  - historical financial values unchanged;
  - no invented payment dates;
  - a rollback plan;
  - tested on the test database first;
  - never run on Production without explicit authorization.
- **Browser print-to-PDF,** with one layout for screen, A4 print and PDF.

**Stage 1 builds only the data foundation the documents need:**

1. A frozen record of each order's product names and shop details, saved at checkout.
2. A record of every payment change: when it happened, how, and on what evidence (simulated, or
   recorded by the shop).
3. A backfill for orders placed before Stage 1. It is honest about what it can't know.
4. One server function that reads an order's document data, with access rules applied.

**Stage 1 has no visible change for customers or vendors.** The documents themselves come in
Stage 2 (§11).

## 2. What exists today (verified in code)

**Money and payment data**

| Fact | Where |
|---|---|
| `Order` stores `subtotal`, `discount`, `promo_code`, `total_amount`, `payment_method` (MOMO, AIRTEL, CASH) and `payment_status` (PENDING, PAID, REFUNDED). | `prisma/schema.prisma`, model `Order` |
| `OrderItem` stores `quantity`, `unit_price` and `subtotal`. | model `OrderItem` |
| Checkout sets `total_amount = subtotal − discount`. There are no fees, commission or tax. | `src/routes/customer.js` (`POST /orders`) |
| **No time is stored for when an order was paid or refunded.** | — |
| Mobile money "paid" is **simulated**: the customer presses Pay and the order becomes PAID. | `customer.js` `POST /orders/:id/pay` |
| Cash becomes PAID when the shop marks the order COMPLETED. | `src/routes/vendor.js`, status route |
| Cancelling a PAID order sets REFUNDED, whether the shop or the customer cancels. | `vendor.js` status route; `customer.js` cancel route |

**Names and shop details**

| Fact | Where |
|---|---|
| **Product names are not stored on the order.** Screens read `menu_item.name`, which is live. | `OrderView.vue`, the order includes |
| Shop name, location and phone are read live from `Vendor`. | Same |
| Renaming a product or shop is **not logged**. The true historical names of existing orders can't be recovered. | `vendor.js` `PUT /menu/:id`, no audit |

**Constraints that shape the design**

| Fact | Where |
|---|---|
| The developer's local server runs against Production. | `server/.env` |
| The offline sync **deletes and recreates an order's lines on every import.** | `src/sync/importer.js` (`Order`) |

**Consequence for the design:** adding columns to `Order` or `OrderItem` would break every order
query on any server whose database isn't migrated yet. Prisma reads every column, and that
includes the developer's own server against Production. So Stage 1 adds **new tables only** and
switches itself off when they are missing. The presence feature already works this way
(`isReady()` in `src/services/presence.js`).

## 3. Proposed schema (additive only)

There are two new tables and three new enums. `Order` gets two relation fields. **Relation fields
add no columns to `Order`**: the foreign keys live in the new tables. Existing tables are
unchanged at the database level.

```prisma
/// Frozen copy of what the customer saw when ordering: shop details and product names.
/// One row per order, written once (at checkout, or by the backfill) and never updated.
model OrderSnapshot {
  order_id       Int            @id
  order          Order          @relation(fields: [order_id], references: [id], onDelete: Cascade)
  /// CHECKOUT: captured when the order was placed. BACKFILL: recorded later, from the details
  /// as they were on `captured_at` (documents say so).
  source         SnapshotSource
  captured_at    DateTime       @default(now())
  schema_version Int            @default(1)
  shop_name      String
  business_code  String         // e.g. SHOP-000217, the permanent public business ID
  shop_location  String
  shop_phone     String
  /// [{ menu_item_id, name, category, kind }], one entry per order line. Keyed by
  /// menu_item_id, not OrderItem.id: the offline importer recreates OrderItem rows, and checkout
  /// already merges duplicate items into one line.
  lines          Json
}

enum SnapshotSource {
  CHECKOUT
  BACKFILL
}

/// Every change of an order's payment status, append-only. It starts a payment history that real
/// provider payments, payouts and fiscal (EBM) references can extend later.
model OrderPaymentEvent {
  id          Int             @id @default(autoincrement())
  order_id    Int
  order       Order           @relation(fields: [order_id], references: [id], onDelete: Cascade)
  kind        PaymentEventKind
  method      PaymentMethod
  amount      Int             // RWF, as on the order at that moment
  evidence    PaymentEvidence
  actor_role  Role?           // who caused it: CUSTOMER (simulated pay, cancel) or VENDOR (completion, cancel)
  occurred_at DateTime        @default(now())

  @@index([order_id, occurred_at])
}

enum PaymentEventKind {
  PAID
  REFUNDED
}

enum PaymentEvidence {
  SIMULATED            // in-app mobile-money confirmation: no money moved
  RECORDED_BY_SHOP     // cash marked as received when the shop completed the order
  PROVIDER_CONFIRMED   // reserved: a real payment provider's confirmation (not used in Stage 1)
}

// Added to model Order (relations only, no columns):
//   snapshot       OrderSnapshot?
//   payment_events OrderPaymentEvent[]
```

**Why this shape**

- **JSON for the lines.** The snapshot is a frozen record that is read whole and never queried line
  by line. JSON keeps it to one row per order, and it survives the importer recreating `OrderItem`.
- **Events instead of a `paid_at` column.**
  - An order can be paid and then refunded.
  - Real payments will add more kinds of event later.
  - An append-only log never overwrites history.
  - "Paid at" is the latest `PAID` event.
- **Evidence is required.** It is what lets every document say plainly whether money was actually
  collected (§6).
- **No tax fields.** OD-20 is open, so nothing tax-related is added now (§9).

**Migration name:** `y_order_documents_foundation`, which follows `x_presence`.

## 4. Migration strategy

**The migration is DDL only.** It creates the two enums, the two tables, the index and the
foreign keys (`ON DELETE CASCADE`, consistent with the account-deletion decision of 21 Dec 2026).
It:

- doesn't alter, update or delete any existing row or column;
- takes seconds;
- locks no existing table beyond the brief foreign-key creation.

**The backfill is a separate script**, `scripts/documents/backfill-snapshots.js`. It isn't part of
the migration, so each step can be checked and authorized on its own.

- **Default: dry run.** It prints how many orders would get a snapshot and changes nothing.
  `--apply` writes.
- **Target check:** it refuses to run unless it prints the target database and is given
  `--confirm-database=<name>` matching it. It uses the clean-environment rule, so it can't reach
  Production by accident.
- **Idempotent:** it only inserts snapshots for orders that have none. Running it twice is harmless.
- **What it writes** for each order without a snapshot:
  - `source = BACKFILL` and `captured_at = now()` written as UTC (`CURRENT_TIMESTAMP AT TIME ZONE 'UTC'`), because the column is a timestamp without time zone holding UTC, as Prisma writes it. A plain `CURRENT_TIMESTAMP` would be stored in the database session's time zone; the local test cluster (Africa/Johannesburg) showed times 2 h in the future during the Stage 1 demo, which is how this was found;
  - the shop name, location and phone as they are now;
  - `business_code` derived from the shop ID;
  - each line's current product name, category and kind.
- **What it does with payments:** it writes no payment events. Existing PAID and REFUNDED orders keep
  their status, and their documents say **"payment time not recorded"**. No date is invented.
- **Financial check:** before and after, it computes the order count, the sums of `subtotal`,
  `discount` and `total_amount`, and an md5 checksum over `id, subtotal, discount, total_amount,
  payment_status, status` of every order. It stops with an error if any of them differs. The
  backfill doesn't touch those columns, so this proves it.
- **Demo shops:** the 50 demo shops' orders are included like any other order. Nothing is deleted.

**Honesty about backfilled names.** Renames were never logged, so a backfilled snapshot holds the
names **on the day of the backfill**, not necessarily the names when the order was placed. Documents
for those orders carry one line: *"Product and shop details for this order were recorded on
23 Dec 2026, after it was placed."* Orders placed after Stage 1 is live carry no such note.

## 5. Backward compatibility (the code works with or without the tables)

`src/orders/documentData.js` (new) holds `documentsReady()`. It checks with
`to_regclass('public."OrderSnapshot"')` and `"OrderPaymentEvent"`, and caches the answer the same
way presence does.

| Situation | Checkout | Payment changes | Reading document data |
|---|---|---|---|
| Tables missing (Production before migration; old test copies; offline copies) | Works as today, no snapshot | Work as today, no event | Falls back to live names; `snapshot: null`, `paymentTimeKnown: false` |
| Tables present | Snapshot written **in the same transaction** as the order | Event written **in the same transaction** as the status change | Uses the snapshot and the events |

No existing API response changes shape in Stage 1. The order page and the vendor board look
exactly the same.

## 6. Rules built into the data layer

The document reader is `getOrderDocument(orderId, viewer)` in `src/orders/documentData.js`. It is
the only place Stage 2 documents get their data.

**Who can read what**

- A **customer** gets only their own orders. Any other order returns 404, the same as
  `ownOrder()`, so other orders' existence isn't revealed.
- A **vendor or staff member** gets only orders of their own shop, through the existing
  `businessContext` permission (`orders.view` or `orders.manage`).
- **Platform staff** are out of scope in Stage 1.

**What each reader sees**

- **Customer view:** shop name, business ID, location and phone (from the snapshot), lines, money,
  payment, order status, fulfilment, the customer's own note. No team notes.
- **Vendor view:** the same lines and money, plus the customer's **name** and the fulfilment details.
  - The customer's phone follows the existing rule: shown only while the order is active.
  - The customer's email is never shown.
  - Sales reports (Stage 3) contain no phone or email at all.

**Money and payment**

- **Money comes from the order row only** (`subtotal`, `discount`, `total_amount`, line
  `unit_price × quantity`). Nothing is recalculated, so screen, PDF and CSV can't disagree.
- **Payment wording comes from one function,** `paymentStatement(order, events)`:

| Case | Wording |
|---|---|
| PAID, evidence SIMULATED | "Mobile money (simulated): no money was moved" |
| PAID, evidence RECORDED_BY_SHOP | "Cash, recorded as received by the shop on ‹date›" |
| PAID, no event (older orders) | "Paid; payment time not recorded" |
| REFUNDED, simulated | "Refund recorded (simulated): no money was moved" |
| PENDING | "Not paid yet" (with how to pay) |

**What every document carries:** a document type (derived from status and payment, see §12), the
order reference (`ISK-…` code), a generation timestamp (Kigali time) and the status.

## 7. Files affected

**Backend**

| File | Change |
|---|---|
| `prisma/schema.prisma` | The two models, three enums and two `Order` relation fields (§3) |
| `prisma/migrations/y_order_documents_foundation/migration.sql` | New, DDL only |
| `src/orders/documentData.js` | **New.** `documentsReady()`, `buildSnapshot(tx, order, vendor, items)`, `recordPaymentEvent(tx, …)`, `paymentStatement()`, `getOrderDocument()` |
| `src/routes/customer.js` | `POST /orders`: write the snapshot inside the existing transaction. `POST /orders/:id/pay`: move into a transaction and add a `PAID/SIMULATED` event. `POST /orders/:id/cancel`: add a `REFUNDED` event when the order was paid. |
| `src/routes/vendor.js` | Status route: wrap the conditional update and the event in one transaction. COMPLETED + CASH adds `PAID/RECORDED_BY_SHOP`; CANCELLED on a paid order adds `REFUNDED`. |
| `scripts/documents/backfill-snapshots.js` | **New** (§4) |
| `src/sync/*` | **Unchanged in Stage 1.** Offline copies have no snapshots and use the live-name fallback. Adding snapshots to sync packages is a later stage, because it changes the signed package schema. |
| `src/platform/accounts/deleteService.js` | No code change. Cascades remove snapshots and events with their orders. **Test only.** |

**Frontend:** no changes in Stage 1.

## 8. Testing (on the test database only)

**Where tests run**

- A fresh clone `platform_test_documents` of `isokohub_local_test_utf8` on 127.0.0.1:55432.
- Migrations `v`, `w`, `x`, then `y`, applied to the clone only, using the existing recipe.
- Every process gets a clean environment, and each run checks that the `Database:` line says
  127.0.0.1.
- **Production is never touched.**

**Unit tests** (no database)

- `paymentStatement()` for every row of the table in §6.
- Snapshot building: lines keyed by item, current names and business code.
- The access rules of `getOrderDocument()`.

**API tests** (on the clone)

1. Checkout writes a CHECKOUT snapshot. Renaming the product and the shop afterwards doesn't change
   it.
2. Simulated pay writes `PAID/SIMULATED`. Completing a cash order writes `PAID/RECORDED_BY_SHOP`.
   Cancelling a paid order (shop or customer) writes `REFUNDED`. Unpaid cancellations write
   nothing.
3. A conflict (409) writes neither the status change nor the event, because they share one
   transaction.
4. A customer can't read another customer's order document, and a vendor can't read another shop's
   (404).
5. The vendor view never contains the customer's email. The phone disappears once the order is
   finished.
6. **Degrade test:** on a clone *without* migration `y`, checkout, pay, complete and cancel all
   still work, and the document data falls back with `snapshot: null`.
7. Deleting an account removes its orders' snapshots and events (cascade).

**Backfill tests** (on the clone)

- A dry run writes nothing.
- `--apply` fills every order. A second `--apply` adds nothing.
- The financial checksum before and after is identical.
- Demo-shop orders are included.
- The script refuses a non-loopback or wrongly named database.

**Regression:** the existing platform suites still pass on the clone. Results are compared against a
baseline run before the change.

**Not tested in Stage 1:** real payments (none exist), sync packages, and the visible documents.

## 9. EBM / VSDC investigation (future, compliance decision still open)

**What public sources say.** Re-check every point below with RRA and a tax adviser.

- **The legal requirement.** RRA requires invoices from taxpayers carrying out taxable activities
  to be issued through the Electronic Billing Machine system (EBM). Penalties for VAT-registered
  sellers who don't use it can be large. Sources disagree on scope and dates:
  - VAT-registered businesses since about 2013;
  - according to secondary sources, all taxpayers since 2020/2021, with a newer legal framework
    in 2023.
- **How software integrates.**
  - Third-party invoicing software integrates through a **VSDC** (Virtual Sales Data Controller):
    a REST/JSON API, with a sandbox (`sdcsandbox.rra.gov.rw`) and production endpoints.
  - **Each taxpayer** applies for the VSDC/EBM service under **their own TIN**, through MyRRA.
  - The software must be **certified by RRA.** Requests go to RRA's certification address, with
    the VSDC technical specification as the reference.
- **Low-volume options.** RRA offers EBM methods for small businesses, such as EBM Mobile and
  Online EBM.
- **Marketplaces.** None of the sources explains how EBM applies to a marketplace that takes orders
  on behalf of many sellers. This is exactly the question for professional advice.

**What this means for IsokoHub (proposals, not decisions)**

- **The seller is the issuer.** An official invoice for a sale belongs to the vendor's TIN. IsokoHub
  must never issue one in its own name for a vendor's sale.
- **Possible future routes:**
  - **(a)** each vendor keeps issuing EBM invoices with their own tools, and IsokoHub records the
    EBM invoice reference on the order;
  - **(b)** IsokoHub becomes RRA-certified software that sends a vendor's sales to *that vendor's*
    VSDC, with the vendor's mandate;
  - **(c)** IsokoHub partners with an already certified provider.
  - Route (a) needs no certification and fits small vendors first.
- **Data later, not now.**
  - A per-vendor tax profile: status unknown / not registered / VAT-registered; TIN; chosen EBM
    method.
  - An `OrderFiscalDocument` table holding the official reference, kept apart from IsokoHub's own
    documents.
- **Stage 1 stays compatible:** the payment-event log and the snapshots already give a fiscal
  integration the data it would need.

**Questions for the tax adviser**

1. In a marketplace sale, who must issue the EBM invoice? Does IsokoHub itself need EBM for any
   commission it charges in future?
2. May IsokoHub's documents be called "receipts" alongside a vendor's EBM invoice, and what wording
   must they carry?
3. How do the rules differ for vendors who are not VAT-registered, or are below thresholds?
4. Is route (b) or (c) acceptable, and what mandate is needed from each vendor?

**Sources**

- [RRA — VSDC specification v1.0.5](https://www.rra.gov.rw/fileadmin/user_upload/VSDC_SPECIFICATION_DOCUMENT_v1.0.5_okay.pdf)
- [RRA — VSDC specification v1.0.4 (2022)](https://www.rra.gov.rw/fileadmin/user_upload/vsdc_specification_document_v1.0.4__2022.pdf)
- [MyRRA — VSDC service and certification information](https://myrra.rra.gov.rw/main/signup/indexLearnMore)
- [RRA — EBM general obligation](https://www.rra.gov.rw/fileadmin/user_upload/electronic_billing_machine_general_obligation.pdf)
- [LookupTax — EBM, the electronic invoicing system and VSDC](https://www.lookuptax.com/docs/einvoicing/ebm-electronic-invoicing-system-rwanda)
- [VATupdate — Rwanda e-invoicing country booklet](https://www.vatupdate.com/2026/10/14/rwanda-e-invoicing-e-reporting-country-booklet/)
- [DDD Invoices — e-invoicing in Rwanda](https://dddinvoices.com/learn/e-invoicing-in-rwanda)

The secondary sources disagree on dates and versions. Treat them as leads, not as advice.

## 10. Deployment sequence (each production step needs your explicit authorization)

**On the test database**

1. Implement on a branch. Run every test in §8 on the clone. Report the results, with the baseline
   comparison.

**Before Production**

2. **Check Production's migration state (read-only)** with `prisma migrate status`. The code needs
   `v`, `w` and `x` to be applied already. If any is missing, that is a separate decision.
   *Needs your authorization: it connects to Production.*
3. **Back up Production.**
   - Create a Neon branch (an instant copy) of Production.
   - Take a `pg_dump` of `Order`, `OrderItem`, `Vendor` and `MenuItem` into `_backups/`.
   - Record the financial checksum (§4).
   - *Needs your authorization.*

**On Production**

4. **Apply migration `y` to Production** (`prisma migrate deploy`, DDL only), then verify that the
   tables exist. *Needs your authorization.*
5. **Commit, push and deploy the code to Render.** The new code captures snapshots and events for new
   orders from this moment. *Needs your authorization.* (Deploying before step 4 would also be
   safe, because the code switches itself off without the tables.)
6. **Run the backfill on Production.**
   - First the dry run, with its counts reported to you.
   - Then `--apply` after your authorization.
   - Then the checksum verification.
7. **Smoke test.** A test order, using the test customer, on Olivier's Shop. Check its snapshot and
   events, then cancel it.

## 11. Rollback and recovery

- **Code only:** revert the deploy. The tables stay and are simply unused. Nothing breaks.
- **Database:**
  - A `down.sql` sits next to the migration: drop `OrderPaymentEvent` and `OrderSnapshot`, then the
    three enums.
  - Only Stage 1 data is lost (snapshots and events). Orders, items, money and statuses are never
    touched.
  - The code keeps working, because it falls back automatically.
  - Then mark the migration rolled back with `prisma migrate resolve --rolled-back
    y_order_documents_foundation`.
- **Bad backfill:** `DELETE FROM "OrderSnapshot" WHERE source = 'BACKFILL'`, then re-run.
  Checkout snapshots are kept.
- **Disaster:** restore from the step-3 Neon branch, or from the dumps.

## 12. After Stage 1 (for orientation only)

- **Stage 2 — documents.**
  - A shared document layout: screen, A4 print and browser PDF.
  - The customer Order Summary, Payment Receipt, Cancellation Notice and Refund Confirmation.
  - The Vendor Order Slip (the F-11 drawer's "Print").
  - Every document shows type, order reference, generation date and status, from
    `getOrderDocument()`.
- **Stage 3 — the Vendor Sales Report** on screen, PDF and the approved CSVs (F-24, PD-17, O-6).
  Each figure has one definition, simulated payments are never counted as collected, and there is
  no customer phone or email.
- **Later:**
  - snapshots in offline sync packages;
  - emailed receipts and server-made PDFs;
  - real payment providers (`PROVIDER_CONFIRMED`) and payout statements;
  - EBM integration once OD-20 is decided.
