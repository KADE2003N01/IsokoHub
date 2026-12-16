# Target API design

| | |
|---|---|
| **Status** | **Proposed**, 2026-12-09 |
| **Current API** | [../assessment/api-assessment.md](../assessment/api-assessment.md) |
| **Authorisation** | [authorization-design.md](authorization-design.md) |

## 1. Versioning and evolution

- **Keep `/api/v1`** (AD-08). The web SPA is the current first-party client (A-06), so new resources are added under `/api/v1`. The API stays client-neutral so that mobile or partner clients remain possible. Each roadmap phase moves the frontend to the new endpoints and then **removes** the legacy ones it replaces. A parallel `/api/v2` would double maintenance with no consumer that needs it.
- Legacy CampusBite paths and their retirement phase:

| Legacy path | Retired in |
|---|---|
| `/vendor/*` | Phases 3–4 |
| `/menu/*` and `/vendors/*` | Phase 5 |
| `/orders*`, `/promos/validate` | Phase 6 |
| `/orders/:id/pay` | Phase 6, **first**: the simulated payment must not survive into a public build |
| `/insights`, `/orders/:id/ease` | Phase 6, **only if** OD-13 decides to remove them |

- If a third-party or mobile client appears later, freeze a version and introduce `/api/v2` for breaking changes from then on.

## 2. Conventions

| Topic | Convention |
|---|---|
| Resource URLs | Plural nouns, nested only for ownership scope: `/businesses/:businessId/listings` |
| Contexts | Storefront and self: `/…`, `/me/…`. Business: `/businesses/:businessId/…`. Platform: `/admin/…`. Webhooks: `/webhooks/…`. Auth: `/auth/…`. |
| IDs in URLs | Numeric IDs for authenticated scopes. Public pages use slugs (`/b/:slug`, `/l/:slug`) or public references (order or case number). |
| Success body | The resource object, or `{ items: [...], nextCursor }` for lists (page-based `{ items, page, pageSize, total }` in admin tables). **Every** list is paginated (default 20, maximum 100). |
| Error body | `{ error: "<message safe to show>", code: "<MACHINE_CODE>", details?: { field: message } }`. This keeps the existing `{ error, code }` shape the client already handles (`useApi.js` `errMsg`/`errCode`). |
| Status codes | 400 validation · 401 unauthenticated or expired · 403 forbidden or `STEP_UP_REQUIRED` · 404 not found or not in scope · 409 state conflict or duplicate · 422 business rule violation (optional; otherwise 400 with a code) · 429 rate limit · 5xx server |
| Validation | Schema per route (body, query, params). Unknown fields are rejected on admin and business mutations. |
| Idempotency | `Idempotency-Key` required for `POST /checkout`, payment initiation, refunds and invitation creation |
| Concurrency | State transitions are explicit actions (`POST …/confirm`), not generic `PATCH status`. Optimistic `If-Match`/version on profile-type edits where lost updates matter. |
| Explicit state setters | Use `PUT …/open { open: true }`, not toggles (TL-26) |
| Time and money | ISO 8601 UTC strings; `{ amountMinor, currency }` objects |
| Field naming | `camelCase` in new endpoints (JSON convention). Existing snake_case responses are retired with their legacy endpoints. |

## 3. Resource map (first release)

### Auth and self

| Endpoints | Context | Notes |
|---|---|---|
| `POST /auth/register`, `/auth/login`, `/auth/verify-email(/resend)`, `/auth/forgot-password`, `/auth/reset-password(/verify)`, `GET /auth/google(/callback)` | public | Existing; `role` removed from register and Google |
| `POST /auth/refresh`, `/auth/logout`, `/auth/logout-all`, `/auth/step-up`, `/auth/mfa/*` | self | Proposed (AD-07, FR-ACC-06); only if approved |
| `GET /me`, `PATCH /me`, `POST /me/email`, `POST /me/password`, `GET /me/sessions`, `DELETE /me/sessions/:id`, `POST /me/export`, `POST /me/deactivate` | self | `GET /me` returns memberships and platform capability |
| `GET /me/notifications`, `POST /me/notifications/read`, `GET/PUT /me/notification-preferences` | self | |
| `GET /me/invitations`, `POST /invitations/:token/accept`, `POST /invitations/:token/decline` | self | Business and platform invitations |

### Storefront (public, optional authentication)

