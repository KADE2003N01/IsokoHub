# Target database design (conceptual)

| | |
|---|---|
| **Status** | **Proposed**, 2026-12-09. A conceptual design, **not** a final Prisma schema. `server/prisma/schema.prisma` is unchanged. |
| **Current schema** | [../assessment/database-assessment.md](../assessment/database-assessment.md) |
| **Rules** | [../requirements/business-rules.md](../requirements/business-rules.md) |

Entity and field names are indicative. Columns are listed only where they carry a rule. Every table also has `id`, `created_at` and `updated_at` unless stated.

## 1. Conventions

- PostgreSQL via Prisma, with integer primary keys (consistent with the current schema).
- Public references (order number, case number, application number) are separate, unique, random codes.
- **Money:** `amount_minor Int` (or `BigInt` where sums can grow) + `currency Char(3)`.
- **Time:** `timestamptz` in UTC. Business time zone is stored on `Business`.
- **Status values** are PostgreSQL enums managed by Prisma. Every lifecycle table has `status`, plus a history table where the history matters (orders, cases, applications).
- **Soft lifecycle over deletes:** records referenced by orders, cases or audit are archived or anonymised, never hard-deleted.
- **Constraints the database can enforce, it enforces:** unique and partial-unique indexes, `CHECK` on amounts, quantities and ratings (via raw SQL in migrations where Prisma lacks syntax), and foreign keys with a deliberate `onDelete`.

## 2. Identity and platform governance

```
User 1─* Session(refresh)   User 1─* AuthToken
User 1─0..1 PlatformStaff 1─* PlatformStaffPermission
PlatformOwner (singleton) ─1 User
User 1─* PlatformInvitation (as inviter)
```

