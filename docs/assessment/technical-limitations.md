# Technical limitations, risks and transformation gaps

Part of the IsokoHub existing-system assessment, December 2026. The status labels (**Source**, **Prior**, **Runtime**, **Decision**) are defined in [current-architecture.md](current-architecture.md#how-to-read-the-status-labels).

**What severity measures here.** It's judged against IsokoHub's target: a public, multi-vendor marketplace. Several items are acceptable in the CampusBite academic prototype and are already listed as known limitations in `README.md` or `AUTHENTICATION.md` §7. Those items are marked **Prior** and cross-referenced rather than re-explained.

**Recommended treatment.** Each item has one. It describes a direction, not a design; the design belongs to the architecture stage.

Those designs are now in [../architecture/](../architecture/), and the roadmap phase that closes each item is in [../implementation/development-roadmap.md](../implementation/development-roadmap.md). Open business decisions use the IDs of the central register ([product-requirements §12](../requirements/product-requirements.md#12-open-business-decisions)), which supersedes the short list in §5 below.

## 1. Limitation register

| ID | Severity | Limitation | Evidence | Impact | Recommended treatment | Status |
|---|---|---|---|---|---|---|
| TL-01 | **Critical** | Local development (and, per the project owner, the Render development app) uses the **shared Neon database**. `npm run db:seed` runs `TRUNCATE … RESTART IDENTITY CASCADE` on every table. `test:smoke` creates real orders. `test:auth` creates and deletes users. `npm run dev` writes whenever someone registers or orders. | `server/.env` (both URLs match a Neon host, checked without reading values); `prisma/seed.js:402`; `scripts/smoke-test.js:8`; `scripts/auth-test.js:293,414` | One routine command can wipe or pollute the shared sample data that both environments depend on | Before any runtime testing, set up an isolated local database (section 3). Later, consider a safety guard in destructive scripts. | Source |
| TL-02 | **Critical** | **Payment is simulated by customer self-confirmation.** "Refund" changes a status only. There are no transaction records and no provider integration. | `routes/student.js:168-185`; `OrderView.vue:167-176`; `student.js:214`; `vendor.js:260` | A real-money launch with this would allow orders to be marked paid without payment | A payment-transaction model and verified provider callbacks. Provider, commission and payouts are **Decision** (deferred). | Source; Prior (README) |
| TL-03 | **High** | **Anyone can become a vendor.** The role comes from the client at registration and Google sign-up. A shop can be created and opened without approval. | `utils/validation.js:44`; `routes/auth.js:111`; `routes/vendor.js:55,90` | Conflicts directly with the agreed vendor-approval requirement | A vendor application and approval workflow; business capabilities granted only after approval | Source; Prior (`AUTHENTICATION.md` §7) |
| TL-04 | **High** | **No platform administration at all:** no owner or admin roles, permissions, moderation, suspension, case handling or audit log | Workflows [§3](existing-workflows.md#3-platform-administration); `schema.prisma:11-14` | Nobody can govern the platform; abuse can't be handled | New platform-governance capability (section 2) | Source |
| TL-05 | **High** | **Uploads go to the API's local disk.** Replaced or removed files are never deleted. The type check trusts the client-declared MIME type. | `middleware/upload.js`; `index.js:31`; `vendor.js:76-88,159-160` | On hosts without persistent disks, images disappear on redeploy (Render disk settings unverified); can't be shared across instances; storage grows without bound | Object storage behind a media abstraction, with ownership and lifecycle | Source; **Runtime** (Render) |
| TL-06 | **High** | **Order state and payment state can disagree.** A vendor can complete a mobile-money order whose payment is `PENDING`, and the customer can then mark it paid after completion. | `vendor.js:252-255`; `student.js:171-176` | Unreliable financial records; disputes have no ground truth | Define the order and payment state rules together during workflow design | Source; **Runtime** to observe |
| TL-07 | **High** | **No automated test can run safely today.** There are no unit tests. Business rules live inside HTTP handlers, so they can only be tested through the database. | `server/package.json` scripts; route files | Changes can't be verified without risking TL-01 | An isolated test database first; then testable service boundaries as code is restructured | Source |
| TL-08 | **High** | **Single-process assumption:** SSE connections and all rate-limit counters are held in memory | `realtime.js:1-35`; `express-rate-limit` default memory store | Can't run more than one API instance; a restart drops live connections and resets limits | Shared pub/sub and rate-limit storage if horizontal scaling is required (architecture) | Source |
| TL-09 | **High** (if unset) | **Rate limits and SSE caps key on `req.ip`.** That's only the client's address if `TRUST_PROXY` is set. Locally it's unset; on Render it's documented but **unverified**. | `index.js:22`; `.env.example:19`; `realtime.js:11-13`; `routes/auth.js:24-51` | If unset behind Render's proxy, all users would share one bucket: about 30 sign-ins per 15 minutes **platform-wide**, 200 live connections in total | Confirm the Render environment setting (read-only check by the project owner) | **Runtime** |
| TL-10 | Medium | **Invalid inputs return 500 instead of 400.** No Prisma error mapping. | [API assessment §4](api-assessment.md#4-validation-gaps); `middleware/errorHandler.js` | Misleading errors; noisy logs; hides real faults | A shared request-validation layer and Prisma-error mapping | Source; **Runtime** |
| TL-11 | Medium | **One user owns exactly one shop, and there are no staff.** Ownership is the only authorisation inside a business. | `schema.prisma:62` (`user_id @unique`); `utils/helpers.js:21`; `stores/shop.js`; `router/index.js:75-83` | Blocks the agreed business-staff and permissions model; touches every vendor endpoint | Separate the business from the user; add membership and permissions (architecture) | Source |
| TL-12 | Medium (High transformation impact) | **The catalogue and orders are food-specific:** `MenuItem` (one price, one image, free-text category), `cuisine`, `prep_minutes`, pickup slots, kitchen statuses | [Database §6–7](database-assessment.md#6-food-specific-and-campusbite-specific-fields) | Can't represent products, services, variants or stock | A new extensible catalogue model; migrate or retire `MenuItem` | Source |
| TL-13 | Medium | **Promo usage accounting is inconsistent.** Vendor cancel doesn't release the use (customer cancel does). Expiry isn't rechecked inside the claim. Usage is linked by the code text, with no foreign key. | `vendor.js:256-261` vs `student.js:218-223`; `helpers.js:66` vs `student.js:107-114`; `schema.prisma:136` | `used_count` drifts; usage stats can be orphaned | Fix along with the promotion redesign | Source; **Runtime** |
| TL-14 | Medium | **The session JWT lives in `localStorage` for 7 days.** Single-device logout doesn't revoke it. | `stores/auth.js:23`; `AUTHENTICATION.md` "Sessions" | An XSS bug could steal sessions; lost devices stay signed in | Revisit session storage and revocation in the security architecture | Prior (documented) |
| TL-15 | Medium | **Sign-in reveals whether an email has an account** (a usability trade-off) | `services/authService.js:18-23` | Accounts can be enumerated, slowed by rate limits | Keep, or change, as a product decision | Prior (documented); **Decision** |
| TL-16 | Medium | **No business notifications:** order events exist only as SSE and toasts while the app is open. No email, SMS or persistent inbox. | `services/email/templates.js` (auth only); `realtime.js` | Vendors miss orders when the app is closed; customers miss updates | Notification capability (architecture); channels are **Decision** | Source |
| TL-17 | Medium | **Scalability:** vendor stats aggregate 30 days in memory; search is unindexed `ILIKE`; `Order.pickup_time` and `created_at` aren't indexed; most lists have no pagination | `vendor.js:297-386`; `catalog.js:207-239`; [Database §3](database-assessment.md#3-constraints-and-indexes-source-0_initmigrationsql159-183-1_auth_email_googlemigrationsql28-34) | Slows as data grows | Indexing, pagination and search strategy in the target architecture | Source |
| TL-18 | Medium | **No account deletion, suspension or anonymisation.** RESTRICT foreign keys block deleting users and vendors who have orders. | `0_init/migration.sql:192-201`; no code path | Can't honour removal requests or remove bad actors | Account-status and retention policy (**Decision**), then the model | Source |
| TL-19 | Medium | **Hours and time handling:** one daily window, no overnight hours; the "closing after opening" check only runs if both times are sent; the server uses Kigali time but the client uses browser time; slots offer today only while orders accept up to 24 hours; `is_open` is a manual toggle | `vendor.js:24-32`; `index.js:18`; `lib/format.js:73-80`; `helpers.js:76-103`; `student.js:62-71` | Wrong "open" badges for visitors outside Kigali time; inconsistent rules | Generic availability model (architecture) | Source; **Runtime** |
| TL-20 | Medium | **Order history reads live catalogue names:** `OrderItem` snapshots the price but not the name | `schema.prisma:157-166`; `student.js:19`; `vendor.js:201` | Renaming or replacing items changes past orders; blocks a clean `MenuItem` replacement | Snapshot item details on order lines in the target model | Source |
| TL-21 | Low | **A forced logout (401) clears only the auth store.** The basket (`cb-cart-v2`) and the vendor `shop` store survive in the tab. | `composables/useApi.js:12-28`; logout buttons in `ShopLayout.vue:55-59`, `VendorLayout.vue:106-111` | The next user in the same tab may see the previous basket or cached shop profile | Clear all user-scoped state on any logout | Source; **Runtime** |
| TL-22 | Low | **Menu items accept any external `http(s)` image URL** | `vendor.js:146` | Hot-linked, unvetted third-party images | Decide as part of the media policy | Source |
| TL-23 | Low | **Order codes use `Math.random` and the `CB-` prefix**; 5 characters | `helpers.js:6-19` | Brand leftover; guessable codes (orders are still protected by ownership checks) | Replace when the order model changes | Source |
| TL-24 | Low | **`sanitizeBody` silently strips `<` and `>` from all JSON text**; multipart bodies bypass it | `middleware/sanitize.js`; `index.js:29` | Alters legitimate text; isn't real XSS protection (Vue escaping is) | Replace with output encoding plus explicit validation | Source |
| TL-25 | Low | **Weak vendor profile validation:** phone is free text; `shop_name` can be blank on update | `vendor.js:19,23` | Poor data quality (seed data even stores "Not publicly listed" as a phone) | Part of the business-profile redesign | Source |
| TL-26 | Low | **Toggle endpoints aren't idempotent** (`/vendor/status`, item availability, promo active) | `vendor.js:90-98,168-177,476-486` | A double click undoes the change | Use explicit set-state requests | Source |
| TL-27 | Low | **`AuthToken` rows are never purged** | `services/authTokens.js` | Table grows without bound | Scheduled cleanup | Source |
| TL-28 | Info | **CampusBite remnants:** package names, `cb-` storage keys, `CB-` codes, `@campusbite.test` seed accounts, "students", "kitchen", "dish" wording (about 20 client files) | [current-architecture §1](current-architecture.md#1-where-this-code-came-from) | Branding inconsistency | Rename during the transformation | Source |
| TL-29 | Info | **Academic evaluation features:** public `/insights`, `checkout_seconds`, `ease_rating` | `catalog.js:127`; `student.js:188` | Not product features | Decide whether to keep any usability metrics (**Decision**) | Source |
| TL-30 | Info | **Inconsistent API response shapes** (bare and wrapped) | [API assessment §1](api-assessment.md#1-conventions) | Friction for new clients | Settle conventions at the architecture stage | Source |
| TL-31 | Info | **`npm audit` reports issues in Prisma CLI tooling**; a fix needs Prisma 7 | `README.md` "Known limitations" | Development tooling only, according to the README | Re-check at dependency-upgrade time | Prior (not re-run) |
| TL-32 | Info | **The local `server/.env` defines `OTP_EXPIRES_IN`, which no code reads** (code reads `EMAIL_VERIFICATION_EXPIRES_IN` and `PASSWORD_RESET_EXPIRES_IN`) | `config/env.js:57-60`; key names in local `.env` | Confusing configuration | Remove when the owner next edits `.env` | Source |

## 2. Transformation gap analysis

For each area, the analysis covers what exists today, what IsokoHub requires (from the agreed direction), what can be reused, what needs modification, what is new, and the dependencies and migration risks. Deferred decisions stay deferred.

### 2.1 Identity, accounts and roles

| | |
|---|---|
| **Exists** | `User` with email/password, verification, reset, Google, `token_version` revocation; `role` is `STUDENT` or `VENDOR`. A robust authentication stack with its own test script (not run here). |
| **Requires** | Customers; one exclusive platform owner; platform administrators; vendor applicants; business employees with individual accounts |
| **Reuse** | All credential and verification logic, `AuthToken`, the email service, session revocation |
| **Modify** | Customer role naming (`STUDENT`); role assignment at sign-up (currently client-chosen) |
| **New** | Role and permission assignments separate from the single `role` column; a way to establish the exclusive owner |
| **Risks** | `role` is embedded in the JWT payload (`utils/session.js:9`) and checked in 6 server and 17 client places. `Order.cancelled_by` reuses `Role`. Existing tokens carry the old role values. |

### 2.2 Platform governance and administration

| | |
|---|---|
| **Exists** | Nothing |
| **Requires** | The owner assigns granular permissions to platform administrators; IsokoHub handles platform investigations and escalations; the owner intervenes only exceptionally; platform permissions are separate from business permissions |
| **Reuse** | `authenticate` middleware; the UI kit (dialogs, toasts, tables in the vendor layout) |
| **Modify** | `requireRole` (fixed role list) needs to become permission-based checks |
| **New** | Admin area (API and UI), permission model, audit log, user and business status controls |
| **Risks** | Every existing route assumes two roles. A third, privileged actor needs careful separation, so admin powers don't leak into business permissions. |

### 2.3 Vendor applications, businesses and representatives

| | |
|---|---|
| **Exists** | Self-service vendor role → `POST /vendor/profile` creates a live `Vendor` immediately |
| **Requires** | An application from the business owner or an authorised representative; approval before operating |
| **Reuse** | Profile fields and the image upload flow, as a starting point |
| **Modify** | `Vendor` must gain a lifecycle (applied, approved, suspended…); public listings must filter by it (`GET /vendors` returns every row today) |
| **New** | Application record, representative relationship, review decisions |
| **Risks** | `Vendor.user_id @unique` couples the business to one login. Existing `Vendor` rows (sample data) have no approval state, so a migration decision is needed for them. Whether one owner may hold several businesses, and whether businesses can have branches, are **deferred decisions**: the model shouldn't settle them by accident. |

### 2.4 Business employees and permissions

| | |
|---|---|
| **Exists** | Nothing. Only the owner account can act for a shop. |
| **Requires** | Businesses invite employees, who have individual accounts and business-scoped permissions |
| **Reuse** | `AuthToken`-style hashed one-time secrets could back invitations; the email service |
| **Modify** | `requireVendor` (owner lookup) and every `/vendor/*` handler; the `shop` store and router `needsShop` guard; realtime recipients (`vendor.user_id`) |
| **New** | Membership and permission model, invitation flow, per-action authorisation |
| **Risks** | The widest change in the backend: all 19 vendor endpoints are affected |

### 2.5 Catalogue (products and services)

| | |
|---|---|
| **Exists** | `MenuItem`: name, one integer price, free-text category, one image, available or archived flags |
| **Requires** | Extensible categories, product and service listings, variants, inventory, multiple images, future business types |
| **Reuse** | The archive-instead-of-delete pattern; the ownership-check pattern; menu-management UI patterns |
| **Modify** | Public catalogue endpoints (`/vendors/:id`, `/menu/*`) and the search approach |
| **New** | Category structure, listing model with types, variants, inventory, media |
| **Risks** | `OrderItem → MenuItem` RESTRICT foreign key, live name reads (TL-20) and 10 frontend files using `menu_item_id`. Stats and "popular" queries are built on `OrderItem.menu_item_id`. |

### 2.6 Cart, checkout and orders

| | |
|---|---|
| **Exists** | Client-side single-vendor basket; server-side recomputed prices; Serializable order transaction; kitchen status machine; conditional updates against races |
| **Requires** | Multi-vendor checkout producing vendor-specific orders |
| **Reuse** | Server-side pricing, line-price snapshots, conditional-write concurrency patterns, order codes (renamed), customer and vendor order views as UI references |
| **Modify** | Status set and wording; slot and pickup coupling; basket rules in `stores/cart.js` |
| **New** | Checkout grouping above vendor orders; possibly a server-side cart (architecture) |
| **Risks** | `Order.vendor_id` is single. Realtime, stats and promos all assume one order = one vendor. Existing orders would need mapping into any new grouping. |

### 2.7 Payments, refunds and payouts

| | |
|---|---|
| **Exists** | Simulated: `payment_status` flags on `Order` (TL-02, TL-06) |
| **Requires** | Payment verification, refunds and payouts |
| **Reuse** | Little beyond the method selection and phone-validation UI |
| **Modify** | Move payment state out of `Order` into its own records |
| **New** | Transactions, refunds, payouts, reconciliation |
| **Risks** | **Decision:** provider, commission and payout model are deferred. Existing `PAID` and `REFUNDED` values in sample data aren't backed by any real transaction. |

### 2.8 Fulfilment (pickup and delivery)

| | |
|---|---|
| **Exists** | Same-day pickup in 10-minute slots with per-slot capacity |
| **Requires** | Pickup and delivery foundations |
| **Reuse** | Capacity-check concurrency pattern |
| **Modify** | Generalise beyond food prep time and daily windows (TL-19) |
| **New** | Fulfilment method on orders; addresses and delivery details if delivery is in scope |
| **Risks** | **Decision:** delivery arrangements are deferred |

### 2.9 Reviews, favourites and promotions

| | |
|---|---|
| **Exists** | Order-based shop reviews with photos and vendor replies; shop favourites; per-vendor percentage promos |
| **Requires** | (Not specified in the agreed direction beyond marketplace norms) |
| **Reuse** | Mostly as-is |
| **Modify** | Review reporting and moderation hooks (ties into support cases); promo accounting fixes (TL-13) |
| **New** | Possibly listing-level reviews or favourites (**Decision**) |
| **Risks** | `Vendor.rating_*` stored copies must stay in sync |

### 2.10 Customer reports and support cases

| | |
|---|---|
| **Exists** | Nothing. The only channels are the vendor's phone number and review replies. |
| **Requires** | A customer reports to the vendor, IsokoHub or both. A report to both is **one central case** with linked recipient assignments. IsokoHub handles platform-level investigation and escalation. The owner intervenes exceptionally. |
| **Reuse** | Order ownership checks (a case about an order); email service; realtime events |
| **New** | Case model, recipient assignments, messages, escalation, status history, permissions for business staff and platform admins |
| **Risks** | Depends on the platform-admin and business-staff permission models existing first |

### 2.11 Notifications, media, realtime and audit

| | |
|---|---|
| **Exists** | Authentication emails; SSE order events; local-disk images; no audit |
| **Requires** | (Implied by approval, cases and staff features) notifications for applications, cases and orders; a reliable media store; audit logs |
| **Reuse** | Email-service layering, SSE client and server patterns, `useLive`/`usePolling` |
| **Modify** | Realtime recipients beyond `vendor.user_id`; storage location of uploads |
| **New** | Persistent notifications, audit log, media abstraction |
| **Risks** | Single-process assumptions (TL-08); Render storage behaviour (TL-05) |

## 3. Testing and verification

### Existing scripts (Source)

| Script | Touches the database? | What it does |
|---|---|---|
| `npm run db:check` | Connects; read-only queries | Compares `DATABASE_URL` and `DIRECT_URL` |
| `npm run db:status` | Connects; read-only | Prisma migration status |
| `npm run db:backup` | Connects; read-only (`pg_dump`) | Dump written outside the repo |
| `npm run test:auth` | **Writes:** creates and deletes `authtest+…@example.test` users and tokens | Starts its own API instance using `server/.env`; 92 `check()` calls (AUTHENTICATION.md says 91) |
| `npm run test:smoke` | **Writes:** creates two orders, a review with a photo, an ease rating and a cancellation | Needs the demo seed and a running API |
| `npm run db:seed` | **Destructive:** truncates every table | Demo data |
| `npm run db:seed:nearby` | **Writes:** upserts directory listings | |
| `db:deploy`, `db:baseline`, `db:new` | Schema and migration history | |

There are no frontend tests, unit tests or CI configuration in the repository.

### Minimum isolated setup for runtime verification (not created; needs approval)

1. A local PostgreSQL instance (native or Docker) with an empty database.
2. Point commands at it **without editing `server/.env`**, by setting `DATABASE_URL` and `DIRECT_URL` in the shell for each command. The installed `dotenv` 18.0.10 doesn't overwrite variables that are already set unless `override` or `DOTENV_OVERRIDE` is used (its README, `server/node_modules/dotenv/README.md:500,634`). Neither is set in the code or the local `.env`.

   **Still unverified:** whether the Prisma CLI (`db:deploy`, `db:status`) behaves the same way when it loads `.env` itself. Confirm with `npm run db:check` and `npm run db:status` against the local URL before any write.
3. Then: `db:deploy` → `db:seed` → `test:auth` → `test:smoke` → a manual walkthrough of [existing-workflows.md](existing-workflows.md) → probes for TL-06, TL-10, TL-13, TL-19 and TL-21.
4. Brevo and Google stay off (console email mode) unless real-delivery testing is explicitly approved.

## 4. Remaining investigation gaps

- Nothing has been runtime-verified (see section 3).
- **Render configuration:** `TRUST_PROXY`, `NODE_ENV`, build command, persistent disk and service plan (TL-05, TL-09).
- **Neon:** schema, recorded migration history and data volume. Needs a separate, approved, read-only assessment.
- **Frontend:** screens weren't reviewed one by one for accessibility, responsiveness and error and empty states. Only their logic was read.
- **`PROJECT_BLUEPRINT.md` and `DEVELOPMENT_ROADMAP.md`:** not compared line by line with the code; treated as historical.

## 5. Business decisions still open

These were deferred in the agreed direction:
- whether one owner may run multiple independent businesses
- multiple branches in the first release
- the payment provider
- commission
- the payout model
- delivery arrangements

These came out of this assessment:
1. Fate of the existing Neon sample data and CampusBite order history: migrate, archive or discard.
2. Account deletion, suspension and data-retention rules for customers, businesses and employees.
3. Refund and cancellation policy: platform-wide, per business, or per category.
4. Categories that need to launch first, and whether services need booking or scheduling.
5. Whether sign-in should keep revealing which emails are registered (TL-15).
6. Whether reviews and favourites extend to individual listings.
7. Whether any usability metrics (`/insights`) remain public.
8. Which notification channels (email, SMS, in-app) are required for orders, applications and cases.
