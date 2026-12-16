# Testing strategy

| | |
|---|---|
| **Status** | **Proposed**, 2026-12-09 |
| **Roadmap** | [development-roadmap.md](development-roadmap.md) |
| **Current tests** | [../assessment/technical-limitations.md §3](../assessment/technical-limitations.md#3-testing-and-verification) |

## 1. Non-negotiable: never write to the shared Neon database

This is NFR-10 and addresses TL-01.

1. **Tests run only against a local or ephemeral PostgreSQL database** whose name ends in `_test`. That means a local instance, a Docker container, or a CI service container.
2. **Every test entry point calls `assert-safe-db` first** ([infrastructure §4](../architecture/infrastructure.md#4-database-environments-and-safety)). It aborts unless:
   - the host is local or the CI service
   - the database name matches `*_test`
   - the URL contains no `neon.tech`, `-pooler` or production host

   The guard itself is unit-tested with Neon-like URLs, to prove it refuses them.
3. **The test runner sets `DATABASE_URL` and `DIRECT_URL` explicitly** from `TEST_DATABASE_URL`. It never relies on `server/.env`; dotenv doesn't override variables that are already set.
4. **External services in tests:**
   - Brevo: replaced by the console sender. The existing `auth-test.js` already blanks Brevo and Google keys.
   - Payments: sandbox adapter or recorded fixtures.
   - Storage: local emulator or in-memory adapter.
   - Real providers are used only in **staging** contract tests.
5. **The existing scripts are reclassified:**
   - `test:smoke` and `test:auth` become guarded integration tests on the test database.
   - `db:seed` (CampusBite `TRUNCATE`) is retired in favour of guarded `seed:dev`.

## 2. Test levels

| Level | Scope | Tools (proposed, need approval) | Database | Runs |
|---|---|---|---|---|
| Unit | Pure business rules: transition maps, policy functions (R-P*, R-B*), price and discount maths, hours evaluation, permission registry | `vitest` | none | every push |
| Service integration | Services with a real PostgreSQL: transactions, conditional updates, constraints, outbox writes | `vitest` + Prisma on the test database (schema migrated once per run; tables truncated between tests) | `isokohub_test` | every push |
| API | HTTP behaviour: validation, status codes, error shape, pagination, idempotency | `vitest` + `supertest` against the Express app (no network listener) | `isokohub_test` | every push |
| API authorisation | Matrix (§4) | same | `isokohub_test` | every push |
| Workflow (end-to-end, backend) | Multi-step scenarios per WF ID (§5) | same, scenario helpers | `isokohub_test` | every push (fast) / nightly (full) |
| Frontend unit | Stores (session, cart, business context resets), guards, composables, formatting | `vitest` + Vue Test Utils | none | every push |
| Frontend end-to-end | Critical journeys in a browser against the local API and test database | Playwright (Proposed) | `isokohub_test` | nightly + before release |
| Security | §6 | mixed | test / staging | per phase + pre-launch |
| Migration | §7 | Prisma migrate + scripts | disposable copies | each migration |
| Deployment and smoke | §8 | HTTP checks | staging, then production read-only checks | each deploy |

## 3. Test data

- **Factories** build users, businesses with memberships and permissions, listings with variants, orders in any state, and cases with recipients.
- **No reliance on seed data** in automated tests.
- `seed:dev` is for manual local exploration only.
- Time-dependent rules (expiry, auto-cancel, reopen windows) use an injectable clock.

## 4. API authorisation tests

The matrix is generated from the permission registry and route declarations ([authorization-design §3.4](../architecture/authorization-design.md#34-permission-catalogue-in-code)).

**For every mounted route:**
1. A route without a `guard` declaration fails the build.
2. Anonymous → 401, unless the route is `public`.
3. Wrong context: a customer calling `/admin/…`, or a member of business A calling `/businesses/B/…` → 403 or 404.
4. Right context without the required permission → 403. With only that permission → success.
5. Suspended account / suspended membership / removed staff → denied on the next request.
6. Cross-tenant object: business A's member using business B's order ID inside A's route → 404.

**Relationship rules (explicit tests):**
- no self-grant
- grant only what you hold
- a representative can't remove an `OWNER`
- the last owner-level member can't be removed
- staff can't target the owner
- exactly one owner holds under concurrent transfer attempts, whatever mechanism is approved
- conflict-of-interest refusals
- step-up required on sensitive routes and reason required where defined (once those proposals are approved)

## 5. Workflow tests

Each workflow's **acceptance criteria** become at least one scenario test, named by its ID (for example `WF-ORD-02 › concurrent checkouts never oversell`). Priority scenarios:

| Area | Scenarios |
|---|---|
| Onboarding | apply as representative → request information → resubmit → approve → limited access → authority verified → owner-level |
| Staff | invite → accept with the wrong email (refused) → accept → permission change → removal → access denied |
| Checkout | two businesses → one checkout → two orders → sandbox payment → both `PLACED`. Stock race with two customers. Double submit with the same idempotency key. |
| Payments | webhook replay; amount mismatch → `REVIEW_REQUIRED`; payment after expiry → refund raised (rule per OD-07) |
| Orders | every allowed and forbidden transition; completion refused while unpaid; promotion released on any pre-fulfilment cancel |
| Support | "both" → one case and two recipients; visibility per party; escalation adds a recipient, never a case; owner escalation audited |
| Agreements | registration without accepted Terms refused where required; application can't be submitted or approved without the seller agreement; acceptances record version and time and are never edited |
| Governance | owner bootstrap refuses a second run; transfer waiting period and cancel; staff permission revocation takes effect at once |

## 6. Security testing

- **Automated:**
  - authorisation matrix (§4)
  - input fuzzing of validation schemas
  - upload tests: disguised file types, oversized files, path tricks
  - webhook signature tests
  - rate-limit tests
  - token tests: expired, wrong `tv`; refresh reuse detection if AD-07 is approved
- **Dependency audit** in CI (`npm audit` with a reviewed allow-list; TL-31).
- **Per phase:** a review against the relevant ASVS L2 sections, recorded in the phase evidence.
- **Before launch:** an independent review or penetration test (owner decides), and a secrets scan of the repository history.

## 7. Database migration testing

1. Every migration is applied to an empty test database in CI. This catches broken SQL.
2. **Expand-and-contract** migrations are tested in their intermediate state: old and new code paths work together.
3. **Data migrations** (CampusBite → target, if OD-08 chooses migration) are rehearsed on a **restored copy** of a dump: local or a Neon branch, never the source. They're checked with:
   - row counts per entity
   - status mapping table assertions
   - snapshot backfill checks
   - totals reconciliation (order sums before and after)
4. A rollback or restore plan is documented per migration. Production gets a backup immediately before migrating.
5. **Shared-dev Neon:** its current migration state is assessed read-only before the first new migration, and migrations are applied only with approval.

## 8. Deployment testing

- **Staging after every deploy:**
  - health checks
  - smoke: sign in, browse, sandbox checkout, business confirms, case created
  - worker heartbeat
  - webhook endpoint reachable
- **Production after every deploy:** read-only smoke checks only (health, a public listing page, sign-in page). No test data is written.
- **Configuration checks at start-up** (existing `config/env.js` pattern, extended):
  - `TRUST_PROXY` set in production
  - sandbox payment adapter refused in production
  - storage and payment secrets present

## 9. Coverage and quality gates

| Gate | Requirement |
|---|---|
| Merge to `main` | All unit, integration, API and authorisation tests pass; the authorisation matrix covers 100 % of mounted routes; frontend builds |
| Coverage | No coverage target for its own sake. Every BR- rule with a decision has at least one test referencing its ID. |
| Phase completion | Workflow acceptance tests for the phase pass; evidence recorded in the roadmap's "Evidence" row |
