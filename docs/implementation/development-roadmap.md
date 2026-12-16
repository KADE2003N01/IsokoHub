# IsokoHub development roadmap

| | |
|---|---|
| **Status** | **Proposed**, 2026-12-09. Phases have no calendar dates; each one ends with review and owner approval. |
| **Inputs** | [requirements](../requirements/), [workflows](../workflows/), [architecture](../architecture/), [assessment](../assessment/) |
| **Testing** | [testing-strategy.md](testing-strategy.md) |
| **Note** | `DEVELOPMENT_ROADMAP.md` at the repository root is the original CampusBite plan, kept for history |

## Dependency overview

```
P0 Safety & engineering foundation
 └─▶ P1 Identity, governance core & audit
      └─▶ P2 Shared services: media storage, outbox/worker, notifications
           └─▶ P3 Business onboarding (applications, approval, Business entity)
                └─▶ P4 Business workspace & staff permissions
                     └─▶ P5 Catalogue & inventory
                          └─▶ P6 Cart, checkout & orders (sandbox payments)
                               ├─▶ P7 Real payments & refunds        [needs OD-03, OD-04, OD-07]
                               ├─▶ P8 Fulfilment (pickup → delivery) [delivery needs OD-05]
                               └─▶ P9 Support cases & disputes
                                    └─▶ P10 Reviews, promotions, moderation (generalised)
                                         └─▶ P11 Launch readiness
```

**Ordering rationale:**
- No business feature before safe testing exists (P0).
- No business data before authorisation and audit (P1).
- No applications before private document storage (P2).
- No catalogue before approved businesses with staff (P3–P4).
- No orders before listings (P5).
- No real money before the order model and the provider decisions (P6 → P7).
- No cases before the orders, businesses and platform permissions they refer to (P9).

