# API assessment

Part of the IsokoHub existing-system assessment, December 2026. The status labels are defined in [current-architecture.md](current-architecture.md#how-to-read-the-status-labels).

This is the detailed endpoint reference; the short table in `README.md` §9 is a summary of it. Request and response details for authentication are in [AUTHENTICATION.md](../AUTHENTICATION.md) and aren't repeated here.

Everything below is from **Source** inspection. "500 on bad input" findings are inferred from the code paths and need **Runtime** confirmation.

## 1. Conventions

- **Base path** `/api/v1`. There is no other version.
- **Authentication:** `Authorization: Bearer <JWT>`. The only cookie is the short-lived Google OAuth state cookie, scoped to `/api/v1/auth/google`.
- **Errors:** `{ error, code? }` with the HTTP status (`middleware/errorHandler.js`). Unknown `/api/*` paths return `404 { error: "Not found" }`.
- **Response shapes are inconsistent.** Most endpoints wrap their payload (`{ vendors }`, `{ items }`, `{ vendor }`, `{ promo }`), but `GET /orders`, `POST /orders`, `GET /orders/:id`, `POST /orders/:id/pay|cancel` and `GET /vendor/orders` return bare arrays or objects. Clients depend on each shape as it is.
- **Rate limits** are in memory and per IP unless noted:
  - auth: 30, 30 or 10 per 15 minutes, plus 10 failed logins per email
  - `/vendor/*` and public/student routes: 2000 per 15 minutes
  - `/stream`: 300 failed attempts per IP, 120 connections per user per 15 minutes
- **Pagination:** only `GET /vendors/:id/reviews` (`take` ≤ 50, `skip`) and `GET /vendor/orders` (`take` ≤ 500) have any. Everything else returns full lists.

## 2. Endpoint inventory

Legend for the Auth column: **P** public, **O** optional authentication, **A** authenticated (any role), **S** `STUDENT`, **V** `VENDOR`.

### Health and realtime (`server/src/index.js`, `server/src/realtime.js`)

| Method & path | Auth | Handler | Notes |
|---|---|---|---|
| GET `/health` | P | `index.js:42` | |
| GET `/health/db` | P | `index.js:44` | Runs `SELECT 1`; public |
| GET `/stream` | A | `realtime.js:100` | SSE; in-memory; events `order.created`, `order.updated`, `ready`, `replaced` |

### Auth (`server/src/routes/auth.js`, logic in `services/authService.js`)

| Method & path | Auth | Line | Notes |
|---|---|---|---|
| POST `/auth/register` | P | 54 | **The role is accepted from the client** (`STUDENT`/`VENDOR`) |
| POST `/auth/login` | P | 55 | Per-IP plus per-email failure limit |
| POST `/auth/verify-email`, `/verify-email/resend` | P | 57–58 | |
| POST `/auth/forgot-password`, `/reset-password/verify`, `/reset-password` | P | 62–64 | |
| GET, PATCH `/auth/me` | A | 67–68 | PATCH replaces name **and** phone (sending no phone clears it) |
| POST `/auth/me/password`, `/auth/logout-all` | A | 69–70 | Both increment `token_version` |
| GET `/auth/providers` | P | 74 | |
| GET `/auth/google`, `/auth/google/callback` | P | 108, 116 | **`?role=VENDOR` is accepted for new accounts** |

### Public catalogue (`server/src/routes/catalog.js`)

| Method & path | Auth | Line | Ownership / filter | Known issues |
|---|---|---|---|---|
| GET `/vendors?q&cuisine&sort&open` | O | 45 | Every vendor; no status filter | No pagination; food `cuisine` filter |
| GET `/vendors/:id` | O | 89 | Non-archived items | |
| GET `/vendors/:id/slots` | P | 116 | Today only | |
| GET `/vendors/:id/reviews?rating&photos&take&skip` | P | 156 | | A negative `skip` reaches Prisma, so 500 (**Runtime**) |
| GET `/menu/search?q&category&max` | P | 207 | Available, non-archived | Unindexed `ILIKE`; at most 100 results |
| GET `/menu/categories` | P | 241 | Distinct free-text values | |
| GET `/menu/popular` | P | 255 | Last 14 days sold | |
| GET `/insights` | P | 127 | Platform-wide aggregates | Academic metrics, public; loads every `checkout_seconds` row |

### Customer (`server/src/routes/student.js`, all **S**; ownership through `student_id`)

| Method & path | Line | Validation | Known issues |
|---|---|---|---|
| POST `/promos/validate` | 34 | Requires `vendor_id` and `code` | Preview only; the real check runs again at order time |
| POST `/orders` | 46 | See [existing-workflows.md §4.1](existing-workflows.md#4-ordering-and-financial-workflow) | `vendor_id` isn't validated as an integer before `findUnique`, so `"abc"` → `NaN`, likely a Prisma error and 500 (**Runtime**) |
| GET `/orders?scope=active|past` | 145 | | No pagination |
| GET `/orders/:id` | 157 | Ownership → 404 | |
| POST `/orders/:id/pay` | 168 | Not cash; not cancelled; not already paid | **Simulated: the customer self-confirms.** Allowed after `COMPLETED`. |
| POST `/orders/:id/ease` | 188 | Rating 1–5 | Can be overwritten any time, in any status |
| POST `/orders/:id/cancel` | 200 | Only `SUBMITTED`; conditional write | |
| POST `/orders/:id/review` (multipart `photos` ≤ 4) | 233 | `COMPLETED`; one per order; rating 1–5 | Files are written before the order checks run (removed on failure) |
| GET `/favorites` | 268 | | No pagination |
| PUT, DELETE `/favorites/:vendorId` | 288, 302 | `toInt` | A non-existent vendor → foreign-key error → 500 (**Runtime**) |

### Vendor (`server/src/routes/vendor.js`, all **V**; ownership through `requireVendor(req.user.id)`)

| Method & path | Line | Validation | Known issues |
|---|---|---|---|
| GET `/vendor/profile` | 46 | | Returns `{ vendor: null }` if no shop exists |
| POST `/vendor/profile` | 55 | `profileData()` (`:15-44`) | One per user (409). Phone not validated. |
| PUT `/vendor/profile` | 66 | Partial `profileData` | The hours-order check only runs when both times are sent; empty `shop_name` accepted |
| POST `/vendor/profile/images` (multipart `cover`, `logo`) | 76 | Image filter | Old files never removed |
| PATCH `/vendor/status` | 90 | | Toggle, not set; two quick taps cancel each other out |
| GET `/vendor/menu` | 120 | | Includes 30-day sales |
| POST `/vendor/menu` (multipart `image` or `image_url`) | 141 | `menuData()` | Any external `http(s)` image URL accepted |
| PUT `/vendor/menu/:id` | 154 | `menuData()` + `ownItem` | |
| PATCH `/vendor/menu/:id/availability` | 168 | `ownItem` | Toggle |
| DELETE `/vendor/menu/:id` | 180 | `ownItem` | Archives |
| GET `/vendor/orders?status&q&days&take&board` | 211 | | **An unknown `status` value or a non-numeric `days` reaches Prisma → 500** (`:215-222`, **Runtime**) |
| PATCH `/vendor/orders/:id/status` | 236 | `TRANSITIONS`, reason required to cancel, conditional write | Completion doesn't check payment; cancel doesn't release the promo use |
| GET `/vendor/badges` | 278 | | Polled every 60 s and on events |
| GET `/vendor/stats` | 297 | | 30 days of orders loaded into memory |
| GET `/vendor/reviews?filter` | 389 | | No pagination |
| PUT `/vendor/reviews/:id/reply` | 411 | Ownership | |
| GET `/vendor/promos` | 433 | | Usage joined by the promo **code string** |
| POST `/vendor/promos` | 451 | Code format, percentage range, uniqueness | **An invalid `expires_at` → `Invalid Date` → 500** (`:467`, **Runtime**). `max_uses: "abc"` → `NaN` (**Runtime**). |
| PATCH `/vendor/promos/:id` | 476 | Ownership | Toggle only; no edit or delete |

There are **no** admin, business-staff, support, report, payment-callback, notification or upload-management endpoints.

## 3. Authorisation assessment (Source)

- **Role checks** are applied at router level for `/vendor/*` and the student prefixes. No endpoint was found where one customer can read or change another customer's order, or one vendor another vendor's data:
  - `ownOrder` (`student.js:27`)
  - `order.student_id` check (`student.js:160`)
  - `requireVendor` plus `vendor_id` comparisons (`vendor.js:116`, `243`, `415`, `480`)

  A cross-account request returns 404, which avoids confirming that the object exists. Confirming this needs a runtime test with two accounts of each role.
- **The role comes from the client** at registration and Google sign-up. That's how anyone can become a vendor (documented in `AUTHENTICATION.md` §7).
- **There's no finer-grained authorisation:** a vendor account can do everything for its shop, and nothing else exists. Permission models for platform staff and business employees would need new middleware. The current `requireRole` takes a fixed role list, and `requireVendor` assumes the caller is the owner.
- **Public data exposure:**
  - `GET /vendors` exposes each shop's `phone` (a business contact, by design).
  - `/insights` exposes platform-wide counts.
  - Review authors appear as first name plus initial (`utils/format.js`).
  - Customer phone numbers are hidden from vendors once an order is finished (`vendor.js:206`).

## 4. Validation gaps

These are the inputs that reach Prisma or `new Date()` without checks. All are **Source** findings; their outcome needs **Runtime** confirmation.

| Input | Location | Likely result |
|---|---|---|
| `GET /vendor/orders?status=FOO` | `vendor.js:215-217` | Prisma enum validation error → 500 |
| `GET /vendor/orders?days=abc` | `vendor.js:222` | `Invalid Date` → 500 |
| `GET /vendors/:id/reviews?skip=-1` | `catalog.js:160` | Prisma error → 500 |
| `POST /vendor/promos` `expires_at` invalid; `max_uses` non-numeric | `vendor.js:466-467` | 500 |
| `POST /orders` `vendor_id` non-numeric | `student.js:58` | `NaN` → Prisma error → 500 |
| PUT/DELETE `/favorites/:vendorId` for a vendor that doesn't exist | `student.js:291` | Foreign-key violation → 500 |
| Path ids like `12abc` | `helpers.js:42` `toInt` uses `parseInt` | Accepted as `12` |
| `PUT /vendor/profile` `shop_name: ""` | `vendor.js:19` | Stored as an empty name |
| Vendor `phone` | `vendor.js:23` | Any text up to 20 characters |

The error handler (`middleware/errorHandler.js`) has no mapping for Prisma errors (P2002, P2003, P2025), so every one of them is a 500. The client then shows a generic message.

## 5. Frontend callers

Every backend endpoint except `/health*` has a frontend caller, and every frontend call targets an existing endpoint (Source, by searching `api.*` calls in `client/src`).

| Frontend file | Endpoints |
|---|---|
| `stores/auth.js` | all `/auth/*` |
| `stores/shop.js` | `/vendor/profile` (GET, POST, PUT), `/vendor/profile/images`, `/vendor/status` |
| `views/shop/HomeView.vue` | `/vendors`, `/menu/popular`, `/orders?scope=active` |
| `views/shop/ShopView.vue` | `/vendors/:id`, `/vendors/:id/reviews` |
| `views/shop/SearchView.vue` | `/menu/search`, `/menu/categories`, `/vendors/:id` |
| `views/shop/CheckoutView.vue` | `/vendors/:id`, `/promos/validate`, `/orders` (POST) |
| `views/shop/OrderView.vue` | `/orders/:id`, `/orders/:id/pay`, `/cancel`, `/ease` |
| `views/shop/OrdersView.vue`, `SavedView.vue`, `AboutView.vue` | `/orders`, `/favorites`, `/insights` |
| `views/shop/reorder.js` | `/vendors/:id` |
| `components/shop/*` | `PickupSlots` → `/vendors/:id/slots`; `ReviewForm` → `/orders/:id/review`; `FavButton` → `/favorites/:id`; `SiteFooter` → `/menu/categories` |
| `views/vendor/*`, `components/vendor/*`, `layouts/VendorLayout.vue` | all remaining `/vendor/*` |
| `composables/useRealtime.js` | `/stream` |

## 6. Implications for the target API

These are observations, not designs.

- Renaming or replacing `/menu/*`, `/vendors/*` and the `STUDENT`-only prefixes affects the router mount in `index.js:60` and every caller in section 5.
- A versioned `/api/v2`, or a deliberate breaking change, is a choice to make at the architecture stage. Only one client (this SPA) exists today.
- Before the API surface grows, a shared validation layer and Prisma-error mapping would remove a whole class of 500s.
