# Current architecture (existing system)

Part of the IsokoHub existing-system assessment, December 2026. The other documents in this folder are:

- [existing-workflows.md](existing-workflows.md)
- [database-assessment.md](database-assessment.md)
- [api-assessment.md](api-assessment.md)
- [technical-limitations.md](technical-limitations.md)

Setup instructions are in [README.md](../../README.md), and authentication details are in [AUTHENTICATION.md](../AUTHENTICATION.md). This document doesn't repeat them.

The **target** IsokoHub design that builds on this assessment is in [../requirements/](../requirements/), [../workflows/](../workflows/), [../architecture/](../architecture/) and [../implementation/](../implementation/). The assessment describes the code **as it is**; it is the CampusBite baseline, not the target.

## How to read the status labels

| Label | Meaning |
|---|---|
| **Source** | Confirmed by reading the current source code. Behaviour at runtime has not been observed. |
| **Prior** | Reported in an earlier assessment and not independently rechecked here. |
| **Runtime** | Can only be settled by running the application against an isolated database. |
| **Decision** | Depends on a business decision that hasn't been made yet. |

Nothing in this folder is runtime-verified. The assessment ran no application code, tests, migrations or database queries.

The only checks that were run:
- `node --check` on every server JS file: all pass.
- `npm ls --depth=0` on server and client: dependencies installed.

Line references are to the working tree on 2026-12-09. The last commit then was `8d5a7d4`.

## 1. Where this code came from

The repository is **CampusBite**, an academic food pre-ordering prototype for the UR-CST campus (Group 5, Year 3 Computer Science, University of Rwanda). It was first committed on 2026-11-21 as `bed5434`.

Between 2026-12-08 and 2026-12-09, these were added:
- email verification
- password reset by code
- Google sign-in
- `token_version` session revocation
- the Brevo email service
- the `1_auth_email_google` migration

The visible brand was also partly renamed to IsokoHub at that time.

**What is still CampusBite:**
- The data model and the ordering logic.
- Package names: `campusbite-server` and `campusbite-client`.
- The order-code prefix `CB-` (`server/src/utils/helpers.js:9`).
- Seed accounts (`@campusbite.test`).
- Most UI wording: students, dishes, kitchen, counter.
- `PROJECT_BLUEPRINT.md` and `DEVELOPMENT_ROADMAP.md`, which are the original CampusBite plans. Treat them as historical.

## 2. System overview

```
 Browser (Vue 3 SPA)                       Express 5 API (single Node process)              Neon PostgreSQL
 ─────────────────────                     ───────────────────────────────────              ───────────────
 router guard ── Pinia stores              helmet → cors → json → sanitizeBody              10 tables via Prisma 6
   │               │                       /uploads (local disk, static)                    (shared dev DB with
   ├─ axios (Bearer JWT from localStorage) ─▶ /api/v1/auth      → authService ───────────────▶ sample data)
   │                                         /api/v1/stream    → realtime.js (in-memory SSE)
   ├─ fetch stream (SSE, Bearer) ──────────▶ /api/v1/vendor/*  → routes/vendor.js ──────────▶
   │                                         /api/v1/*         → routes/catalog.js ─────────▶
   └─ full-page redirect ─────────────────▶ /api/v1/auth/google ◀──▶ Google OAuth (server-side)
                                             emailService → Brevo HTTP API (or console in dev)
```

**Deployment target, from README and `docs/AUTHENTICATION.md` §6:** two Render services, a static frontend and the Node API, both using Neon.

The Render configuration itself is not in the repository, so its actual settings are unverified (**Runtime**).

## 3. Backend

### 3.1 Start-up and middleware order (Source)

Middleware runs in this order (`server/src/index.js`):