**Each phase replaces its legacy CampusBite endpoints and screens** ([api-design §1](../architecture/api-design.md#1-versioning-and-evolution)). The application stays runnable at the end of every phase.

---

## P0 Safety and engineering foundation

| | |
|---|---|
| **Objective** | Make it safe and fast to change the code. Protect shared Neon data. |
| **Features** | Local PostgreSQL setup; database-safety guard on every write-capable script; test harness (unit + API) on an isolated test database; module skeleton (`platform/` shared layer); schema validation layer; Prisma-error mapping; structured logging with request IDs; CI pipeline; first rebranding pass of package names and `cb-` keys |
| **Dependencies** | Owner approval for: new dev dependencies ([system-architecture §8](../architecture/system-architecture.md#8-stack-additions-each-needs-approval-before-it-is-installed)); pointing local `.env` at local PostgreSQL ([infrastructure §4](../architecture/infrastructure.md#4-database-environments-and-safety)) |
| **Reuse** | `config/env.js`; `scripts/auth-test.js` and `smoke-test.js`, run **only** on the local database to establish a runtime baseline of current behaviour |
| **New** | `assert-safe-db`, test DB lifecycle, validation middleware, error mapper, logger, CI |
| **Security** | Guard refuses Neon and production hosts; secrets never in logs |
| **Testing** | Guard unit tests (refusal cases); baseline: existing auth and smoke suites green on local |
| **Acceptance** | No script can write to a non-allow-listed database. CI runs tests on an ephemeral database. Validation-gap 500s (TL-10) return 400 or 404. |
| **Evidence** | CI run log; guard test output; baseline test report; a list of runtime-confirmed or refuted assessment findings |

## P1 Identity, platform governance core and audit

| | |
|---|---|
| **Objective** | Replace the single-role model with account + capabilities. Establish the platform owner, staff permissions, the authorisation guard and the audit log. |
| **Features** | `User.status`; registration without a role (fixes TL-03); **if approved:** sessions with refresh tokens (AD-07), step-up and a second factor for platform staff (FR-ACC-06), otherwise the existing authentication is kept; `guard()` and permission registry; route-declaration check; `PlatformOwner` bootstrap script; staff invitations and permission grants (owner only, OD-22); owner transfer; break-glass script (OD-17); `AuditLog`; `GET /me` capabilities; versioned legal documents and customer Terms acceptance (FR-LEG-01/03/04, placeholder text only; acceptance point per OD-24 default); frontend session store, refresh flow, store resets on logout (TL-21); minimal admin console shell (staff, audit); legacy data path decided (**OD-08**) and its migration plan |
| **Dependencies** | P0. Decisions: OD-08 must be decided in this phase; OD-10, OD-17 and OD-22 proceed on their defaults ([§12](../requirements/product-requirements.md#12-open-business-decisions)). |
| **Reuse** | Whole authentication stack, `AuthToken`, email service, `token_version` |
| **New** | Governance module, guard, audit; sessions and MFA only if approved |
| **Security** | No self-grant; owner protections; all mutations audited; token migration forces re-login |
| **Testing** | Policy unit tests (R-P1–R-P5); authorisation matrix for every new route; single-owner race test; refresh-token reuse detection (if AD-07 is approved) |
| **Acceptance** | WF-ADM-01, 02, 10, 11 (and 12 drilled locally) meet their acceptance criteria. A registration records the accepted Terms version and time (BR-LEG-01/03). No route is mounted without a guard. CampusBite roles still work through a temporary compatibility mapping until P3/P4 remove them. |
| **Evidence** | Test reports; owner bootstrap and transfer demonstration on local; audit entries |

## P2 Shared services: media, outbox and worker, notifications

| | |
|---|---|
| **Objective** | Provide the infrastructure that onboarding, catalogue, orders and cases rely on |
| **Features** | `media` module with object storage (public and private, signed URLs, server-side type sniffing, size limits, orphan cleanup) (TL-05); `OutboxEvent` + worker + scheduled jobs (token purge TL-27); `Notification` (in-app) + email dispatch via outbox; realtime channels per user, business and platform; idempotency records |
| **Dependencies** | P1; OD-21 (storage provider), OD-12 (channels; email + in-app can proceed) |
| **Reuse** | `brevoClient.js`, email templates; `realtime.js` connection management; `useRealtime`/`useLive` |
| **New** | Storage adapter, worker process, outbox, notifications UI |
| **Security** | Private objects never publicly addressable; signed-URL expiry; upload authorisation per purpose |
| **Testing** | Storage adapter against a local S3-compatible emulator (for example MinIO) or a mock; outbox idempotency; job tests with a fake clock |
| **Acceptance** | An uploaded private document is readable only through an authorised signed URL. Events are delivered exactly once to handlers (idempotent). The worker runs separately. |
| **Evidence** | Integration test reports; staging check with the real bucket |

## P3 Business onboarding

| | |
|---|---|
| **Objective** | Only approved businesses exist and sell |
| **Features** | `BusinessApplication` (owner or representative), seller agreement acceptance (FR-LEG-02, BR-LEG-02), documents (OD-06 as configuration), review queue, approve, reject, request information, conflict-of-interest rule; `Business`, `BusinessLocation`, `BusinessHours`, `BusinessMembership(OWNER/REPRESENTATIVE)` created on approval; suspension and reinstatement; legacy `Vendor` → `Business` migration or clean start (OD-08); retire `/vendor/profile`, `/vendor/status`, `SetupView` |
| **Dependencies** | P2 (private documents, notifications); OD-01 (rule), OD-06 (before launch) |
| **Reuse** | `ShopForm` / settings UI patterns; vendor layout shell |
| **New** | Application flows (WF-BIZ-01/02, WF-ADM-03/04/05), admin queue UI |
| **Security** | Document access logged; approval atomic; step-up on suspension (if approved) |
| **Testing** | Application state machine; authorisation matrix (applicant vs reviewer vs decider); suspension effects |
| **Acceptance** | WF-BIZ-01, WF-BIZ-02, WF-ADM-03, WF-ADM-04, WF-ADM-05 acceptance criteria. Self-service shop creation is gone. No application is submitted or approved without a recorded seller agreement acceptance. |
| **Evidence** | End-to-end test of apply → approve → business visible-but-paused |

## P4 Business workspace and staff permissions

| | |
|---|---|
| **Objective** | Businesses operate through individual members with business-scoped permissions |
| **Features** | Business context in URLs and stores; context switcher; invitations (WF-BIZ-07); permission presets; member suspension and removal; representatives and ownership transfer (WF-BIZ-08); owner-level invariant; business audit view; all existing vendor screens moved under `/business/:businessId` and onto `guard()` (removes `requireVendor`, the `Vendor.user_id @unique` assumption) |
| **Dependencies** | P3 |
| **Reuse** | `VendorLayout` → `BusinessLayout`; existing vendor views as starting points |
| **New** | Membership management API and UI |
| **Security** | R-B1–R-B4; immediate revocation incl. realtime disconnect |
| **Testing** | Matrix: every business permission × every business route; cross-business access attempts; invariant tests |
| **Acceptance** | A member sees and does exactly what was granted. Removing a member blocks the next request. A business can't lose its last owner-level member. |
| **Evidence** | Matrix test report; demo with two businesses sharing one member |

## P5 Catalogue and inventory

| | |
|---|---|
| **Objective** | An extensible product and service catalogue across businesses |
| **Features** | Category tree + attributes (admin, WF-ADM-06; seed per OD-18); listings (product or service), variants, images, lifecycle, moderation (WF-ADM-07 for listings); inventory with adjustments; storefront browse, search (PostgreSQL full-text search) and listing pages; `MenuItem` migration or retirement; retire `/menu/*`, `/vendors/*` |
| **Dependencies** | P4 (permissions), P2 (media); OD-02 (single location assumed), OD-14 (services without booking), OD-18 |
| **Reuse** | Archive pattern; storefront UI kit; `FoodImage` behaviour (renamed) |
| **New** | Catalogue module, search indexes, storefront pages |
| **Security** | Only `ACTIVE` business + `PUBLISHED` + `VISIBLE` listings public; attribute validation |
| **Testing** | Attribute validation; visibility rules; search relevance smoke tests; performance check on a seeded volume |
| **Acceptance** | WF-CUS-04, WF-CUS-05, WF-BIZ-05 acceptance criteria. No food-specific field required for any category. |
| **Evidence** | Seeded multi-category demo (fashion, electronics, groceries, food, services) |

## P6 Cart, checkout and orders

| | |
|---|---|
| **Objective** | Multi-vendor buying with correct orders, stock and promotions |
| **Features** | Server cart + merge; checkout preview and idempotent checkout; reservations; one order per business; order lifecycle and history; business order board (live); customer order pages; cancellation rules; auto-expiry jobs; promotion redemption fixes (TL-13); **sandbox payment adapter** and payment transactions; refund records and sandbox refund execution, driven by a configurable placeholder rule for testing only (not an approved refund policy; OD-07); **remove the simulated `/orders/:id/pay`** (TL-02); pickup fulfilment (generic); retire legacy order endpoints |
| **Dependencies** | P5; OD-16 (pay at fulfilment), OD-07 (post-confirmation cancellation, a default until decided) |
| **Reuse** | Serializable transaction + conditional-update patterns (`routes/student.js`); order board and timeline UI concepts; SSE |
| **New** | `cart-checkout`, `orders`, `payments` (sandbox) modules |
| **Security** | Server-side pricing; idempotency; no client-driven payment state |
| **Testing** | Concurrency tests (oversell, double submit, race on confirm or cancel); lifecycle transition table tests; sandbox webhook replay |
| **Acceptance** | WF-ORD-01–06 acceptance criteria (with sandbox). An order can't complete unpaid (BR-ORD-05). A service order completes without a pickup or delivery step (marketplace-and-orders §3). |
| **Evidence** | Concurrency test report; end-to-end two-business checkout demo |

## P7 Real payments and refunds

| | |
|---|---|
| **Objective** | Verified money movement |
| **Features** | Provider adapter (OD-03) with webhook verification and status polling; payment scope per OD-04; real provider refunds, customer refund requests and the approval policy (WF-ORD-07, OD-07); finance queues (`REVIEW_REQUIRED`, failed refunds); reconciliation job; payouts and ledger **only if OD-04 decides** |
| **Dependencies** | P6; **OD-03, OD-04, OD-07 (blocking)**; provider sandbox account |
| **Reuse** | Payment method UI; phone validation |
| **New** | Provider adapter, refunds, finance admin UI |
| **Security** | Webhook signature + server-side verification; amount checks; step-up for refund approval (if approved); secrets per environment |
| **Testing** | Contract tests against the provider sandbox; replay and duplicate webhook tests; failure injection |
| **Acceptance** | No path marks payment without provider confirmation. Refunds are reflected only after provider confirmation. |
| **Evidence** | Staging transactions against the provider sandbox |

## P8 Fulfilment

| | |
|---|---|
| **Objective** | Generic pickup now; delivery when decided |
| **Features** | Pickup capacity and time selection per business (optional); pickup code; delivery foundation per OD-05 (fees, address snapshot, status `OUT_FOR_DELIVERY`) |
| **Dependencies** | P6; OD-05 for delivery |
| **Reuse** | Slot capacity logic (`utils/helpers.js` `pickupSlots`/`slotLoad`), generalised |
| **Acceptance** | WF-ORD-05 acceptance criteria |

## P9 Support cases and disputes

| | |
|---|---|
| **Objective** | Customer reports to the vendor, IsokoHub or both, in one case |
| **Features** | Cases, recipients, threads, visibility, evidence, escalation, owner escalation, case actions linked to refunds, interventions, moderation and suspension; queues for business and platform; response targets (OD-23) |
| **Dependencies** | P4 (business permissions), P1 (platform permissions, audit), P2 (private media, notifications), P6 (orders, sandbox refunds). It doesn't wait for P7; refund actions use real refunds once P7 is done. |
| **New** | `support` module and three UIs (customer, business, admin) |
| **Security** | Thread visibility rules (BR-SUP-04–06); audited platform reads |
| **Testing** | Visibility matrix tests per party; "both" creates one case; escalation never duplicates |
| **Acceptance** | WF-SUP-01–07 acceptance criteria |
| **Evidence** | Scenario demo: customer → both → vendor resolves part → escalated → platform refund |

## P10 Reviews, favourites, promotions and moderation

| | |
|---|---|
| **Objective** | Generalise engagement features and add moderation |
| **Features** | Review edits with revisions, replies, content reports (WF-ADM-07); review media via the media module; favourites under `/me`; promotions (percentage and fixed, per-customer limits); listing-level features if OD-11 or OD-15 decide |
| **Dependencies** | P5, P6, P9 (reports may become cases) |
| **Reuse** | Most review, favourite and promo logic |
| **Acceptance** | WF-CUS-09, WF-BIZ-09, WF-BIZ-10 acceptance criteria |

## P11 Launch readiness

| | |
|---|---|
| **Objective** | Make the platform production-ready |
| **Features** | Production environment ([infrastructure](../architecture/infrastructure.md)); legal and privacy review (NFR-02, OD-09, OD-20); final agreement wording and jurisdictional review, and the re-acceptance policy (FR-LEG-04/05, OD-24); retention and anonymisation jobs; data export; security review against ASVS L2; load test to NFR-05; accessibility audit; backup and restore drill; break-glass drill; removal of remaining CampusBite remnants (TL-28); operations runbooks |
| **Dependencies** | All prior; every launch-blocking OD resolved ([product-requirements §8](../requirements/product-requirements.md#8-first-release-scope-proposed)) |
| **Acceptance** | Security review findings closed or accepted by the owner; reviewed agreement versions published; every launch-blocking decision in [§12](../requirements/product-requirements.md#12-open-business-decisions) made; restore drill passed; staging sign-off |

## Cross-phase rules

- **Security proposals awaiting approval** (step-up, second factor, AD-07 sessions) are built only once approved. Until then each phase uses the existing authentication; the confirmed audit requirement applies regardless.

- **Every phase:**
  - updates the affected docs
  - adds tests per the testing strategy
  - lists the assessment TL items it closes
- **Migrations** are expand-and-contract and rehearsed. No migration is applied to shared-dev Neon without approval, a backup and an assessment of its state ([infrastructure §4](../architecture/infrastructure.md#4-database-environments-and-safety)).
- **The admin console grows each phase** (P1 staff and audit, P3 applications and businesses, P5 catalogue, P6/P7 orders and payments, P9 cases, P10 moderation) rather than as one late phase.

## Recommended first implementation task

Within **P0**: create the **database-safety guard and local test database setup**:
- a local PostgreSQL instance
- `assert-safe-db` wired into every seed and test script
- a test runner that uses only the test database

Then run the existing `test:auth` and `test:smoke` suites **locally** to turn the assessment's code-inspected findings into runtime-verified ones.

**Why this task:**
- It is the only change that removes the Critical TL-01 risk.
- Every later phase depends on it.
- It needs no unresolved business decision; only approval of the local-database setup.
