# Existing workflows

Part of the IsokoHub existing-system assessment, December 2026. The status labels (**Source**, **Prior**, **Runtime**, **Decision**) are defined in [current-architecture.md](current-architecture.md#how-to-read-the-status-labels).

Every workflow below is confirmed by **Source** inspection. **None is runtime-verified** in this assessment.

There are two weaker kinds of evidence:
- **Historical screenshots.** `docs/screenshots/order-flow/` holds 27 screenshots of the customer and vendor order flow, captured at an earlier, unrecorded date against earlier code. They show the flow once worked. They don't prove the current code does.
- **Existing test scripts.** These have **not** been run here; see [technical-limitations.md](technical-limitations.md#3-testing-and-verification).
  - `server/scripts/auth-test.js` (92 `check(...)` calls) covers authentication.
  - `server/scripts/smoke-test.js` covers one order lifecycle, live events, a review, a cancellation and two validation errors.

Authentication flows are described in full in [AUTHENTICATION.md](../AUTHENTICATION.md) §2. Here they appear only as one row each, with the facts that matter for transformation.

---

## 1. Customer workflows

Customers have the role `STUDENT`. Every customer route sits behind `authenticate` and `requireRole("STUDENT")` (`server/src/routes/student.js:12`).

| Workflow | UI | API → handler | Models | Validation and authorisation | Failure behaviour | Limitations |
|---|---|---|---|---|---|---|
| **Register** | `views/auth/RegisterView.vue` | `POST /auth/register` → `authService.register` (`services/authService.js:39`) | User, AuthToken | Name, email, phone (`07` + 8 digits), role; password 8 characters to 72 bytes. **The client picks the role** (`?as=vendor`). | 409 `EMAIL_TAKEN`; the account still exists if the email fails to send | No terms acceptance; no customer/business distinction beyond the role |
| **Verify email** | `VerifyEmailView.vue` | `POST /auth/verify-email` | User, AuthToken | 6-digit HMAC code, 5 attempts | Coded errors such as `CODE_INCORRECT` | See AUTHENTICATION.md |
| **Log in / log out** | `LoginView.vue`, layouts | `POST /auth/login`; logout is client-side only; `POST /auth/logout-all` | User | Must be verified (403 `EMAIL_NOT_VERIFIED`) | Distinct codes for unknown email and wrong password | A single-device logout doesn't revoke the JWT |
| **Google** | `GoogleButton.vue`, `GoogleCallbackView.vue` | `GET /auth/google` → callback (`routes/auth.js:108-135`) | User | State cookie; Google-verified email only | The error is returned in the URL fragment | **The role comes from the query string**; needs real credentials (**Runtime**) |
| **Password reset** | `ForgotPasswordView.vue` | `/auth/forgot-password` → `/auth/reset-password/verify` → `/auth/reset-password` | User, AuthToken | Code, then a 10-minute single-use ticket | Same answer whether or not the account exists | |
| **Discover shops** | `views/shop/HomeView.vue`, `ShopCard.vue` | `GET /vendors` (`routes/catalog.js:45`), `GET /menu/popular` | Vendor, MenuItem, OrderItem, Favorite | Public; `optionalAuth` marks favourites | Page-level error message | **Every `Vendor` row is listed:** no approval state, no pagination. "Open now" uses the browser clock (`withinHours`). |
| **Shop page and menu** | `ShopView.vue`, `DishRow.vue`, `ReviewCard.vue` | `GET /vendors/:id` (`catalog.js:89`), `GET /vendors/:id/reviews` (`:156`) | Vendor, MenuItem, OrderItem, Review | Public; archived items hidden; sold-out items shown but can't be ordered | 404 "We couldn't find that shop" | Items have one price and one image, with no variants or stock. Grouping by free-text `category`. |
| **Search and compare** | `SearchView.vue` | `GET /menu/search` (`catalog.js:207`), `GET /menu/categories` | MenuItem, Vendor | Public; at most 100 results | Error message | Case-insensitive `contains` search, no index, no ranking |
| **Basket** | `stores/cart.js`, `CartDrawer.vue` | none (client only) | none | Up to 20 of each item. **One vendor:** adding from another shop asks to replace the basket (`ShopView.vue:98-109`, `SearchView.vue:79-87`) | n/a | Kept in `localStorage`. Not cleared on a forced 401 logout (**Runtime**). |
| **Checkout** | `CheckoutView.vue`, `PickupSlots.vue` | `GET /vendors/:id` (rechecks basket prices, `CheckoutView.vue:43-62`) → `POST /promos/validate` → `POST /orders` (`student.js:46`) | Order, OrderItem, Promo, MenuItem, Vendor | Detailed in section 4 | 400 or 409 with a reason; the slot list reloads on 409 | Pickup only, single vendor |
| **Track an order** | `OrderView.vue`, `OrderTimeline.vue`, `OrdersView.vue` | `GET /orders`, `GET /orders/:id` (`student.js:145`, `157`) + SSE | Order | Only the customer's own orders; 404 otherwise | "Order not found" | **No email or SMS for order events.** `GET /orders` has no pagination. |
| **Cancel** | `OrderView.vue` + `ConfirmDialog` | `POST /orders/:id/cancel` (`student.js:200`) | Order, Promo | Only while `SUBMITTED`; conditional write | 400 once accepted; 409 on a race | Refund is a status flag only (section 4) |
| **Review with photos** | `ReviewForm.vue` | `POST /orders/:id/review` (`student.js:233`, multipart) | Review, ReviewPhoto, Vendor (rating) | Order must be `COMPLETED`; one review per order; rating 1–5; comment up to 1000 characters; up to 4 images | Uploaded files are deleted on error | Reviews can't be edited or deleted; no reporting or moderation |
| **"How easy was it" rating** | `OrderView.vue` | `POST /orders/:id/ease` (`student.js:188`) | Order | Rating 1–5 | Failure ignored | Academic evaluation feature |
| **Favourites** | `FavButton.vue`, `SavedView.vue` | `PUT/DELETE /favorites/:vendorId`, `GET /favorites` | Favorite | Idempotent | A non-existent vendor id causes a foreign-key error, which returns 500 (**Runtime**) | Shops only, not items |
| **Profile** | `views/shop/AccountView.vue` | `PATCH /auth/me`, `POST /auth/me/password`, `POST /auth/logout-all` | User | Name, phone | | **Email can't be changed; no account deletion or data export** |
| **Reorder** | `views/shop/reorder.js` | `GET /vendors/:id` | none | Skips unavailable items | | Replaces the current basket |

## 2. Vendor workflows

Vendors have the role `VENDOR`. Every vendor route sits behind `authenticate` and `requireRole("VENDOR")` (`server/src/routes/vendor.js:12`). Every handler then calls `requireVendor(req.user.id)`, which returns the single shop the caller owns.

| Workflow | UI | API → handler | Models | Validation and authorisation | Limitations |
|---|---|---|---|---|---|
| **Vendor sign-up** | `RegisterView.vue?as=vendor`, Google with `role=VENDOR` | as for customers | User | **None beyond email verification.** Known and documented in `AUTHENTICATION.md` §7. | No application, approval, identity or business verification |
| **Create shop** | `views/vendor/SetupView.vue`, `ShopForm.vue` | `POST /vendor/profile` (`vendor.js:55`) | Vendor | Name, location and phone required; length caps; hours in `HH:MM`; prep 5–120 minutes; slot capacity 1–50 | One shop per account (409 if one exists). **The phone number isn't validated.** The cuisine list is hard-coded in the UI. |
| **Configure shop** | `SettingsView.vue` | `PUT /vendor/profile` (`:66`), `POST /vendor/profile/images` (`:76`) | Vendor | Partial update | The "closing after opening" check only runs if both times are sent (`vendor.js:32`). `shop_name: ""` is accepted on update. Old images stay on disk. |
| **Open / pause** | `VendorLayout.vue:94` | `PATCH /vendor/status` (`:90`) | Vendor | Toggles `is_open` | Separate from the opening hours. The listing shows the shop as open only when `is_open` is set **and** the time is within hours (client side). |
| **Menu management** | `views/vendor/MenuView.vue`, `MenuItemModal.vue` | `GET/POST /vendor/menu`, `PUT/DELETE /vendor/menu/:id`, `PATCH /vendor/menu/:id/availability` (`vendor.js:120-189`) | MenuItem, OrderItem (stats) | Name required; price is a positive integer RWF; `<>` stripped; ownership checked through `ownItem` (`:114`) | Delete is an **archive** (`is_archived`), which keeps order history intact. No stock, variants, multiple images, attributes, or category hierarchy. |
| **Receive and process orders** | `views/vendor/OrdersView.vue`, `OrderCard.vue`, `VendorLayout.vue` (badge, chime) | `GET /vendor/orders` (`:211`), `PATCH /vendor/orders/:id/status` (`:236`), `GET /vendor/badges` (`:278`) + SSE | Order, User (customer name and phone) | Transition map (section 4); a reason is required to cancel; conditional write (409 on a race); the customer's phone is hidden on finished orders (`redactFinished`, `:206`) | An unknown `status` filter returns 500 (**Runtime**). Vendor-side cancel doesn't release the promo use. |
| **Promotions** | `PromosView.vue` | `GET/POST /vendor/promos`, `PATCH /vendor/promos/:id` (toggle) | Promo, Order (usage figures) | Code 3–16 characters A–Z/0–9; 1–90% off; unique per vendor | Percentage only. Codes can't be edited or deleted. An invalid `expires_at` sent directly to the API returns 500 (the UI always sends a valid date). |
| **Review replies** | `ReviewsView.vue`, `ReviewItem.vue` | `GET /vendor/reviews` (`:389`), `PUT /vendor/reviews/:id/reply` (`:411`) | Review | Own reviews only; reply up to 600 characters; an empty reply clears it | No pagination; no dispute or report path |
| **Analytics** | `OverviewView.vue`, `KpiCard.vue` | `GET /vendor/stats` (`:297`) | Order, OrderItem, MenuItem, Review | Own shop only | Loads 30 days of orders into memory |
| **Account** | `SettingsView.vue` | `/auth/me`, `/auth/me/password` | User | | **Only the owner's single account exists.** No staff, no permissions and no second shop. |

## 3. Platform administration

**Nothing exists** (Source). The search covered `server/src`, `server/prisma/schema.prisma` and `client/src`, and found:
- no `ADMIN` or owner role (`Role` is `STUDENT` or `VENDOR`)
- no admin routes, pages or guards
- no user management, vendor approval, suspension, report, case, dispute, intervention or audit log

`GET /insights` (`routes/catalog.js:127`) is a **public** page of anonymous academic usage metrics. It isn't administration.

Seeded "directory" listings (`server/prisma/seed-ur-cst-nearby.js`) are kept from being ordered only by convention: `is_open = false`, no menu items, and owner accounts nobody can log into. Nothing in the schema marks them as unclaimed.

## 4. Ordering and financial workflow

### 4.1 Order creation (`POST /orders`, `routes/student.js:46-143`, Source)

Checks happen in this order:

1. Required: `vendor_id`, `pickup_time` and at least one item.
2. The payment method is `MOMO`, `AIRTEL` or `CASH`. Mobile money needs a phone matching `07[2389]` + 7 digits.
3. The vendor exists and `is_open`.
4. The pickup time is:
   - at least `prep_minutes - 2` minutes from now
   - no more than 24 hours ahead
   - within `opens_at`–`closes_at` in server-local time

   The slots endpoint only offers **today's** slots, so the two rules differ for tomorrow morning.
5. Duplicate lines are merged; at most 20 of each item.
6. Items belong to this vendor, aren't archived and are available.
7. **Prices come from the database, not the client.** The subtotal is computed on the server.
8. The promo is evaluated (`utils/helpers.js:59`) **outside** the transaction (active, not expired, not used up, minimum spend).
9. A **Serializable transaction** then:
   - checks the slot isn't full (`slotLoad`)
   - claims the promo with a conditional increment
   - creates the `Order` with nested `OrderItem` rows, which snapshot `unit_price` and `subtotal`
10. SSE `order.created` goes to `vendor.user_id`.

### 4.2 Order status state machine (Source)

```
SUBMITTED ──vendor──▶ ACCEPTED ──vendor──▶ PREPARING ──vendor──▶ READY ──vendor──▶ COMPLETED
    │                    │                     │                   │
    ├─customer─▶ CANCELLED (only from SUBMITTED)                   │
    └────────────vendor (reason required) ─────┴───────────────────┘──▶ CANCELLED
```

- Transitions: `TRANSITIONS` map, `routes/vendor.js:192-197`.
- Timestamps set: `accepted_at`, `ready_at`, `completed_at`. There is no `preparing_at` or `cancelled_at`, and no status-history table.
- `cancelled_by` stores `STUDENT` or `VENDOR`, reusing the `Role` enum.

### 4.3 Payment status (Source)

| Event | Effect | Code |
|---|---|---|
| Order created | `PENDING` (all methods) | schema default |
| **Customer presses "I've approved it"** | `PENDING → PAID` for MoMo/Airtel, unless cancelled | `routes/student.js:168-185`; UI `OrderView.vue:167-176` ("Demo build") |
| Vendor completes a **cash** order | `PAID` | `routes/vendor.js:254` |
| Vendor completes a **MoMo/Airtel** order | Payment **not checked**; stays as it is | `routes/vendor.js:252-255` |
| Customer cancels a paid order | `PAID → REFUNDED` | `routes/student.js:214` |
| Vendor cancels a paid order | `PAID → REFUNDED` | `routes/vendor.js:260` |

**Consequences (Source; observing them needs runtime testing):**
- There is no payment provider, no transaction record, no amount reconciliation and no callback verification. The customer's own click is the "proof of payment".
- A mobile-money order can be `COMPLETED` while still `PENDING`. `/pay` only refuses cancelled orders, so the customer can then mark it `PAID` after completion.
- `REFUNDED` moves no money and records no refund amount, reference or actor. The UI still says "Your mobile money refund is on its way" (`OrderView.vue:91`).
- Commission, fees, payouts and settlements aren't modelled.

### 4.4 Promotions in orders (Source)

- **Customer cancel:** releases the promo use (`routes/student.js:218-223`).
- **Vendor cancel:** **doesn't** release it (`routes/vendor.js:256-261`).
- **Expiry:** checked before the transaction but not inside the claim (`helpers.js:66` vs `student.js:107-114`). A code that expires during checkout could still be claimed. This is a narrow window; **Runtime**.

### 4.5 Fulfilment

- Pickup only: there are no addresses, delivery zones, couriers or fees.
- One order is for one vendor. Multi-vendor checkout and order splitting don't exist.

## 5. Supporting workflows

| Area | Existing behaviour (Source) | Gaps |
|---|---|---|
| **Email** | Authentication only: verification, reset, welcome, password changed, Google linked (`services/email/templates.js`). Brevo, or console output in development. | No order, vendor or support emails |
| **In-app notifications** | Toasts driven by SSE (`ShopLayout.vue:16-29`); vendor chime and tab count (`VendorLayout.vue`) | Nothing persists: no notification inbox, and nothing is received while the app is closed |
| **Images** | Local-disk uploads; external URLs in seed data | See [current-architecture.md §3.6](current-architecture.md#36-file-uploads-source) |
| **Search and filtering** | Shop list filtered on the client; item search on the server (`/menu/search`) | No full-text search or facets; categories are free text |
| **Realtime** | SSE plus polling fallback | Single process; order events only |
| **Error and empty states** | `EmptyState`, `errMsg()` mapping, toasts, "Can't reach the server" message | Not reviewed screen by screen (**Runtime**) |
| **Suspension or deletion of accounts** | **None.** No endpoint, flag or UI. The schema also blocks deleting users and vendors who have orders (see [database-assessment.md](database-assessment.md#4-deletion-behaviour)). | Needs a policy (**Decision**) |
