# Marketplace, orders, payments and refunds

| | |
|---|---|
| **Status** | Target workflows (Proposed unless marked), 2026-12-09 |
| **Template** | As in [customer-workflows.md](customer-workflows.md) |
| **Rules** | [business-rules.md](../requirements/business-rules.md) §6–§10 |

This is the **single source** for the order lifecycle, payment states and refund states. Other documents link here.

**What CampusBite does today** is in [../assessment/existing-workflows.md §4](../assessment/existing-workflows.md#4-ordering-and-financial-workflow): single-vendor orders, pickup slots, kitchen statuses, and customer self-confirmed payment.

## 1. Overview

```
 Cart (server-side, multi-business)
   │ checkout (idempotent)
   ▼
 Checkout ──1..n──▶ Order (one per business) ──1..n──▶ OrderItem (snapshots)
   │                    │
   │ payment (OD-04:    ├──▶ Fulfilment (pickup | delivery [OD-05])
   │ per checkout or    │
   │ per order)         └──▶ Refund(s)
   ▼
 PaymentTransaction(s) ◀── provider webhook + verification
```

## 2. Workflows

### WF-ORD-01 Manage cart

- **Actors:** visitor or customer.
- **Main steps:** add a variant and quantity; change quantity; remove. The cart is grouped by business, with subtotals.
- **Alternatives:** a visitor's cart is kept locally and merged on sign-in (BR-CHK-02).
- **Failures:** variant unavailable or out of stock; business paused or suspended; quantity over the limit.
- **Data:** `Cart`, `CartItem`.
- **AC:**
  - Items from several businesses coexist (BR-CHK-01).
  - Prices shown are current but aren't final until checkout.

### WF-ORD-02 Checkout

- **Actors:** customer.
- **Preconditions:** `ACTIVE`, verified account; cart not empty; current Terms accepted where the policy requires it for purchasing (BR-LEG-01, OD-24). If not, the customer is asked to accept before confirming.
- **Main steps:**
  1. For each business group, choose fulfilment from its options (pickup location and time if required; delivery when enabled) and apply that business's promotion code.
  2. The server revalidates everything (BR-CHK-03) and shows changes.
  3. The customer confirms, sending an idempotency key.
  4. In **one transaction**:
     - reserve stock (BR-INV-02)
     - claim promotion uses (BR-REV-07)
     - create the `Checkout` and one `Order` per business, in `PENDING_PAYMENT` (or `PLACED` for an approved pay-at-fulfilment arrangement, OD-16)
     - snapshot the lines (BR-ORD-06)
  5. Start payment (WF-ORD-03).
- **Alternatives:** checkout of one business group only, leaving the others in the cart.
- **Failures:**
  - A price or stock change → re-confirm.
  - A reservation conflict → "no longer available".
  - Business closed → remove its group or wait.
  - A duplicate submission returns the original checkout (BR-CHK-07).
- **Events:** `checkout.created`, `order.created` (per business; not yet visible to the business while `PENDING_PAYMENT`, Proposed).
- **Final state:** orders awaiting payment, with stock reserved.
- **AC:**
  - Concurrent checkouts never oversell.
  - Totals are computed only on the server.
  - One order per business.

### WF-ORD-03 Pay

- **Actors:** customer; payment provider.
- **Main steps:**
  1. The server creates a `PaymentTransaction` (`INITIATED`) with the provider adapter. The scope is the checkout or each order, per OD-04.
  2. The customer completes payment with the provider (for example a mobile-money prompt).
  3. The provider sends a webhook. The server authenticates it, queries the provider to confirm, checks amount and currency, and marks the transaction `SUCCEEDED`.
  4. Orders move `PENDING_PAYMENT → PLACED`; reservations are committed as stock decrements (BR-INV-03).
  5. The business is notified (WF-ORD-04).
- **Alternatives:**
  - The customer retries after a failure (new transaction).
  - Pay-at-fulfilment arrangement (OD-16).
  - Sandbox adapter in non-production (BR-PAY-10).
- **Failures:**
  - Failed or cancelled payment → `FAILED`; the customer can retry until the reservation expires.
  - No callback → a status-polling job.
  - Amount mismatch → `REVIEW_REQUIRED` (BR-PAY-03).
  - Payment confirmed after expiry → refund (business-rules §14).
- **Data:** `PaymentTransaction`, `PaymentEvent` (raw, verified webhook log), `Order`.
- **Notifications:** payment receipt; business new-order alert.
- **AC:**
  - **No client request can mark anything paid** (BR-PAY-01).
  - A replayed webhook changes nothing (BR-PAY-02).
  - The UI reflects the confirmed state only.

### WF-ORD-04 Business receives and confirms an order

- **Actors:** member with `orders.view` / `orders.process`.
- **Main steps:** a new `PLACED` order appears live (SSE, plus a notification for absent members); the member reviews it and **confirms** (`CONFIRMED`) or **cancels** with a reason (WF-ORD-06).
- **Failures:**
  - Confirmation timeout → auto-cancel and refund (BR-ORD-11).
  - Concurrent change → 409 (BR-ORD-02).
- **AC:**
  - Only members of that business, with permission, see the order.
  - Customer contact is visible only while the order is active (BR-ORD-07).

### WF-ORD-05 Fulfil an order

- **Main steps:**
  - **Pickup:** `CONFIRMED → IN_PROGRESS → READY_FOR_PICKUP` (customer notified) → the customer collects and the business marks `COMPLETED`. Optional verification: a pickup code shown by the customer.
  - **Delivery** (OD-05): `IN_PROGRESS → OUT_FOR_DELIVERY → COMPLETED`.
  - **Service:** `CONFIRMED → IN_PROGRESS → COMPLETED` once the service is delivered.
- **Failures:**
  - Completing while unpaid is refused (BR-ORD-05).
  - Customer doesn't collect within the business's configured time → the business may cancel under policy (OD-07).
- **AC:** timestamps are recorded per status (`OrderStatusHistory`).

### WF-ORD-06 Cancel an order

| Who | When | Result |
|---|---|---|
| Customer | `PENDING_PAYMENT` | Cancel; release reservation and promotion |
| Customer | `PLACED` | Cancel; release; full refund if paid (BR-ORD-03) |
| Customer | `CONFIRMED` and later | **Request** cancellation → business decides under policy (OD-07) |
| Business (`orders.cancel`) | before `COMPLETED` | Reason required; release or restock; refund paid amount (BR-ORD-04) |
| Platform (`platform.orders.intervene`) | any non-final state | Reason required; same effects (BR-ORD-10) |
| System | payment expiry or confirmation timeout | Automatic, with a reason code |

Refund outcomes in this table are the **proposed** policy; the actual entitlements and obligations are OD-07.

AC: promotion uses are released on every pre-fulfilment cancellation, whoever cancels (BR-REV-07).

### WF-ORD-07 Refund

- **Actors:** customer (request), business member (`refunds.initiate`), platform (`platform.refunds.approve`), provider.
- **Main steps:**
  1. A refund request is created: amount (full or partial), reason, linked order or case.
  2. Approval per policy (OD-07). Proposed: automatic for pre-confirmation cancellations; business or platform approval otherwise.
  3. Executed through the provider adapter → `PROCESSING`.
  4. The provider confirms → `SUCCEEDED`; the order's payment summary is updated.
- **Failures:** the provider rejects it → `FAILED` → platform finance queue (BR-PAY-08); amount over the refundable balance is refused (BR-PAY-06).
- **AC:**
  - "Refunded" is shown to the customer only after provider confirmation.
  - *CB: replaces the status-only refund (TL-02).*

### WF-ORD-08 Payouts and commission

**Open: OD-04.** Not specified until decided. The architecture reserves a `Settlement` / `Payout` area ([database-design §6](../architecture/database-design.md#6-payments-refunds-and-payouts)).

## 3. Order lifecycle

```
                 ┌──────────── system: payment expired ────────────┐
                 │                                                  ▼
 PENDING_PAYMENT ──paid──▶ PLACED ──business──▶ CONFIRMED ──▶ IN_PROGRESS ──┬──▶ READY_FOR_PICKUP ──┐
        │                    │                     │               │       └──▶ OUT_FOR_DELIVERY ──┤
        │                    │                     │               │            (OD-05)            ▼
        └─ customer ─────────┴── customer/business/platform/system ─┴───────────────────▶ CANCELLED   COMPLETED
```

| State | Meaning | Final |
|---|---|---|
| `PENDING_PAYMENT` | Created at checkout; stock reserved; not shown to the business | no |
| `PLACED` | Paid, or a pay-at-fulfilment arrangement; awaiting business confirmation | no |
| `CONFIRMED` | Business accepted | no |
| `IN_PROGRESS` | Being prepared or performed | no |
| `READY_FOR_PICKUP` | Waiting for the customer | no |
| `OUT_FOR_DELIVERY` | Delivery only (OD-05) | no |
| `COMPLETED` | Fulfilled and paid | yes |
| `CANCELLED` | With reason code and actor | yes |

**Allowed transitions.** This table is authoritative (BR-ORD-01); any other transition is refused.

| From | To | By |
|---|---|---|
| `PENDING_PAYMENT` | `PLACED` | System, on verified payment (or an approved pay-at-fulfilment arrangement, OD-16) |
| `PENDING_PAYMENT` | `CANCELLED` | Customer; system on payment expiry |
| `PLACED` | `CONFIRMED` | Business (`orders.process`) |
| `PLACED` | `CANCELLED` | Customer; business; platform; system on confirmation timeout |
| `CONFIRMED` | `IN_PROGRESS` | Business |
| `IN_PROGRESS` | `READY_FOR_PICKUP` | Business (pickup) |
| `IN_PROGRESS` | `OUT_FOR_DELIVERY` | Business (delivery, OD-05) |
| `IN_PROGRESS` | `COMPLETED` | Business, for **service** listings with no hand-over step |
| `READY_FOR_PICKUP`, `OUT_FOR_DELIVERY` | `COMPLETED` | Business |
| `CONFIRMED`, `IN_PROGRESS`, `READY_FOR_PICKUP`, `OUT_FOR_DELIVERY` | `CANCELLED` | Business (`orders.cancel`), including an approved customer cancellation request; platform |

Every move into `COMPLETED` also requires the order to be paid (BR-ORD-05).

**Mapping from CampusBite:**

| CampusBite | IsokoHub |
|---|---|
| `SUBMITTED` | `PLACED` |
| `ACCEPTED` | `CONFIRMED` |
| `PREPARING` | `IN_PROGRESS` |
| `READY` | `READY_FOR_PICKUP` |
| `COMPLETED` | `COMPLETED` |
| `CANCELLED` | `CANCELLED` |

## 4. Payment transaction states

| State | Meaning |
|---|---|
| `INITIATED` | Created; request sent to the provider |
| `PENDING` | Provider awaiting the customer |
| `SUCCEEDED` | Verified by the provider (webhook plus query) |
| `FAILED` / `CANCELLED` / `EXPIRED` | Not paid |
| `REVIEW_REQUIRED` | Mismatch or anomaly; platform finance decides |

An order's **payment summary** is derived from these records. Any stored copy is a cache that only the payment service updates: `UNPAID`, `PAID`, `PARTIALLY_REFUNDED`, `REFUNDED`.

## 5. Refund states

`REQUESTED → APPROVED → PROCESSING → SUCCEEDED`, plus `REJECTED` (with a reason) and `FAILED` (into the finance queue).

Four separate layers, so the eventual policy can change without remodelling:

| Layer | What it is | Status |
|---|---|---|
| Refund record | The `Refund` entity and states above | Proposed design |
| Sandbox execution | The test adapter completes refunds in non-production (P6) | Testing mechanism only; implies no entitlement |
| Real provider refund | Executed and confirmed by the chosen provider (P7) | Needs OD-03 |
| Refund policy | Who is entitled, who approves, limits, who bears fees | **Open: OD-07** |

## 6. Events

These events drive notifications, live updates, search indexing and audit:

| Area | Events |
|---|---|
| Checkout and orders | `checkout.created`, `order.created`, `order.placed`, `order.status_changed`, `order.cancelled` |
| Payments | `payment.succeeded`, `payment.failed` |
| Refunds | `refund.requested`, `refund.succeeded`, `refund.failed` |
| Inventory | `inventory.low` (Proposed) |

They are written to an outbox in the same transaction as the state change ([system-architecture §5](../architecture/system-architecture.md#5-events-jobs-and-realtime)).