| Endpoints | Notes |
|---|---|
| `GET /categories` (tree), `GET /categories/:slug` (with attributes) | |
| `GET /listings?q&category&minPrice&maxPrice&attr.*&business&availableNow&fulfilment&sort&cursor` | Full-text search |
| `GET /listings/:slug` | Variants, images, attributes, business summary |
| `GET /businesses?q&category&cursor`, `GET /businesses/:slug`, `GET /businesses/:slug/listings`, `GET /businesses/:slug/reviews` | Only `ACTIVE` |
| `GET /businesses/:slug/pickup-availability?date` | When the business uses pickup capacity |

### Customer (self)

| Endpoints | Notes |
|---|---|
| `GET /me/cart`, `PUT /me/cart/items/:variantId { quantity }`, `DELETE /me/cart/items/:variantId`, `POST /me/cart/merge` | |
| `POST /checkout/preview` | Revalidation and totals per business |
| `POST /checkout` (idempotent) | Returns the checkout and its orders (`PENDING_PAYMENT`) |
| `POST /checkouts/:ref/payments` (or `/orders/:number/payments`, per OD-04) | Initiates a provider payment; returns provider instructions |
| `GET /me/orders?status&cursor`, `GET /me/orders/:number` | |
| `POST /me/orders/:number/cancel`, `POST /me/orders/:number/cancellation-request` | BR-ORD-03 |
| `POST /me/orders/:number/refund-requests` | |
| `POST /me/orders/:number/review`, `PATCH /me/reviews/:id` | |
| `PUT/DELETE /me/favorites/businesses/:businessId`, `GET /me/favorites` | |
| `POST /me/cases`, `GET /me/cases`, `GET /me/cases/:ref`, `POST /me/cases/:ref/messages`, `POST /me/cases/:ref/escalate`, `POST /me/cases/:ref/reopen` | |
| `POST /reports` (review or listing content reports) | |
| `POST /uploads` (signed upload URL request) | Per purpose: review media, case evidence |

### Legal agreements

`GET /legal/:type/current` (public), `POST /me/agreements { documentId }` (self), and `GET /me/agreements`. Seller-agreement acceptance is part of `POST /applications/:ref/submit`.

### Applications (self)

`POST /applications`, `GET /me/applications`, `GET/PATCH /applications/:ref`, `POST /applications/:ref/documents`, `POST /applications/:ref/submit`, `POST /applications/:ref/withdraw`

### Business workspace (`/businesses/:businessId/…`)

| Resource | Endpoints | Permission |
|---|---|---|
| Profile | `GET`, `PATCH /profile`; `PUT /hours`; `PUT /open`; `POST /change-requests` | `business.profile.edit`, `business.settings.manage`, `business.status.toggle`, owner-only |
| Listings | `GET/POST /listings`, `GET/PATCH /listings/:id`, `POST /listings/:id/publish`, `/unpublish`, `/archive`, `POST/PATCH/DELETE /listings/:id/variants…`, `PUT /listings/:id/media` | `listings.*` |
| Inventory | `POST /variants/:id/stock-adjustments`, `GET /inventory?low=1` | `inventory.manage` |
| Orders | `GET /orders?status&cursor`, `GET /orders/:number`, `POST /orders/:number/confirm`, `/start`, `/ready`, `/complete`, `/cancel`, `/record-payment` (OD-16), `/cancellation-request/decide` | `orders.*` |
| Refunds | `POST /orders/:number/refunds`, `GET /refunds` | `refunds.initiate`, `finance.view` |
| Promotions | `GET/POST /promotions`, `PATCH /promotions/:id`, `PUT /promotions/:id/active` | `promotions.manage` |
| Reviews | `GET /reviews`, `PUT /reviews/:id/reply`, `POST /reviews/:id/report` | `reviews.reply` |
| Cases | `GET /cases`, `GET /cases/:ref`, `POST /cases/:ref/messages`, `PATCH /cases/:ref/assignment`, `POST /cases/:ref/escalate`, `POST /cases` (report to IsokoHub) | `cases.*` |
| Staff | `GET /members`, `PATCH /members/:id/permissions`, `POST /members/:id/suspend`, `DELETE /members/:id`, `GET/POST /invitations`, `DELETE /invitations/:id` | `staff.*` |
| Ownership | `POST /representatives`, `POST /ownership-transfer` | owner-only |
| Insight | `GET /analytics/summary?range`, `GET /audit` | `analytics.view`, owner-level |

