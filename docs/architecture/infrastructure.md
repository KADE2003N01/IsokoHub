# Infrastructure and environments

| | |
|---|---|
| **Status** | **Proposed**, 2026-12-09 |
| **Current deployment** | [../assessment/current-architecture.md §6](../assessment/current-architecture.md#6-deployment-assumptions-source-with-deployment-settings-unverified) |
| **Existing guidance** | `README.md` and [../AUTHENTICATION.md](../AUTHENTICATION.md) §6 (kept) |

## 1. Current state (from the assessment)

- Render hosts a static frontend and a Node API. Their settings are not in the repository and remain unverified.
- **Neon** is a single shared development database. Local machines **and** the Render development app both use it (TL-01).
- Uploads go to the API's local disk (TL-05).
- There are no CI, monitoring or worker processes.

## 2. Target topology (Proposed; A-08: Render + Neon are the current development hosting, not yet approved for production)

| Component | Render service | Notes |
|---|---|---|
| Frontend SPA | Static site | Rewrites `/*` → `/index.html` (existing guidance). If AD-07 is approved, hosting on the same site as the API is one deployment option for refresh cookies ([authorization-design §2](authorization-design.md#2-authentication-and-sessions)). |
| API | Web service | `NODE_ENV=production`, `TRUST_PROXY=1` (TL-09); health check `/api/v1/health`; **one instance** until realtime and rate-limit state are shared ([system-architecture §5](system-architecture.md#5-events-jobs-and-realtime)) |
| Worker | Background worker (same repository, `node src/worker/index.js`) | Outbox dispatch, scheduled jobs, payment polling |
| Database | Neon PostgreSQL | Pooled URL for the app; direct URL for migrations (existing pattern) |
| Object storage | S3-compatible provider (OD-21) | Buckets or prefixes: `public/` (listing and business images, served through a CDN) and `private/` (documents and evidence, signed URLs only) |
| Email | Brevo (existing) | Verified sender domain with SPF and DKIM |
| Payments | Provider (OD-03) | Webhook URL to the API; sandbox credentials only outside production |
| Monitoring | Logs (Render) + optional error tracker | NFR-11 |

The **migration step** stays an explicit release step: `npm run db:deploy` in the build or pre-deploy command, as documented today. It runs only against the database of that environment, and only after a backup for production.

## 3. Environments

| Environment | Database | Purpose | Who writes |
|---|---|---|---|
| **local** | Local PostgreSQL (Docker or native), e.g. `isokohub_dev` | Day-to-day development, seeds | The developer |
| **test** | Local PostgreSQL, e.g. `isokohub_test`, reset per test run | Automated tests | The test runner only |
| **shared-dev** | Current Neon database | Render development deployment; shared sample data | **Migrations only by the maintainer with approval**; no tests or seeds |
| **staging** | Separate Neon project or branch | Release rehearsal, migration rehearsal on a copy, payment sandbox, break-glass drill | CI or maintainer |
| **production** | Separate Neon project with point-in-time recovery | Live | Release pipeline only |

**Neon branching** (copy-on-write branches) can create a staging copy of production, or a throwaway copy of shared-dev for migration rehearsal, without touching the source. Availability depends on the Neon plan; check before relying on it.

### 3.1 Runtime database selection and offline operation

The API keeps one code path and one Prisma client per process. A centralized, validated environment setting selects exactly one database when the backend starts:

| Runtime environment | Selected database |
|---|---|
| `production` | Neon Production only |
| `testing` / test runner | Neon Testing or an isolated local test database only |
| `local` / development | Local PostgreSQL by default; Neon Testing may be selected explicitly for controlled testing |

The selected connection is supplied to the existing Prisma client before routes and services use it. Existing endpoints, authorization, business rules and customer, vendor, owner and administrator workflows continue to use that same client and service layer. This is configuration of the data source, not a second set of marketplace APIs and not a runtime database router. A process does not switch databases mid-request or silently fall back from a failed Neon connection to a different database.

When a developer runs the local environment without internet, the API remains usable against Local PostgreSQL because local mode selects that database independently of Neon availability. Local PostgreSQL must be installed and running, and its schema must be migrated; offline operation cannot provide access to data that exists only in Neon. Connectivity restoration does not itself change the selected database or merge records.

**External services in offline mode (Stage 0 decision D-2, implemented 2026-12-14).** Offline mode (`ISOKOHUB_ENV=offline`, configured only by `server/.env.offline`) does not depend on any external service, and selects local providers on purpose:
- **Email** is captured in the server console, labelled `offline local capture, NOT sent`, and reported to callers as `via: "console"`; it is never reported as delivered.
- **Public images** are stored on local disk (`server/uploads`, served at `/uploads/`) with the same validation; ImageKit is never called, including for deletions.
- **Private documents** stay in `server/storage/private`, as in every environment.
- **Google sign-in** is off.

Brevo, Google and ImageKit settings are not needed in `.env.offline`. If present, they are removed from the process environment at startup and their names (never their values) are listed in a warning. Offline startup requires the local database URLs and `JWT_SECRET`, `PLATFORM_SECRET_KEY` and `PLATFORM_JWT_SECRET`: each at least 32 characters and all different. It refuses `NODE_ENV=production`. Production and online development keep their existing provider configuration.

### 3.2 Synchronization is a separate system

Synchronization runs through a separately operated synchronization engine with explicit source/target environment identities, checkpoints, conflict handling and auditability. It is not implemented as connection fallback, Prisma client switching, or ordinary API traffic. It must never accept Testing as a source for Production; enforce this in configuration and at every sync job boundary. Production and Testing credentials, queues/checkpoints and database targets remain distinct. Local-to-Production synchronization, if required, needs an explicitly approved and narrowly defined data policy; it must not be inferred from reconnection.

Before implementation, verify the chosen synchronization approach against the actual schema, identity rules, generated identifiers, unique constraints, deletes, transactions and side effects. Existing services can serve all environments without duplicating business logic, but cross-database synchronization semantics are a separate design problem and cannot be inferred from Prisma's transactional support.

### 3.3 Prisma and service feasibility assessment

The current backend already uses a shared `PrismaClient` singleton (`server/src/utils/prisma.js`); routes and domain services import that shared instance. The Prisma schema is PostgreSQL-backed and has a pooled runtime `DATABASE_URL` plus a `DIRECT_URL` for CLI/migrations. The service layer contains many Prisma interactive and batch transactions. These facts support selecting Local PostgreSQL, Neon Testing or Neon Production at process startup while preserving the current APIs and business logic.

Prisma transactions remain scoped to the one selected PostgreSQL database and therefore do not synchronize data between environments. The current transaction timeout settings, Neon pooler behavior, connection limits, migration compatibility and PostgreSQL feature parity must be verified against local PostgreSQL and each Neon target. Do not create a client per request or one client per role. Operational scripts, seeds, migrations, test harnesses and background workers also need the same explicit environment selection and safety checks; they must not inherit an ambiguous default URL.

## 4. Database environments and safety

This addresses TL-01 and NFR-10.

**Proposed controls:**

1. **A central environment selector resolves one named target to one URL pair.** Local development defaults to Local PostgreSQL so it works offline; Production resolves only Neon Production; Testing resolves only its isolated Neon Testing or local test target. Keep credentials separate and fail closed if the selected target is missing or conflicts with `NODE_ENV`. Never infer a target from connectivity or allow environment fallback. The exact environment-variable/file format is an implementation decision; avoid ambient `DATABASE_URL` overrides that can silently defeat the selected target.
2. **A database-safety guard** (`scripts/assert-safe-db.js`) runs first in every write-capable script: seeds, `test:*`, migration helpers.
   - It verifies the resolved environment identity as well as the host/database allow-list.
   - It refuses Production targets for tests, seeds and synchronization from Testing.
   - Destructive scripts require explicit confirmation for the exact target; names alone are not sufficient protection against a misconfigured URL.
3. **The test runner** sets its own `DATABASE_URL` / `DIRECT_URL` and never reads `server/.env`. With dotenv 18's default of not overriding existing variables, process-level settings win (assessment TL §3). Prisma CLI behaviour must still be checked at setup.
4. **Seeds** are split:
   - `seed:dev`: categories, demo businesses and listings; local only
   - `seed:reference`: categories and settings; idempotent upserts; may run in staging or production with approval

   The CampusBite `TRUNCATE` seed is retired.
5. **Shared-dev Neon** receives migrations only after:
   1. the migration has passed on local and test databases, and on a restored copy of shared-dev (rehearsal)
   2. `npm run db:backup` has been taken
   3. the owner has approved

   Its current migration state must be assessed separately before the first new migration (README guidance).
6. **Least privilege:** the production application role has no `DROP`, `TRUNCATE` or `ALTER`. Migrations use the direct-URL role. `AuditLog` has no `UPDATE`/`DELETE` grant for the application role (Proposed; needs Neon role setup).

## 5. Secrets and configuration

- Secrets live in Render environment variables per environment (existing guidance), and locally in `server/.env` (git-ignored, existing).
- `config/env.js` stays the single validated entry point. New variables:
  - storage credentials and bucket names
  - payment provider keys and webhook secret
  - refresh-cookie domain
  - worker flags
  - `TRUST_PROXY` (required in production; start-up refuses without it)
- Separate `JWT_SECRET`, payment and storage credentials per environment. Sandbox payment keys never go in production, and the sandbox adapter refuses to start there (BR-PAY-10).

## 6. Observability and operations

| Concern | Design |
|---|---|
| Logs | Structured JSON (`pino`) with request ID, user ID, capacity and business ID; secrets and personal data redacted |
| Errors | Error tracker (optional, owner's choice); alerts on 5xx rate, webhook failures and job backlog |
| Health | `/health` (process), `/health/db` (database; restricted); worker heartbeat row |
| Backups | Neon point-in-time recovery (production); scheduled `pg_dump` to private storage before every migration (existing `db:backup` script); quarterly restore test in staging |
| Media | Lifecycle job removes orphaned objects; public images resized on upload |
| Rate limits | In memory while there is one instance; shared store before scaling (TL-08) |
| Performance | Indexes per [database-design.md](database-design.md); `EXPLAIN` checks for search and list endpoints in staging |

## 7. CI/CD (Proposed)

1. On every push: lint, unit tests, API and authorisation tests against an ephemeral PostgreSQL service container (never Neon), and a frontend build.
2. On merge to `main`: deploy to staging; run migrations on staging; run smoke tests.
3. Promote to production manually: backup → migrate → deploy API and worker → smoke check.

The repository has no CI today. The provider (for example GitHub Actions) is the owner's choice.

## 8. Open infrastructure decisions

| Topic | Decision |
|---|---|
| Object storage provider | OD-21 |
| Payment provider | OD-03 |
| SMS provider | OD-12 |
| Custom domain, frontend proxy or cookie settings (only relevant if AD-07 is approved) | Deployment decision ([authorization-design §2](authorization-design.md#2-authentication-and-sessions)) |
| Error-tracking service | Owner's choice |
| Render and Neon plan levels | Need checking against NFR-05/06/12 (A-08) |