| Entity | Key fields and rules | From CampusBite |
|---|---|---|
| `User` | `email` unique (normalised), `password_hash?`, `google_id?` unique, `email_verified_at`, **`status`** (`PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED`), `token_version`, `name`, `phone?`, `mfa_*` (staff and owner-level), `anonymised_at?`. **No `role`.** | Reuse; drop `role` after migration (§9) |
| `AuthToken` | Purposes extended: `VERIFY_EMAIL`, `RESET_PASSWORD`, `CHANGE_EMAIL`, `BUSINESS_INVITE`, `PLATFORM_INVITE`, `MFA_RECOVERY`. Hashed, expiring, attempt-limited. | Reuse and extend |
| `Session` (only if AD-07 is approved) | Refresh-token hash, `user_id`, `expires_at`, `revoked_at`, `last_used_at`, device label, `ip_hash`. Rotated on use. | New ([authorization-design §2](authorization-design.md#2-authentication-and-sessions)) |
| `PlatformOwner` | `id` fixed to 1 (`CHECK id = 1`), `user_id` unique, `since` | New. Proposed mechanism for the confirmed one-owner rule (BR-ADM-01); to be validated. |
| `OwnerTransfer` | `from_user_id`, `to_user_id`, `status` (`PENDING_ACCEPTANCE`, `WAITING`, `COMPLETED`, `CANCELLED`, `EXPIRED`), `effective_after` | New |
| `PlatformStaff` | `user_id` unique, `status` (`INVITED`, `ACTIVE`, `SUSPENDED`, `REMOVED`), `title`, `appointed_by` | New |
| `PlatformStaffPermission` | (`staff_id`, `permission`) primary key; `granted_by`, `granted_at` | New. Permission strings are validated against the code catalogue. |
| `PlatformInvitation` | `email`, `permissions` (JSON list), `token_id → AuthToken` (`PLATFORM_INVITE`), `status`, `expires_at`, `invited_by` (the owner) | New |
| `PlatformSetting` | `key` primary key, `value` JSON, `updated_by` | New |

## 3. Business and onboarding

```
User 1─* BusinessApplication 1─* ApplicationDocument ─1 MediaAsset(private)
BusinessApplication 1─* ApplicationReview
BusinessApplication 0..1─1 Business
Business 1─* BusinessLocation 1─* BusinessHours
Business 1─* BusinessMembership *─1 User
BusinessMembership 1─* BusinessMembershipPermission
Business 1─* BusinessInvitation
```

| Entity | Key fields and rules | From CampusBite |
|---|---|---|
| `BusinessApplication` | `reference`, `applicant_user_id`, `capacity` (`OWNER`, `REPRESENTATIVE`), legal name, `registration_number`, business type, declared owner details (for representatives), proposed categories and location, `status` (BR-APP-03), `assigned_reviewer_id?`, `decided_by?`, `decision_reason?`. Partial unique index: one open application per `registration_number` (BR-APP-08). | New |
| `ApplicationDocument` | `application_id`, `document_type` (configurable list, OD-06), `media_asset_id`, `verification_status`, `verified_by?` | New |
| `ApplicationReview` | Append-only reviewer notes, requests and decisions | New |
| `Business` | `public_slug` unique, `legal_name`, `trading_name`, `registration_number`, `status` (`ACTIVE`, `SUSPENDED`, `CLOSED`), `is_open` (paused or open), `timezone`, contact, description, logo and cover media, `rating_avg`/`rating_count` (derived copy), `approved_application_id` | **Generalises `Vendor`** (§9) |
| `BusinessLocation` | `business_id`, address, coordinates?, `is_primary`, pickup instructions. **First release: exactly one per business** (application rule; OD-02). | New (CampusBite `Vendor.location` was a string) |
| `BusinessHours` | `location_id`, weekday, `opens`, `closes` (may wrap past midnight), and pickup capacity per interval (optional) | Replaces `opens_at`/`closes_at`/`prep_minutes`/`slot_capacity` |
| `BusinessMembership` | (`business_id`, `user_id`) unique, `kind` (`OWNER`, `REPRESENTATIVE`, `MEMBER`), `status` (`ACTIVE`, `SUSPENDED`, `REMOVED`), `authority_verified_at?` (representatives), `invited_by?` | Replaces `Vendor.user_id @unique` |
| `BusinessMembershipPermission` | (`membership_id`, `permission`) primary key, `granted_by` | New |
| `BusinessInvitation` | `business_id`, `email`, `permissions` (JSON list), `token_id → AuthToken`, `status`, `expires_at`. Partial unique: one pending per (`business_id`, `email`). | New |
| `BusinessChangeRequest` | Legal-identity edits or ownership transfer awaiting platform review (BR-OWN-05/07) | New |

**Owner-level invariant (BR-OWN-02):** a business without an owner-level member (only an unverified representative) is kept hidden and non-trading. The invariant is enforced in the service inside the transaction that changes memberships, using a row lock on `Business`. A partial index alone can't express "at least one".

## 4. Catalogue and inventory

```
Category (tree) 1─* CategoryAttribute
Business 1─* Listing *─1 Category
Listing 1─* ListingVariant 1─* InventoryAdjustment
Listing 1─* ListingMedia ─1 MediaAsset
ListingVariant 1─* StockReservation
```

| Entity | Key fields and rules |
|---|---|
| `Category` | `parent_id?`, `slug` unique, `name`, `path` (materialised, for subtree queries), `is_active`, `sort`. Listings attach to active leaves (BR-CAT-01). |
| `CategoryAttribute` | `category_id`, `key`, `label`, `type` (`TEXT`, `NUMBER`, `ENUM`, `BOOLEAN`), `required`, `options` JSON. Inherited by child categories. |
| `Listing` | `business_id`, `category_id`, `type` (`PRODUCT`, `SERVICE`), `title`, `slug`, `description`, `attributes` JSONB (validated against `CategoryAttribute`), `status` (`DRAFT`, `PUBLISHED`, `UNPUBLISHED`, `ARCHIVED`), `moderation_status` (`VISIBLE`, `HIDDEN_BY_PLATFORM`), `service_duration_minutes?`, `max_qty_per_order` |
| `ListingVariant` | `listing_id`, `label`, `sku` (unique per business), `price_minor`, `currency`, `track_stock`, `stock_on_hand`, `stock_reserved` (`CHECK` both ≥ 0 and reserved ≤ on_hand), `is_available`, `is_archived` |
| `ListingMedia` | `listing_id`, `media_asset_id`, `sort` |
| `InventoryAdjustment` | `variant_id`, `delta`, `reason`, `actor_user_id`, `order_id?` (BR-INV-04) |
| `StockReservation` | `variant_id`, `checkout_id`, `quantity`, `expires_at`, `status` (`HELD`, `COMMITTED`, `RELEASED`) |

**Search:**
- First release: PostgreSQL full-text search (`tsvector` on title, description and category names, GIN index) plus `pg_trgm` for fuzzy matching. Both are available as Neon extensions; this needs confirming on the chosen plan.
- A dedicated search engine is deferred until volume requires it.

**Stock decrement:**
- Done with a conditional update (`stock_on_hand - stock_reserved >= qty`) inside the checkout transaction. This reuses the CampusBite pattern of conditional `updateMany`.

## 5. Cart, checkout, orders and fulfilment

```
User 1─0..1 Cart 1─* CartItem *─1 ListingVariant
User 1─* Checkout 1─* Order *─1 Business
Order 1─* OrderItem   Order 1─* OrderStatusHistory   Order 0..1─1 OrderFulfilment
```

| Entity | Key fields and rules |
|---|---|
| `Cart` / `CartItem` | One active cart per user. Items are (`variant_id`, `quantity`), unique per cart. |
| `Checkout` | `reference`, `customer_id`, `idempotency_key` (unique per customer), `currency`, `items_total`, `discount_total`, `fees_total`, `grand_total`, `status` (`OPEN`, `PAYMENT_PENDING`, `COMPLETED`, `EXPIRED`, `CANCELLED`), `expires_at` |
| `Order` | `number` (public, unique), `checkout_id`, `business_id`, `customer_id`, `status` ([lifecycle](../workflows/marketplace-and-orders.md#3-order-lifecycle)), amounts (`items_total`, `discount_total`, `fees_total`, `total`), `promotion_id?`, `fulfilment_method` (`PICKUP`, `DELIVERY`), `customer_note`, `cancel_reason_code?`, `cancelled_by_capacity?` (`CUSTOMER`, `BUSINESS`, `PLATFORM`, `SYSTEM`), `cancelled_by_user_id?`, timestamps. Index (`business_id`, `status`, `created_at`); (`customer_id`, `created_at`). |
| `OrderItem` | `order_id`, `variant_id` (`RESTRICT`), snapshots: `listing_title`, `variant_label`, `sku`, `category_name`, `image_url`, `unit_price_minor`, `quantity`, `line_total` (BR-ORD-06) |
| `OrderStatusHistory` | `order_id`, `from`, `to`, `actor_user_id?`, `capacity`, `reason?` |
| `OrderFulfilment` | `order_id`, `location_id` (pickup), `scheduled_for?`, `pickup_code_hash?`, delivery fields reserved for OD-05 (address snapshot, fee, courier reference) |

**Payment summary** for an order is computed from payments and refunds (§6), or held as a cached column updated by the payment service only.

## 6. Payments, refunds and payouts

```
Checkout|Order 1─* PaymentTransaction 1─* PaymentEvent
PaymentTransaction 1─* Refund
(OD-04) Order 1─* LedgerEntry ; Business 1─* Payout 1─* LedgerEntry
```

| Entity | Key fields and rules |
|---|---|
| `PaymentTransaction` | `scope` (`CHECKOUT`, `ORDER`, chosen by OD-04), `checkout_id?` / `order_id?` (`CHECK` exactly one), `provider`, `provider_reference` (unique per provider), `idempotency_key` unique, `amount_minor`, `currency`, `method` (for example `MOBILE_MONEY`), `payer_phone_masked?`, `status` ([states](../workflows/marketplace-and-orders.md#4-payment-transaction-states)), `confirmed_at?` |
| `PaymentAllocation` | When `scope = CHECKOUT`: (`payment_id`, `order_id`, `amount_minor`), so refunds and payouts can be tracked per order |
| `PaymentEvent` | Raw provider webhook or poll result: `provider_event_id` unique (de-duplication, BR-PAY-02), `signature_valid`, `payload` (redacted), `processed_at` |
| `Refund` | `payment_id`, `order_id`, `case_id?`, `amount_minor` (`CHECK` > 0; the service ensures it is ≤ the amount paid **for that order** (its `PaymentAllocation` when the payment covers a checkout) minus earlier refunds for that order), `reason`, `status` (`REQUESTED`, `APPROVED`, `PROCESSING`, `SUCCEEDED`, `REJECTED`, `FAILED`), `requested_by`, `approved_by?`, `provider_reference?` |
| `LedgerEntry`, `Payout`, `CommissionRule` | **Reserved for OD-04.** Not created until it is decided. A double-entry style ledger is recommended if the platform collects funds on behalf of businesses. |

**Relationships.** A checkout has one or more orders. A payment belongs to a checkout or an order and, for a checkout, is split into per-order allocations. A refund always names one order and the payment it returns money from. Payouts (if OD-04 introduces them) are per business and settle ledger entries for that business's orders. Two questions stay with OD-04 and OD-07: how a refund after a payout is recovered from the business, and how refunds work for cash recorded at fulfilment (OD-16), which has no provider payment.

The design supports both OD-04 answers:
- **Platform collects:** one checkout-scope payment plus allocations, then payouts.
- **Business collects:** one order-scope payment per order, no payouts.

## 7. Engagement

| Entity | Key fields and rules | From CampusBite |
|---|---|---|
| `Review` | `order_id` unique, `customer_id`, `business_id`, `rating` (`CHECK` 1–5), `body`, `status` (`VISIBLE`, `HIDDEN`), `edited_at?`; `ReviewRevision` for edits (BR-REV-02) | Reuse and extend |
| `ReviewReply` | `review_id` unique, `author_user_id`, `body` | Was `Review.vendor_reply` |
| `ReviewMedia` | → `MediaAsset` | Replaces `ReviewPhoto.url` |
| `ContentReport` | Reports on reviews and listings: `target_type`, `target_id`, `reporter_id`, `reason`, `status`, `case_id?` | New |
| `Favorite` | (`user_id`, `business_id`) primary key; listing favourites if OD-11 approves | Reuse |
| `Promotion` | `business_id` (nullable only if OD-15 approves platform promotions), `code` (unique per business), `type` (`PERCENT`, `FIXED`), `value`, `min_spend`, `max_uses`, `max_uses_per_customer`, `starts_at`, `ends_at`, `status` | Generalises `Promo` |
| `PromotionRedemption` | `promotion_id`, `order_id` unique, `customer_id`, `status` (`CLAIMED`, `RELEASED`). It replaces the `used_count` counter, or keeps it as a derived copy. | New; fixes the text link (TL-13) |

## 8. Support, notifications, media, audit, outbox

| Entity | Key fields and rules |
|---|---|
| `SupportCase` | `reference`, `opened_by_user_id`, `opened_by_capacity` (`CUSTOMER`, `BUSINESS`), `category`, `subject`, related `order_id?` / `listing_id?` / `business_id?`, `status` (derived and cached), `reopen_until?`, `parent_case_id?` |
| `CaseRecipient` | `case_id`, `type` (`BUSINESS`, `PLATFORM`), `business_id?` (`CHECK` matches the type), `status`, `assignee_user_id?`, `due_at?` (OD-23). Unique (`case_id`, `type`, `business_id`). |
| `CaseMessage` | `case_id`, `recipient_id?` (thread), `author_user_id`, `author_capacity`, `visibility` (`PARTIES`, `PLATFORM_BUSINESS` (platform and business only, Proposed), `INTERNAL_BUSINESS`, `INTERNAL_PLATFORM`), `body`, `is_original` (exactly one per case; immutable), attachments → `MediaAsset` |
| `CaseEvent` | Append-only timeline: created, assigned, status changed, escalated, owner escalated, reopened, action linked |
| `CaseAction` | `case_id`, `action_type`, `target_type`, `target_id`, `audit_log_id` |
| `Notification` | `user_id`, `type`, `title`, `body`, `link`, `business_id?`, `read_at?`; `NotificationPreference` per user and type |
| `MediaAsset` | `storage_key`, `visibility` (`PUBLIC`, `PRIVATE`), `mime` (validated by file signature on the server), `size`, `width`/`height?`, `owner_type`/`owner_id`, `uploaded_by`, `status` (`PENDING`, `ATTACHED`, `ORPHANED`, `DELETED`) |
| `AuditLog` | Append-only (no update or delete grants for the application role, Proposed): `actor_user_id?`, `capacity` (`SELF`, `BUSINESS`, `PLATFORM`, `OWNER`, `SYSTEM`), `business_id?`, `action`, `target_type`, `target_id`, `reason?`, `changes` (redacted diff), `request_id`, `ip_hash`, `created_at`. Indexed by actor, target, business and time. |
| `OutboxEvent` | `type`, `payload`, `aggregate_type`/`aggregate_id`, `available_at`, `attempts`, `processed_at?`, `last_error?` |
| `LegalDocument` | `type` (`CUSTOMER_TERMS`, `SELLER_AGREEMENT`, extensible), `version` (unique per type), `content_ref` (text or stored file), `published_at`, `requires_reacceptance` (policy OD-24) |
| `AgreementAcceptance` | Append-only: `legal_document_id`, `user_id`, `application_id?`, `business_id?`, `accepted_at`, `context` (for example `REGISTRATION`, `CHECKOUT`, `APPLICATION`), `ip_hash` (BR-LEG-03) |
| `IdempotencyRecord` | (`user_id`, `endpoint`, `key`) unique, response hash or snapshot, `expires_at` |
| `Job` (if not served by the outbox) | Scheduled work state |

## 9. Migration from CampusBite

The path depends on **OD-08**, which is open. The Neon database holds sample/development data (A-02, established context). Two options:

**Option A, recommended for sample data, subject to OD-08: clean start.**
- Build the new schema with fresh migrations.
- Export the existing data once with `npm run db:backup` (read-only `pg_dump`, with approval) for reference.
- Seed new categories and demo businesses.
- No legacy mapping code to maintain.

**Option B: migrate legacy data.** Use expand-and-contract migrations, each tested on a restored copy of the dump, never first on shared Neon:

| CampusBite | Target | Notes |
|---|---|---|
| `User` (role `STUDENT`) | `User` (`status = ACTIVE` if `email_verified_at`, else `PENDING_VERIFICATION`) | Then drop `role` |
| `User` (role `VENDOR`) + `Vendor` | `User` + `Business` + primary `BusinessLocation` + `BusinessHours` (from `opens_at`/`closes_at`, every day) + `BusinessMembership(OWNER)` | Approval state: per OD-08, for example `SUSPENDED` pending re-verification. Directory listings (`seed-ur-cst-nearby.js`) are dropped. |
| `MenuItem` | `Listing(type PRODUCT)` in a "Food & drinks" category (free-text `category` → child categories or attributes) + one default `ListingVariant` (`track_stock = false`) | `is_archived` → `ARCHIVED` |
| `Order` | `Checkout` (one per order, synthetic) + `Order` with mapped status ([mapping](../workflows/marketplace-and-orders.md#3-order-lifecycle)); `pickup_time` → `OrderFulfilment.scheduled_for` | `checkout_seconds`, `ease_rating` dropped or archived (OD-13) |
| `OrderItem` | `OrderItem` with snapshots backfilled from the current `MenuItem` name and image (best effort) | |
| `payment_*` on `Order` | `PaymentTransaction(provider = LEGACY_SIMULATED, status mapped)` flagged **non-financial** | Never counted as real money |
| `Review`, `ReviewPhoto` | `Review`, `ReviewReply` (from `vendor_reply`), `ReviewMedia` | Photos move to object storage if any exist locally |
| `Promo` | `Promotion(PERCENT)`; redemptions rebuilt from `Order.promo_code` | |
| `Favorite` | `Favorite` with `business_id` | |
| `AuthToken` | unchanged | |

**Cut-over (either option):**
- Tokens carry `{ id, tv }` only, so after the role column is removed, `token_version` is bumped for everyone, forcing re-login.
- **Neon shared-dev** gets new migrations only after the owner approves and a backup is taken ([infrastructure §4](infrastructure.md#4-database-environments-and-safety)).

## 10. Open items

| Item | Decision |
|---|---|
| Whether a user can be `OWNER` of several businesses | OD-01: schema allows it; the application rule decides |
| More than one location per business | OD-02 |
| Payment scope, ledger, payouts | OD-04 |
| Delivery fields | OD-05 |
| Document types | OD-06 |
| Retention and anonymisation schedules | OD-09 |
| Listing reviews and favourites | OD-11 |
| Platform promotions | OD-15 |
| Booking entities | OD-14 |
| Tax and invoice fields | OD-20 |