### Platform (`/admin/…`)

| Resource | Endpoints | Permission |
|---|---|---|
| Applications | `GET /applications`, `GET /applications/:ref`, `POST /applications/:ref/assign`, `/request-info`, `/documents/:id/verify`, `/approve`, `/reject` | `platform.applications.*` |
| Businesses | `GET /businesses`, `GET /businesses/:id`, `POST /businesses/:id/suspend`, `/reinstate`, `/interventions`, `GET/POST /change-requests…` | `platform.businesses.*` |
| Users | `GET /users`, `GET /users/:id`, `POST /users/:id/suspend`, `/reinstate` | `platform.users.*` |
| Catalogue | `POST/PATCH /categories…`, `…/attributes`, `POST /listings/:id/hide`, `/restore` | `platform.categories.manage`, `platform.listings.moderate` |
| Orders and payments | `GET /orders`, `POST /orders/:number/cancel`, `GET /payments?status=REVIEW_REQUIRED`, `POST /payments/:id/resolve`, `GET /refunds`, `POST /refunds/:id/approve`, `/reject` | `platform.orders.*`, `platform.payments.view`, `platform.refunds.approve` |
| Cases | `GET /cases`, `GET /cases/:ref`, `POST /cases/:ref/assign`, `/messages`, `/actions`, `/resolve`, `/escalate-owner` | `platform.cases.*` |
| Moderation | `GET /reports`, `POST /reports/:id/decide`, `POST /reviews/:id/hide`, `/restore` | `platform.reviews.moderate`, `platform.listings.moderate` |
| Staff (owner) | `GET /staff`, `POST /staff/invitations`, `PATCH /staff/:id/permissions`, `POST /staff/:id/suspend`, `DELETE /staff/:id` | owner-only (OD-22) |
| Owner (owner) | `POST /owner/transfer`, `POST /owner/transfer/:id/accept`, `/cancel` | owner / incoming user |
| Governance | `GET /audit`, `GET/PUT /settings/:key` | `platform.audit.view`, `platform.settings.manage` |

### Integration and realtime

| Endpoints | Notes |
|---|---|
| `POST /webhooks/payments/:provider` | Raw body; signature verified; records a `PaymentEvent`; responds quickly; processing happens asynchronously through the outbox |
| `GET /stream` | SSE (existing). Events: `order.*`, `case.*`, `notification.created`, `membership.changed`, `replaced` |
| `GET /health`, `GET /health/db` | `/health/db` restricted to internal or monitoring use (Proposed) |

## 4. Documentation

Route schemas (`zod`) generate an OpenAPI document (for example with `zod-to-openapi`; this is part of the §8 additions in system-architecture). It is published in non-production environments and used by API tests.

## 5. Mapping legacy → target

| Legacy (CampusBite) | Target |
|---|---|
| `GET /vendors`, `/vendors/:id` | `GET /businesses`, `/businesses/:slug(/listings)` |
| `GET /menu/search`, `/menu/categories`, `/menu/popular` | `GET /listings`, `/categories`, `/listings?sort=popular` |
| `GET /vendors/:id/slots` | `GET /businesses/:slug/pickup-availability` |
| `POST /orders` | `POST /checkout/preview` + `POST /checkout` + payment |
| `POST /orders/:id/pay` (simulated) | **Removed.** Provider webhook. |
| `POST /orders/:id/cancel` | `POST /me/orders/:number/cancel` |
| `POST /orders/:id/review` | `POST /me/orders/:number/review` + `POST /uploads` |
| `POST /orders/:id/ease`, `GET /insights` | Per OD-13 (kept until decided) |
| `/vendor/profile`, `/vendor/status` | `/applications…` + `/businesses/:id/profile`, `/open` |
| `/vendor/menu…` | `/businesses/:id/listings…` |
| `/vendor/orders…`, `/vendor/badges` | `/businesses/:id/orders…`, counts in `GET /me` or a `…/summary` endpoint |
| `/vendor/stats` | `/businesses/:id/analytics/summary` |
| `/vendor/reviews…`, `/vendor/promos…` | `/businesses/:id/reviews…`, `/promotions…` |
| `/favorites…` | `/me/favorites…` |
