# Proposal: shops without fixed hours or pickup

Status: **proposal only, nothing implemented or migrated.** Requires the Platform Owner's approval before any work.

## 1. The problem

Every shop must have opening hours, a "time to get an order ready" and "orders per pickup slot". The database requires them, with defaults of 07:00–20:00, 15 minutes and 8 per slot. That fits restaurants and shops where customers collect orders. It doesn't fit:

- service businesses (tailoring, welding, repairs, cleaning) that agree a time with each customer;
- made-to-order work that takes days, not minutes;
- businesses with no counter to collect from.

Today these fields are optional in the shop form. A field left empty keeps the default, so such a business still appears "closed" outside 07:00–20:00, and customers must still choose a pickup time within those hours.

## 2. Where the values are used today

| Use | File | What it does |
|---|---|---|
| Columns | `server/prisma/schema.prisma` | `Vendor.opens_at`, `closes_at` (text, NOT NULL), `prep_minutes`, `slot_capacity` (int, NOT NULL), all with defaults. `Order.pickup_time` is a **required** timestamp. |
| Placing an order | `server/src/routes/customer.js` (≈ lines 51–135) | Requires `pickup_time`. It must be at least `prep_minutes` from now and between `opens_at` and `closes_at`. The slot must hold fewer than `slot_capacity` orders. |
| Pickup slots | `GET /vendors/:id/slots` (`server/src/routes/catalog.js`) | Builds the 10-minute slots from the hours, preparation time and capacity. |
| "Open now" | `client/src/lib/format.js` `withinHours`, `server/src/platform/reports/directory.js` `openNow` | The shop is open when `is_open` is on **and** the clock is within the hours. |
| Shop pages and cards | `ShopView`, `ShopCard`, `ShopsView`, `HomeView`, `ProductView`, `SearchView` | Show "Open · until 20:00", "Closed · opens 07:00", "Ready in 15–25 min", and sort by preparation time. |
| Checkout | `client/src/views/shop/CheckoutView.vue`, `components/shop/PickupSlots.vue`, `stores/cart.js` | The customer must choose a pickup slot. |
| Vendor dashboard | `server/src/routes/vendor.js` (stats) | Groups orders by pickup hour. |
| Admin Portal | `platform/vendors/service.js`, `platform/reports/directory.js` | Shows hours and preparation time. |
| Offline sync | `server/src/sync/entities.js` | Copies `opens_at`, `closes_at`, `prep_minutes` and `slot_capacity` between Production and Offline. |

## 3. Proposed design

### 3.1 Database (one additive migration)

```sql
-- Hours: NULL = "no fixed hours" (open whenever the shop switches orders on).
ALTER TABLE "Vendor" ALTER COLUMN "opens_at"  DROP NOT NULL;
ALTER TABLE "Vendor" ALTER COLUMN "closes_at" DROP NOT NULL;
-- Collection: how customers receive the order.
CREATE TYPE "FulfilmentMode" AS ENUM ('PICKUP_SLOT', 'ARRANGE_WITH_SHOP');
ALTER TABLE "Vendor" ADD COLUMN "fulfilment_mode" "FulfilmentMode" NOT NULL DEFAULT 'PICKUP_SLOT';
-- The order's pickup time becomes optional (only for ARRANGE_WITH_SHOP orders).
ALTER TABLE "Order" ALTER COLUMN "pickup_time" DROP NOT NULL;
-- Hours go together.
ALTER TABLE "Vendor" ADD CONSTRAINT "Vendor_hours_pair"
  CHECK (("opens_at" IS NULL) = ("closes_at" IS NULL)) NOT VALID;
ALTER TABLE "Vendor" VALIDATE CONSTRAINT "Vendor_hours_pair";
```

- `prep_minutes` and `slot_capacity` stay NOT NULL. They're simply ignored when `fulfilment_mode = ARRANGE_WITH_SHOP`, so no existing value is lost.
- Every existing shop keeps its hours and `PICKUP_SLOT`, so nothing changes for them.

### 3.2 Behaviour

| | PICKUP_SLOT with hours (today) | PICKUP_SLOT, no fixed hours | ARRANGE_WITH_SHOP |
|---|---|---|---|
| "Open now" | orders on **and** within hours | orders on | orders on |
| Checkout | choose a slot | choose a slot (any time from preparation time onwards) | no slot; the customer may add a preferred time in the note |
| Server order check | as today | no hours check | no `pickup_time`, no slot capacity check |
| Shop page | "Open · until 20:00" | "Taking orders" | "Taking orders · time arranged with the shop" |
| Vendor board | sorted by pickup time | same | orders without a time listed first, by creation time |

### 3.3 Code changes (estimate)

- **Server:**
  - `customer.js` order creation: branch on `fulfilment_mode` and on null hours.
  - Slots endpoint: return `{ mode: "ARRANGE_WITH_SHOP" }` instead of slots.
  - `directory.js` `openNow`: null hours means "open when `is_open`".
  - Vendor stats: skip orders without `pickup_time` in the by-hour chart.
  - Order serializers and realtime payload (`realtime.js`): `pickup_time` may be null.
  - Notifications and emails that print the pickup time: "time arranged with the shop".
- **Client:**
  - `withinHours`: null hours = always.
  - ShopForm: a "How do customers get their order?" choice, and a "No fixed hours" switch.
  - Checkout: no slot step for ARRANGE_WITH_SHOP.
  - Order cards and pages: show "Time arranged with the shop".
- **Offline sync:**
  - add `fulfilment_mode` to the Vendor field lists in `sync/entities.js`;
  - allow null `opens_at`, `closes_at` and `pickup_time` in the importer and submission validation;
  - the Offline database needs the same migration (`db:offline:deploy`).
- **Tests:** order creation (all three modes), slots, "open now", the sync round trip of a Vendor with null hours, and an order with null `pickup_time`.

## 4. Backward compatibility and risks

- **Existing data:** unchanged. All shops stay `PICKUP_SLOT` with their current hours, and every existing order keeps its `pickup_time`.
- **Old app code against the new database:** dropping NOT NULL and adding a defaulted column doesn't break it, as long as no shop actually uses the new options. Rollout order: migrate first, deploy second, then allow shops to choose.
- **New app code against an old database:** **breaks.** Prisma would select `fulfilment_mode`, which doesn't exist. Production and Offline must be migrated before deploying.
- **Sync between versions:** an Offline workspace on the old code would reject a Vendor with null hours, or an order without `pickup_time`. Both sides must be upgraded before any shop switches mode.
- **Reports and analytics** that assume every order has a `pickup_time` must handle null. I found the vendor by-hour chart; the rest need checking during implementation.
- **Rollback:**
  - re-add NOT NULL only after filling nulls back with the old defaults;
  - drop `fulfilment_mode` and its type.
  - Orders created without a pickup time would need a placeholder value. That's a reason to roll out to a few shops first.

## 5. Decisions needed

1. Approve the two modes (PICKUP_SLOT / ARRANGE_WITH_SHOP) and "no fixed hours".
2. Should ARRANGE_WITH_SHOP orders also need the shop to confirm a time? (That's a new order step, not in this estimate.)
3. Approve applying the migration first to Testing, then to Offline and Production, with a backup beforehand (`npm run db:backup`).
