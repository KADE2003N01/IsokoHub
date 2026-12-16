# Target system architecture

| | |
|---|---|
| **Status** | **Proposed**, for owner review, 2026-12-09. Nothing in this folder is implemented yet. |
| **Current system** | [../assessment/current-architecture.md](../assessment/current-architecture.md) |
| **Requirements** | [../requirements/](../requirements/) |
| **Companions** | [database-design.md](database-design.md), [api-design.md](api-design.md), [authorization-design.md](authorization-design.md), [infrastructure.md](infrastructure.md) |

## 1. Principles

1. **Keep the application stack:** Vue 3 SPA + Pinia + Vite + Tailwind; Node.js + Express 5; Prisma; PostgreSQL. Render + Neon are the current development hosting and are **proposed** for the first release; production hosting needs owner approval (A-08). The additions in §8 each have a stated reason.
2. **Modular monolith.** One deployable API, organised into domain modules with explicit boundaries. Microservices aren't justified at this size.
3. **Deny by default.** Every route declares its context and permission ([authorization-design.md](authorization-design.md)).
4. **The server decides.** Prices, stock, hours, permissions and payment state are computed on the server only.
5. **State changes are transactional and emit events** through an outbox, so notifications, realtime and audit never drift from the data.
6. **Evolve, don't rewrite.** Reuse proven CampusBite parts (authentication, email service, concurrency patterns, UI kit); replace the food- and single-shop-specific parts step by step ([../implementation/development-roadmap.md](../implementation/development-roadmap.md)).
7. **One API and business-logic path across database environments.** A centralized startup configuration selects Local PostgreSQL, Neon Testing or Neon Production for the existing Prisma client. Local mode defaults to Local PostgreSQL and remains usable without internet. Database selection is separate from synchronization, which runs through a distinct engine with strict environment boundaries ([infrastructure.md §3.1–3.3](infrastructure.md#31-runtime-database-selection-and-offline-operation)).

## 2. Context

```
                         ┌──────────── Vue SPA (Render static) ─────────────┐
 Customers / Visitors ──▶│ Storefront   │ Business workspace │ Admin console │
 Business members     ──▶│ (/)          │ (/business/:id/…)  │ (/admin/…)    │
 Platform staff/owner ──▶└──────────────────────┬───────────────────────────┘
                                                │ HTTPS JSON + SSE
                                                ▼
 ┌──────────────────────── Express API (Render web service) ───────────────────────┐
 │ middleware: request-id · logging · helmet · cors · body limits · auth · rate limit│
 │ modules: identity · governance · business · catalog · cart-checkout · orders ·    │
 │          payments · fulfilment · engagement · support · notifications · media ·   │
 │          audit                                                                    │
 └──────┬──────────────────┬──────────────────┬──────────────────┬──────────────────┘
        │ Prisma           │ outbox           │ adapters         │ signed URLs
        ▼                  ▼                  ▼                  ▼
   PostgreSQL (Neon)   Worker (Render        Brevo email,      Object storage
                       background worker):   payment provider  (S3-compatible, OD-21)
                       jobs, notifications,  (OD-03), SMS
                       reconciliation        (OD-12)
                                 ▲
                   Payment provider webhooks ──▶ API /webhooks/payments/:provider
```

## 3. Backend structure

### 3.1 Modules

| Module | Responsibility | Grows from (CampusBite) |
|---|---|---|
| `identity` | Accounts, verification, sessions, password, Google, account status, profile, agreement versions and acceptances | `routes/auth.js`, `services/authService.js`, `authTokens.js`, `googleOAuth.js` (**reuse**) |
| `governance` | Platform owner, staff, platform permissions, invitations, settings | new |
| `business` | Applications, verification, businesses, locations, hours, memberships, business permissions, invitations | `routes/vendor.js` profile parts (**replace**) |
| `catalog` | Categories, attributes, listings, variants, inventory, search | `routes/catalog.js`, menu parts of `vendor.js` (**replace**) |
| `cart-checkout` | Server cart, checkout orchestration, reservations, promotion claims | `POST /orders` logic (patterns **reuse**) |
| `orders` | Order lifecycle, status history, business order board | `student.js` / `vendor.js` order routes (**generalise**) |
| `payments` | Provider adapters, transactions, webhooks, refunds, reconciliation; payouts later (OD-04) | new (replaces the simulated `/pay`) |
| `fulfilment` | Pickup details and capacity; delivery later (OD-05) | `utils/helpers.js` slots (**generalise**) |
| `engagement` | Reviews, replies, moderation flags, favourites, promotions | review, favourite and promo code (**reuse and extend**) |
| `support` | Cases, recipients, messages, escalation, case actions | new |
| `notifications` | In-app notifications, email/SMS dispatch, preferences, realtime fan-out | `services/email/*`, `realtime.js` (**reuse**) |
| `media` | Upload policy, object storage, signed URLs, image variants, cleanup | `middleware/upload.js` (**replace** the storage) |
| `audit` | Append-only audit log writer and queries | new |

### 3.2 Layering inside a module

```
routes (HTTP: parse, validate schema, declare context + permission)
   → service (business rules, transactions, emits events)
      → repository/Prisma queries (data access only)
```

- Validation uses declarative schemas at the route boundary (§8).
- Services never read `req`. They receive an explicit **actor context**: `{ userId, capacity, businessId?, permissions }`.
- Services are unit-testable with a test database ([testing-strategy.md](../implementation/testing-strategy.md)).
- Cross-module calls go through service functions, never through another module's tables. Exception: read-only joins for listing pages.
- Errors are domain errors with codes, mapped to HTTP by one handler. Prisma errors P2002, P2003 and P2025 are mapped to 409, 400 and 404 (fixes TL-10).

### 3.3 Proposed directory layout

```
server/src/
  app.js              (middleware order, router mounting)
  index.js            (start-up)
  config/             (env.js – kept)
  platform/           (shared: http errors, validation, authz, audit writer, outbox, logger, db)
  modules/<module>/   routes.js, service.js, repo.js, schemas.js, events.js, permissions.js
  worker/             (job runner entry; job handlers by module)
  scripts/            (owner bootstrap, break-glass, safe-db guard, seeds)
```

### 3.4 Request pipeline (target order)

1. Request ID and structured logger.
2. `helmet`, `cors` (allow-list).
3. Raw body for `/webhooks/*` only; otherwise JSON with a size limit.
4. `authenticate`: verify the access token and load the account with its status and `token_version`.
5. Rate limits, keyed per user when signed in and per IP otherwise.
6. **Route-level context and permission guard.**
7. Schema validation.
8. Handler → service.
9. Error mapper.

`sanitizeBody`, which strips `<` and `>`, is retired in favour of output encoding and validation (TL-24).

## 4. Frontend structure

One Vue SPA with three route areas, each code-split:

| Area | Routes | Layout | Store use |
|---|---|---|---|
| Storefront | `/`, `/c/:category`, `/l/:listing`, `/b/:business`, `/cart`, `/checkout`, `/orders…`, `/account…`, `/help/cases…` | `StoreLayout` (evolves `ShopLayout`) | `session`, `cart`, `notifications` |
| Business workspace | `/business/:businessId/…` (overview, orders, listings, inventory, promotions, reviews, cases, staff, settings, finance) | `BusinessLayout` (evolves `VendorLayout`) | `session`, `businessContext` |
| Admin console | `/admin/…` (applications, businesses, users, catalogue, orders, payments, cases, moderation, staff [owner], audit, settings) | `AdminLayout` (new) | `session` |
| Apply | `/apply…` | `StoreLayout` | `session` |

- **Session and capabilities.** `GET /me` returns the account, its status, its memberships (business ID, name, kind, permissions) and the platform capability (staff permissions, owner flag). Guards and menus are driven by this data; the backend still enforces every rule.
- **API layer.** One Axios instance, kept, plus per-domain API modules (`api/catalog.js`, `api/orders.js` …) instead of calls scattered through pages. 401 → sign-out (today); a refresh-token attempt first if AD-07 is approved.
- **User-scoped state** (cart, business context, notifications) is reset on sign-out, forced sign-out and business switch (fixes TL-21).
- **Kept UI pieces:** `components/ui/*` (confirm, modal, toast, lightbox, stars, empty state, theme), `useRealtime`, `useLive`, `usePolling`, the authentication views and components. Food-specific components (`DishRow`, `PickupSlots`, `ShopForm` `CUISINES`, kitchen `STATUS` copy) are replaced.

## 5. Events, jobs and realtime

**Transactional outbox:**
- Services write an `OutboxEvent` row in the same database transaction as the state change, for example `order.placed`.
- A **worker** process claims events (`SELECT … FOR UPDATE SKIP LOCKED`) and dispatches them to handlers:
  - notifications (in-app rows and email)
  - realtime publish
  - search or denormalised updates (business rating)
  - webhooks out (future)
- Handlers are idempotent, keyed by the event ID.

**Scheduled jobs**, run by the same worker on intervals:
- expire stock reservations and unpaid orders
- auto-cancel unconfirmed orders
- poll pending payments with the provider
- expire invitations
- purge used authentication tokens (TL-27)
- clean up orphaned media
- case SLA timers (OD-23)

**Realtime:**
- Keep SSE (`/api/v1/stream`, `fetch`-based client).
- Channels are derived on the server from the session:
  - `user:{id}`
  - `business:{id}`, for members with `orders.view` or `cases.view`
  - `platform:cases`, for staff with permission
- **Single instance first.** For more than one API instance, realtime fan-out moves to PostgreSQL `LISTEN/NOTIFY`, which avoids new infrastructure, or to Redis if load requires it. The SSE connection limits from `realtime.js` are kept.
- **Rate-limit state:** in memory while there's one instance; a shared store (PostgreSQL or Redis) before scaling out (TL-08).

The worker and the API share the codebase. The worker runs as a separate Render background worker; locally it can run in the same process behind a flag.

## 6. External integrations (adapter interfaces)

| Port | First implementation | Notes |
|---|---|---|
| `EmailSender` | Brevo (existing `brevoClient.js`) | Console sender in development (existing) |
| `PaymentProvider` | `SandboxProvider` (non-production only), then the chosen provider (OD-03) | Interface: `createPayment`, `getPaymentStatus`, `refund`, `getRefundStatus`, `verifyWebhook`. Amounts in integer minor units with a currency. |
| `ObjectStorage` | S3-compatible client (provider OD-21) | Public bucket or prefix for listing and business images; private for evidence and case attachments; signed URLs |
| `SmsSender` | none until OD-12 | |
| `OAuthProvider` | Google (existing) | |

## 7. Cross-cutting concerns

- **Money:** integer minor units plus an ISO currency code on every amount (RWF first; A-01).
- **Time:** stored in UTC. Business-local decisions use the business time zone (default `Africa/Kigali`).
- **Identifiers:** integer primary keys internally, as today. Public references for orders and cases are random, non-sequential codes (replacing `CB-` with `Math.random`; TL-23).
- **Idempotency:** an `Idempotency-Key` header for checkout, payment initiation, refunds and invitation creation, stored per user and endpoint for 24 h.
- **Pagination:** cursor-based for feeds and lists; page-based where totals are needed in admin tables.
- **Logging:** structured JSON, request ID, user ID, business ID or capacity. Never secrets, tokens, document contents or full payment payloads.
- **Configuration:** `config/env.js` stays the single validated source (existing pattern).

## 8. Stack additions (each needs approval before it is installed)

| Addition | Reason | Alternative considered |
|---|---|---|
| Schema validation library (`zod`) | Removes the class of 500-on-bad-input bugs (TL-10); one schema serves validation and documentation | Hand-written validators (current) don't scale to about 150 endpoints |
| S3-compatible SDK + object storage service | Persistent media and private documents (TL-05); required for application evidence | Render persistent disk: single instance and no signed URLs |
| Structured logger (`pino`) | Request tracing; needed to operate payments and cases | `console` (current) |
| Test runner (`vitest`) + HTTP test client (`supertest`) | No automated test harness exists (TL-07) | `node:test`, workable but with fewer conveniences |
| Error monitoring (for example Sentry) | Production fault visibility | Logs only; **optional**, owner's choice |

No change of framework, ORM or database is proposed.

## 9. Key architectural decisions (proposed)

| ID | Decision |
|---|---|
| AD-01 | Modular monolith, with a separate worker process from the same codebase |
| AD-02 | Account / membership / platform-staff separation; no `role` column on the user ([authorization-design.md](authorization-design.md)) |
| AD-03 | Checkout → one order per business; payment scope selectable by OD-04 |
| AD-04 | Payment state only from verified provider events; sandbox adapter barred in production |
| AD-05 | Transactional outbox for events, notifications, realtime and audit side effects |
| AD-06 | Object storage behind a `media` module; documents private by default |
| AD-07 | Short-lived access token plus rotating refresh token in an httpOnly cookie; `token_version` revocation kept. **Needs owner approval;** until then the current authentication ([AUTHENTICATION.md](../AUTHENTICATION.md)) stays. |
| AD-08 | Keep `/api/v1`, replace endpoints per phase, and retire legacy paths ([api-design.md §1](api-design.md#1-versioning-and-evolution)) |
| AD-09 | Expand-and-contract database migrations; the legacy CampusBite data path depends on OD-08 |
| AD-10 | Strict environment separation and a database-safety guard on every write-capable script ([infrastructure.md](infrastructure.md)) |
| AD-11 | One existing API/service layer and one Prisma client per process; select exactly one database at startup. Local mode defaults to Local PostgreSQL. Synchronization is a separate engine; Testing data can never flow to Production ([infrastructure.md §3](infrastructure.md#3-environments)). |