1. **Configuration.** `config/env.js` is imported first. It loads `dotenv`, validates every variable, and exits with the **names** of any problem variables (never their values) (`config/env.js:104-108`). In production it requires Brevo and a JWT secret of at least 32 characters.
2. **`process.env.TZ ||= "Africa/Kigali"`** (`index.js:18`). Opening hours and pickup slots are computed in server-local time.
3. **`trust proxy`.** Set only if `TRUST_PROXY` is set (`index.js:22`). The local `server/.env` leaves it unset (it's commented out in `.env.example:19`). The Render value is unverified.
4. **Request middleware** (`index.js:25-29`):
   - `helmet` (cross-origin resource policy relaxed so the SPA on another origin can load images)
   - `cors({ origin: CLIENT_URL list })`
   - `express.json({ limit: "1mb" })`
   - `sanitizeBody`, which strips `<` and `>` from every JSON string except password fields
5. **Uploads.** `/uploads` is served statically from `server/uploads` (`index.js:31`).
6. **Health checks.** `/api/v1/health` and `/api/v1/health/db` (`index.js:42-51`).
7. **Routers, in mounting order** (`index.js:54-60`):
   1. `auth` (its own rate limits)
   2. `stream` (its own limits)
   3. `vendor` (`apiLimiter`, 2000 requests per 15 minutes per IP)
   4. `catalog` (`apiLimiter`)
   5. `student`, mounted on `/api/v1` behind a path filter (`/orders`, `/favorites` or `/promos` only), so unknown paths return 404 rather than 403
8. **Fallbacks.** Unknown `/api/*` paths return a JSON 404, then `errorHandler` runs.

Two consequences of this order:
- **Multipart fields skip `sanitizeBody`.** It runs before multer parses multipart bodies. The routes that take multipart input strip `<>` themselves (`routes/vendor.js:107-109`, `routes/student.js:242`).
- **Rate limits are per IP.** Without `trust proxy`, every request arriving through Render's proxy appears to come from the proxy's address. See TL-09.

### 3.2 Layers (Source)

| Layer | Present for | Notes |
|---|---|---|
| Routes, thin | auth only (`routes/auth.js`) | `handle()` wrapper turns a service result into JSON |
| Service layer | auth only: `services/authService.js`, `authTokens.js`, `googleOAuth.js`, `email/*` | Clean boundary: routes → service → Prisma, tokens, email |
| Routes with logic inside | catalog, student, vendor | Validation, business rules and Prisma queries all inline in route handlers. There are no controllers and no services. |
| Shared helpers | `utils/helpers.js` | Order codes, `requireVendor`, rating recompute, promo evaluation, pickup slots and slot load |

**Implication:** apart from authentication, the business rules (order transitions, promo use, payment state) live inside HTTP handlers. Changing them means editing route files, and there is no unit-test seam.

### 3.3 Authentication and authorisation (Source)

- **Sessions:** a JWT carrying `{ id, role, tv }`, signed with `JWT_SECRET`, valid for 7 days by default (`utils/session.js:7`).
- **`authenticate`** (`middleware/auth.js:27`) checks the signature and then **re-reads the user** on every request. If `token_version` doesn't match, the request gets a 401. This is a database read per authenticated request.
- **`requireRole(...)`** (`middleware/roleGuard.js:3`) compares `req.user.role` with the allowed list. The only roles are `STUDENT` and `VENDOR` (`schema.prisma:11-14`).
- **Ownership** is checked inside each handler:
  - Vendor routes call `requireVendor(userId)` (`utils/helpers.js:21`), which finds the **one** `Vendor` row whose `user_id` is the caller.
  - Student routes compare `order.student_id` with `req.user.id` (`routes/student.js:27-31`).
- **No other authorisation concept exists:** no permissions, no business membership and no platform role.

Email verification, password reset and Google sign-in are covered in [AUTHENTICATION.md](../AUTHENTICATION.md).

### 3.4 Validation and errors (Source)

- **Authentication** uses shared validators (`utils/validation.js`).
- **Everything else** validates inline and only partly. There is no schema library. Many query parameters reach Prisma unchecked; see [api-assessment.md](api-assessment.md#4-validation-gaps).
- **`AppError(message, status, code)`** (`utils/errors.js`) is the only error type that is shown to users. `errorHandler` (`middleware/errorHandler.js:4`) handles `AppError`, multer errors and invalid JSON. **Everything else, including all Prisma errors, becomes a 500.**
- **The frontend** shows `error` for responses under 500 and a generic message for 5xx (`client/src/composables/useApi.js:34-40`).

### 3.5 Database access (Source)

- One shared `PrismaClient` (`utils/prisma.js`). It disconnects on SIGINT and SIGTERM.
- **Concurrency patterns:**
  - Conditional `updateMany` with the expected status and payment status, returning 409 if nothing changed: `routes/vendor.js:264-268`, `routes/student.js:174-178`, `208-217`.
  - A Serializable transaction around order creation, including the slot-capacity check and promo claim (`routes/student.js:101-135`). The P2034 serialization conflict is mapped to 409 (`:140`).
  - A conditional promo claim that can't exceed `max_uses` (`routes/student.js:107-115`).
- **Aggregation:**
  - Some is done with Prisma `groupBy`: sold counts, popular items and categories (`routes/catalog.js`).
  - Some loads rows into memory and aggregates in JavaScript: vendor stats over 30 days of orders (`routes/vendor.js:297-386`) and the checkout-time median (`routes/catalog.js:133`).

### 3.6 File uploads (Source)

- multer writes to the **local disk** at `server/uploads/`, named `<timestamp>-<random>.<ext>` (`middleware/upload.js`).
- Limits: JPG, PNG or WebP by the **client-declared** MIME type; 4 MB per file; at most 4 files.
- The database stores the relative path `/uploads/<file>`. The client turns it into an absolute URL with `assetUrl()` (`client/src/lib/urls.js`).
- Used by:
  - vendor logo and cover (`routes/vendor.js:76`)
  - menu-item image (`:141`, `:154`)
  - review photos (`routes/student.js:233`)
- Files are deleted only when review creation fails (`routes/student.js:262`). Replaced or removed images stay on disk.
- `server/uploads/` is git-ignored and currently empty locally.
- Seed data uses external Unsplash URLs instead. `POST /vendor/menu` also accepts any `http(s)` `image_url` (`routes/vendor.js:146`).

### 3.7 Realtime (Source)

- **Server-Sent Events** at `GET /api/v1/stream` (`server/src/realtime.js:100`). The client authenticates with a Bearer header and opens the stream with `fetch`, not `EventSource`, so the token never goes in a URL.
- **Connections are held in process memory** (`byUser` and `byIp` maps):
  - 5 per user (the oldest is replaced)
  - 200 per IP
  - 10,000 in total (above that, new connections get 503)
  - each is recycled after an hour, with a ping every 25 s
- **Events:** only `order.created` (to the vendor's owner) and `order.updated` (to the customer and the owner). The payload is a minimal order snapshot (`realtime.js:86`).
- **Senders:** `routes/student.js` (create, pay, cancel) and `routes/vendor.js` (status change). Recipients are found through `vendor.user_id`, the single owner.
- Clients treat an event as a cue to re-fetch over REST; see 4.5.
- **Assumption:** a single API process. With two instances, events would reach only the clients connected to the instance that handled the write.

### 3.8 External integrations (Source)

| Integration | Code | Notes |
|---|---|---|
| Brevo transactional email (HTTPS) | `services/email/brevoClient.js` | Used for authentication emails only. There are no order or business emails. In development, emails print to the console. |
| Google OAuth 2.0 (code flow, server-side) | `services/googleOAuth.js`, `routes/auth.js:108-135` | ID token validated with Google's `tokeninfo` endpoint |
| Neon PostgreSQL | `DATABASE_URL` (pooled), `DIRECT_URL` (direct) | Both point at Neon in the local `server/.env` (checked by counting host-name matches, without reading values). It is also used by the Render development app. |
| Mobile money (MTN, Airtel) | none | Simulated; see [existing-workflows.md](existing-workflows.md#4-ordering-and-financial-workflow) |
| Unsplash | seed data URLs only | |

## 4. Frontend

### 4.1 Start-up (Source)

`client/src/main.js`:
1. Create Pinia.
2. `auth.loadProviders()`, not awaited. It decides whether the Google button shows.
3. **`await auth.fetchMe()`**. With a stored token, this calls `/auth/me`; on 401 or 404 the token is cleared.
4. Install the router, `await router.isReady()`, then mount.

The app renders nothing until the session check finishes.

`App.vue` watches `auth.isAuthenticated ? token : null` and starts or stops the realtime stream. It picks the layout from `route.meta.layout`:
- `shop` (the default) uses `ShopLayout`
- `vendor` and `bare` render the route's own component

### 4.2 Router and guards (Source)

There is one global `beforeEach` (`client/src/router/index.js:58-89`). It is driven by route `meta`:

| Meta | Effect |
|---|---|
| `guest` | Signed-in users are sent to `/vendor` or `/` |
| `auth` | Signed-out users are sent to `/login?redirect=` |
| `customer` | Vendors are redirected to `/vendor` unless `?preview` is set |
| `role` | A mismatching role is sent to its own home |
| `needsShop` | A vendor without a `Vendor` row is sent to `/vendor/setup`, using the cached `shop.load()` |

The guards are convenience only. The API enforces every rule independently (Source).

### 4.3 Stores and how they relate (Source)

| Store | State | Talks to | Used by |
|---|---|---|---|
| `auth` (`stores/auth.js`) | `user`, `token`, `googleEnabled` | `/auth/*`, `localStorage.token` | everything; the router; `useApi` (lazily, on 401) |
| `cart` (`stores/cart.js`) | items, **one** vendor snapshot, `startedAt` | `localStorage["cb-cart-v2"]` only | ShopView, SearchView, CheckoutView, CartDrawer, `reorder.js`, ShopLayout |
| `shop` (`stores/shop.js`) | the vendor's own `Vendor` profile, `loaded`, `newOrders` | `/vendor/profile`, `/vendor/status` | router guard, VendorLayout, Setup and Settings views, vendor OrdersView |

**Coupling to know about:**
- **`useApi`'s 401 handler** calls `auth.logout()` only (`composables/useApi.js:12-28`). It doesn't reset `cart` or `shop`. Only the explicit logout buttons do:
  - `ShopLayout` clears the cart.
  - `VendorLayout` and `SetupView` reset the shop store.
- So after a forced logout in the same tab, the previous user's basket and, for vendors, the cached shop profile can carry over (TL-21, **Runtime**).

### 4.4 API communication (Source)

- `useApi.js` exports a single Axios instance. Its base URL is `VITE_API_URL`, or `/api/v1` through the Vite proxy in development (`vite.config.js`).
- A request interceptor adds the `Bearer` token read from `localStorage`.
- Pages call `api` directly. Only authentication (the `auth` store) and the vendor profile (the `shop` store) are centralised.
- There is no typed client and no shared DTO layer.

The full page-to-endpoint map is in [api-assessment.md](api-assessment.md#5-frontend-callers).

### 4.5 Realtime and polling (Source)

| Consumer | Live events | Polling fallback |
|---|---|---|
| `VendorLayout` (badges, chime, tab-title count) | `order.created`, `order.updated` → `GET /vendor/badges` | every 60 s |
| Vendor `OrdersView` board | same → `GET /vendor/orders?board=1` | every 10 s while disconnected |
| `OrderView` (customer) | `order.updated` for this order → reload | every 15 s while active and disconnected |
| `HomeView`, `OrdersView` (customer) | `order.updated` → reload the list | none |
| `ShopLayout` | `order.updated` → toasts for READY, ACCEPTED, CANCELLED | none |
| `PickupSlots` | none | every 60 s |

After a reconnect, the client emits a synthetic `reconnected` event so screens can re-fetch (`composables/useRealtime.js`).

### 4.6 Browser storage (Source)

| Key | Owner | Content |
|---|---|---|
| `token` | `stores/auth.js` | Session JWT (readable by any script on the origin) |
| `cb-cart-v2` | `stores/cart.js` | Basket: item ids, names, prices, the vendor snapshot including hours and `prep_minutes` |
| `cb-chime` | `VendorLayout.vue:24` | Sound on or off |
| theme key | `composables/useTheme.js` | Light or dark |

The `cb-` prefixes are CampusBite leftovers.

### 4.7 Shared UI

- `components/ui/*`: modal, confirm dialog plus `useConfirm`, toast stack plus `useToast`, lightbox, star display and input, status pill, empty state, theme toggle, logo, `FoodImage` (image with a lettered placeholder).
- **Generic, reusable as-is:** `ConfirmDialog`, `Modal`, `ToastStack`, `Lightbox`, `EmptyState`, `Stars`, `StarInput`, `ThemeToggle`, `useConfirm`, `useToast`, `useCooldown`, `useTheme`, `usePolling`, `useRealtime`, `useLive`, and the auth components.
- **Food or CampusBite specific:**
  - `FoodImage` (generic in behaviour; only the name is food-specific)
  - `DishRow`
  - `PickupSlots`
  - `ShopForm`, which hard-codes the `CUISINES` list (`components/vendor/ShopForm.vue:11`)
  - `OrderTimeline` (kitchen states)
  - `lib/format.js` `STATUS` help text ("Your food is being made now")

## 5. Built-in assumptions (Source)

These assumptions are spread across the code and affect any generalisation:

- **One user owns at most one shop:** `Vendor.user_id @unique` (`schema.prisma:62`), `requireVendor` and the `shop` store.
- **One basket and one order belong to one vendor:** `stores/cart.js` `canAdd` and `addItem` empty the basket for another vendor; `Order.vendor_id` holds one vendor.
- **Pickup only, same day, 10-minute slots, capacity per slot:**
  - `utils/helpers.js:73-111`
  - `Vendor.prep_minutes`, `slot_capacity`
  - `Order.pickup_time`
- **Opening hours** are one daily `HH:MM` window and can't cross midnight.
  - The server compares in `Africa/Kigali` time (`index.js:18`).
  - The client compares in the **browser's** local time (`lib/format.js` `withinHours`).
- **Currency is integer RWF** with no currency field. Rwandan phone formats: `07` plus 8 digits, and `07[2389]` for mobile money.
- **Kitchen status names** and the customer-facing wording assume food preparation.
- **Academic evaluation features:** `checkout_seconds`, `ease_rating` and the public `/insights` page (`routes/catalog.js:127`).

## 6. Deployment assumptions (Source, with deployment settings unverified)

| Assumption | Where | Risk |
|---|---|---|
| A single API process | `realtime.js:2`, in-memory rate-limit stores | Can't scale horizontally (TL-08) |
| Uploads persist on the API's local disk | `middleware/upload.js` | Lost on redeploy unless the host provides a persistent disk; Render settings unverified (TL-05) |
| `TRUST_PROXY=1` set on Render | `docs/AUTHENTICATION.md` §6, `index.js:22` | If missing, all clients share one IP rate-limit bucket (TL-09, **Runtime**) |
| `CLIENT_URL` first entry is the canonical frontend | `config/env.js` | Email links and the Google return page depend on it |
| Build command `npm install && npm run db:deploy` | `docs/AUTHENTICATION.md` §6 | Runs migrations against whatever database the service points at |
| Local development and Render development share one Neon database | local `.env` check; project owner | Any local write, test or seed affects the shared sample data (TL-01) |
