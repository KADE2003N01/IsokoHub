# Database assessment

Part of the IsokoHub existing-system assessment, December 2026. The status labels are defined in [current-architecture.md](current-architecture.md#how-to-read-the-status-labels).

**Sources:**
- `server/prisma/schema.prisma` (217 lines)
- `server/prisma/migrations/0_init/migration.sql`
- `server/prisma/migrations/1_auth_email_google/migration.sql`
- the seed scripts and the route files that query each model

**No database was connected to.** The contents and migration state of the shared Neon database are **not known** from this assessment.

This document assesses what exists. It does **not** design the target schema; that belongs to the architecture stage.

## 1. Model inventory and classification

Classification key:
- **Reuse:** keep, with at most small additive changes.
- **Generalise:** keep the concept, but its shape is CampusBite-specific.
- **Replace:** the concept doesn't fit IsokoHub and will need a different model.
- **New model required:** listed in section 6.

| Model | Purpose today | Key fields | Classification | Reason |
|---|---|---|---|---|
| `User` | Every person: customer or vendor owner | `email` (unique), `password_hash?`, `role` (`STUDENT`/`VENDOR`), `email_verified_at`, `google_id` (unique), `token_version`, `phone` | **Reuse**, with the role concept **Replace**d | The identity and credential fields are sound and tested by `auth-test.js` (not run here). The single `role` column can't express platform administrators, the owner, business employees, or one person who is both customer and employee. |
| `AuthToken` | Hashed one-time email codes | `purpose`, `token_hash`, `expires_at`, `used_at`, `attempts` | **Reuse** | Generic. Needs only a cleanup policy (rows are never purged). |
| `Vendor` | One shop, owned by one user | `user_id` (**unique**), `shop_name`, `cuisine`, `location`, `phone`, `is_open`, `opens_at`/`closes_at`, `prep_minutes`, `slot_capacity`, `rating_avg`/`rating_count`, images | **Generalise** (likely split) | It mixes three things: business identity (name, contact, images), food-stall operations (cuisine, prep time, slot capacity, one daily hours window) and ownership (`user_id`, unique). IsokoHub needs approval state, owner or representative, staff membership, and category-neutral attributes. |
| `MenuItem` | Food item on a shop's menu | `vendor_id`, `name`, `price` (Int), `category` (free text), `image_url`, `is_available`, `is_archived` | **Replace** with a catalogue structure | One price, one image, no stock, no variants or attributes, no product/service distinction, free-text category. The archive pattern (`is_archived`) is worth carrying forward. |
| `Order` | One customer's pickup order at one vendor | `code` (unique, `CB-`), `student_id`, `vendor_id`, `status`, `pickup_time`, `subtotal`/`discount`/`total_amount`, `promo_code`, `payment_method`/`payment_status`/`payment_phone`, `cancel_reason`/`cancelled_by`, `checkout_seconds`, `ease_rating`, timestamps | **Generalise** | The single-vendor order with a price snapshot is a good base for vendor-specific orders. But payment is embedded in the order, fulfilment is fixed to pickup, the statuses are kitchen-specific, and there are academic fields (`checkout_seconds`, `ease_rating`). |
| `OrderItem` | Order line with a price snapshot | `order_id`, `menu_item_id`, `quantity`, `unit_price`, `subtotal` | **Generalise** | The snapshot pattern is right. It points to `MenuItem` and stores no name or variant snapshot: the item **name** is read live from `MenuItem` (`routes/student.js:19`, `routes/vendor.js:201`), so renaming an item rewrites history. |
| `Review` | One rating per completed order | `order_id` (unique), `user_id`, `vendor_id`, `rating`, `comment`, `vendor_reply` | **Reuse**, with additions | It reviews the shop through the order. Item- or service-level reviews and moderation/report status would need additions. |
| `ReviewPhoto` | Review images | `review_id`, `url` | **Generalise** | Should become part of a shared media/file concept (storage-agnostic). |
| `Promo` | Per-vendor percentage code | `vendor_id`+`code` (unique), `percent_off`, `min_order`, `max_uses`, `used_count`, `expires_at`, `is_active` | **Reuse**, with additions | Works per vendor. Platform-funded or fixed-amount promotions would need extending (**Decision**). |
| `Favorite` | Customer saves a shop | `(user_id, vendor_id)` primary key | **Reuse** | Could later extend to listings. |

| Enum | Values | Classification |
|---|---|---|
| `Role` | `STUDENT`, `VENDOR` | **Replace.** Also reused as `Order.cancelled_by`. |
| `AuthTokenPurpose` | `VERIFY_EMAIL`, `RESET_PASSWORD` | **Reuse.** Additive (for example staff invitations). |
| `OrderStatus` | `SUBMITTED` … `COMPLETED`, `CANCELLED` | **Generalise.** Kitchen-oriented. |
| `PaymentMethod` | `MOMO`, `AIRTEL`, `CASH` | **Decision.** Depends on the payment provider. |
| `PaymentStatus` | `PENDING`, `PAID`, `REFUNDED` | **Replace.** Needs real transaction and refund records; no partial refunds. |

## 2. Relationships

```
User 1─0..1 Vendor 1─* MenuItem 1─* OrderItem *─1 Order *─1 User (student_id)
 │            │                                      │ 1
 │            ├─* Order (vendor_id)                   └─0..1 Review 1─* ReviewPhoto
 │            ├─* Review, Promo, Favorite
 ├─* Review, Favorite, AuthToken
```

There are no many-to-many relations, apart from `Favorite`, which acts as a join table. There are also no self-relations and no polymorphic references.

## 3. Constraints and indexes (Source: `0_init/migration.sql:159-183`, `1_auth_email_google/migration.sql:28-34`)

**Unique:**
- `User.email` (application-normalised to lower case), `User.google_id`
- `Vendor.user_id` (**this is what enforces one shop per user**)
- `Order.code`, `Review.order_id`, `Promo(vendor_id, code)`
- Primary key `Favorite(user_id, vendor_id)`

**Indexed:**
- `MenuItem.vendor_id`
- `Order(vendor_id, status)`, `Order.student_id`
- `Review.vendor_id`
- `AuthToken(user_id, purpose, created_at)`, `AuthToken.token_hash`

**Not indexed but queried:**
- `Order.pickup_time` (slot load, `utils/helpers.js:105`, and the slots endpoint)
- `Order.created_at` (stats, sold counts)
- `MenuItem.name`/`description`/`category` (`ILIKE` search)
- `OrderItem.menu_item_id` (`groupBy`)
- `ReviewPhoto.review_id`

PostgreSQL doesn't index foreign keys automatically.

**Not enforced by the database (application-only):**
- Non-negative or positive amounts and quantities
- Rating range 1–5
- `HH:MM` format
- `opens_at < closes_at`
- `total_amount = subtotal - discount`
- Order and review consistency: `Review.vendor_id` and `user_id` are copies of the order's values, and nothing ties them together

## 4. Deletion behaviour

Source: `0_init/migration.sql:186-222`, `1_auth_email_google/migration.sql:37`.

| Foreign key | On delete |
|---|---|
| `Vendor.user_id → User` | CASCADE |
| `MenuItem.vendor_id → Vendor` | CASCADE |
| `Order.student_id → User` | **RESTRICT** |
| `Order.vendor_id → Vendor` | **RESTRICT** |
| `OrderItem.order_id → Order` | CASCADE |
| `OrderItem.menu_item_id → MenuItem` | **RESTRICT** |
| `Review.order_id / user_id / vendor_id` | CASCADE |
| `ReviewPhoto.review_id`, `Promo.vendor_id`, `Favorite.*`, `AuthToken.user_id` | CASCADE |

**What this means in practice (Source; confirming needs runtime testing):**
- A user with **any** order can't be deleted. A vendor owner whose shop has orders can't be deleted, because the cascade reaches `Vendor`, which `Order` restricts.
- A menu item that appears in any order can't be deleted. The application archives instead (`routes/vendor.js:180-189`).
- Deleting an `Order` would also delete its `Review`. Nothing in the code deletes orders.
- No code deletes or anonymises users at all. Account deletion, suspension and data-retention rules are **missing** and need a policy (**Decision**).

## 5. Historical order dependencies

These matter for any migration of existing data:

- **Order history reads live catalogue data.** `OrderItem` stores the price but not the name. Order views include `menu_item.name` and `image_url` (`routes/student.js:19`, `routes/vendor.js:201`, review serialisation in `utils/format.js`). Replacing `MenuItem` therefore requires carrying a name snapshot, or keeping old rows readable.
- **Statistics depend on these exact fields:** `OrderItem.menu_item_id` and `Order.status`/`created_at`/`total_amount`/`accepted_at`/`ready_at`/`pickup_time`:
  - vendor stats (`routes/vendor.js:297-386`)
  - menu sold counts (`routes/vendor.js:120-139`, `routes/catalog.js` `soldCounts`)
  - popular items (`catalog.js:255`)
  - promo usage (`vendor.js:433-449`)
- **Promo usage is linked by text.** `Order.promo_code` is a string matched to `Promo.code`; there is no foreign key. Renaming or deleting a promo would orphan its usage figures.
- `Vendor.rating_avg` and `rating_count` are **stored copies** that `recomputeRating` keeps in step (`utils/helpers.js:27`). Any change to reviews must keep them updated.

## 6. Food-specific and CampusBite-specific fields

| Field | Used by |
|---|---|
| `Vendor.cuisine` | catalogue filter and search (`catalog.js:51-56`), `ShopForm` hard-coded `CUISINES`, `ShopCard`, `HomeView`, `ShopView`, `VendorLayout` |
| `Vendor.prep_minutes` | order validation (`student.js:63`), slot generation, `SearchView`/`HomeView` sorting, `ShopCard`, `OverviewView`, cart snapshot |
| `Vendor.slot_capacity`, `Order.pickup_time` | `helpers.js` `pickupSlots`/`slotLoad`, the order transaction, `PickupSlots.vue`, checkout and order views, vendor board ordering |
| `Vendor.opens_at`/`closes_at` (one daily window, strings) | order validation, slots, `lib/format.js` `withinHours`, cart snapshot |
| `MenuItem` (name of the model and table) | all of section 7 |
| `OrderStatus` PREPARING/READY wording | `lib/format.js` `STATUS`, `OrderTimeline`, vendor board columns |
| `Order.checkout_seconds`, `Order.ease_rating` | academic evaluation (`/insights`, `/orders/:id/ease`) |
| `Role.STUDENT` | 6 server locations, 17 client locations; see the [API assessment](api-assessment.md) |
| `Order.code` prefix `CB-` | `utils/helpers.js:9` |

## 7. Dependency hotspots: what touches `Vendor` and `MenuItem`

Changing these two models has the widest reach.

**`Vendor`:**
- **Backend:** queried in `routes/catalog.js` (8 places), `routes/student.js` (4), `routes/vendor.js` (6), `utils/helpers.js`.
- Every `/vendor/*` handler calls `requireVendor` (`helpers.js:21`), which looks it up by `user_id`.
- Realtime recipients are `vendor.user_id` (`student.js:23-25`, `137`; `vendor.js:270`).
- **Frontend:** `shop_name` appears in 14 files, `is_open` in 8, `prep_minutes` in 8 and `cuisine` in 5, including both layouts, the `cart` and `shop` stores, and checkout.

**`MenuItem`:**
- **Backend:** `routes/catalog.js` (`/vendors/:id`, `/menu/search`, `/menu/categories`, `/menu/popular`), `routes/student.js` (order validation), `routes/vendor.js` (menu CRUD, stats).
- **Frontend:** the line identifier `menu_item_id` appears in 10 files: `stores/cart.js`, `CartDrawer`, `CheckoutView`, `OrderView`, `OrdersView`, `reorder.js`, `ShopView`, `ReviewForm`, vendor `OrderCard` and vendor `OrdersView`.
- The `/menu/*` URL names are public API.

**Single-owner assumption** (`Vendor.user_id @unique`) is relied on by:
- `requireVendor`
- the `shop` store
- the router's `needsShop` guard
- `POST /vendor/profile` (409 if a shop exists)
- realtime recipients

Adding staff or more than one business per account (the latter is a deferred decision) touches all of these.

## 8. Migration history and state

| Migration | Content | In Git |
|---|---|---|
| `0_init` | Full CampusBite schema (enums, 9 tables, indexes, foreign keys) | yes (since `29f6bb2`, 2026-11-25) |
| `1_auth_email_google` | Adds `AuthToken`, `User.email_verified_at`/`google_id`/`token_version`, makes `password_hash` optional, **backfills `email_verified_at = created_at` for existing users** (`:42`) | yes (`8b7388c`, 2026-12-08) |

`migration_lock.toml` says `postgresql`.

**Neon's state is unknown.** It isn't known which migrations, if any, are recorded in Neon's `_prisma_migrations`, or whether its tables were created with `db push`. The README and `AUTHENTICATION.md` already warn against running `db:deploy`, `db:baseline` or `migrate resolve` against it without a separate assessment.

## 9. Concepts IsokoHub needs that have no model today

These are named only so they can be scoped later; they are not designed here. Where an item depends on an undecided policy, it's marked **Decision**.

- Platform staff identity, granular platform permissions, and the exclusive platform owner
- Vendor application and approval record (with the applicant as owner or authorised representative, and supporting documents)
- Business entity, separated from the user; business membership (employee) with business-scoped permissions; invitations
- Catalogue: categories (hierarchical, extensible), listings (product or service), variants, inventory, media
- Multi-vendor checkout grouping vendor-specific orders
- Payment transactions, refunds and payouts (**Decision**: provider, commission and payout model are deferred)
- Fulfilment: pickup locations or hours, delivery (**Decision**: deferred)
- Support case, with linked recipient assignments (vendor, IsokoHub or both), messages, escalation and status history
- Audit log of administrative and business actions
- Notifications (persistent)
- Account status: suspension, deactivation, deletion or anonymisation (**Decision** on retention)
- Branches or locations (**Decision**: multiple branches deferred)

## 10. Open questions for the architecture stage

1. Will existing Neon sample data be migrated, re-seeded or discarded? (**Decision**)
2. Will the current `User` table remain the identity table for all actor types, with roles moved to separate assignment tables? (architecture)
3. Will order history need to stay readable after `MenuItem` is replaced, or can CampusBite orders be archived? (**Decision**)
4. Which deletion and retention rules apply to customers, businesses and employees? (**Decision**, legal)
5. Does Neon's actual schema match `0_init` + `1_auth_email_google`? (needs a separate, read-only, approved check)
