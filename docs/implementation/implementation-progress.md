# IsokoHub — Implementation Progress (Master Implementation Directive)

Started 2026-12-14. This file is the resume point: each workstream lists its status, files,
tests actually run and limitations. Statuses: NOT STARTED · IN PROGRESS · IMPLEMENTED · TESTED ·
VERIFIED · BLOCKED. VERIFIED means exercised end-to-end against the local test database, not
only read.

## Safety rules in force

- **Never Neon.** `server/.env` points at Neon, and its `PLATFORM_TEST_DATABASE_URL` and
  `TESTING_DIRECT_URL` use the same Neon endpoint as `DATABASE_URL`. No command in this work loads
  `server/.env` for database access.
- **Database work runs only against the isolated local test database** `isokohub_local_test_utf8`
  on 127.0.0.1:55432. It goes through `scripts/db-localtest.js`, which checks:
  - loopback host;
  - a database name of the form `isokohub_local_test*`;
  - the live `current_database()`.
- **That PostgreSQL 18 cluster** lives under `C:/Users/kwize/.copilot/session-state/27bb2c01-…/isokohub-local-test-pgdata`.
  It was started on 127.0.0.1 only, with `pg_ctl`. Stop it with `pg_ctl -D <dir> stop`.
- **Backup before migrating:**
  `_backups/localtest-db/isokohub_local_test_utf8-before-sync-migrations-2026-12-14T18-30-52-061Z.dump`.
- **Not touched:**
  - the offline workspace database `isokohub_local`;
  - Production;
  - every `.env*` file.
- **No commits, pushes or deployments.**

## Decisions taken under the directive (Part 5)

The remaining owner decisions are D-3 to D-14. Each records its chosen option in validation report
§F.3, with the rationale.

| Decision | Option implemented | Why (short) |
|---|---|---|
| D-3 | (a)+(b)+(c)+(d) | Full cursor coverage; triggers alongside `@updatedAt` |
| D-4 | (a) Sync is Owner-only at the terminal and in the Control Room; no `sync.*` Admin keys | No change to the permission model |
| D-5 | (a)-variant: each environment has its own Ed25519 signing key in `SyncKey`, private key encrypted with that environment's `PLATFORM_SECRET_KEY`; the peer public key is installed by fingerprint | No shared secret; symmetric with Correction 1 |
| D-6 | (b) A preview-then-apply preparation step classifies pre-existing offline Category A rows as local-only; a colliding `user_ref` or email is deferred, never re-keyed | Preserves local data |
| D-7 | (b) Offline edits to mirrored Category, MenuItem, Collection and Review rows, and suspension of mirrored users, are refused; the Vendor overlay is the only local decision on mirrors | No silent overwrite or loss |
| D-8 | (c) Production → Offline packages are sealed to the offline X25519 key (ECDH + HKDF + AES-256-GCM) | They carry customer data |
| D-9 | Keys are covered by encrypted database backups; `sync:key:revoke` stops intake for a key | Recoverable and revocable |
| D-10 | (b) Imports are Owner-only, with the TOTP code | Most conservative |
| D-11 | (c) Historic rows are `'UNKNOWN'`; new rows record the classified environment | Honest history |
| D-12 | (b) DELETE of a submitted vendor is refused; use suspension | No Production hard delete |
| D-13 | Exclude all optional personal fields; `Order.payment_phone` excluded | Minimum personal data |
| D-14 | (a) The `DEVELOPMENT` classification (a loopback non-offline database) is displayed as `CONNECTED LOCAL` | Matches the approved header |

## Workstreams

| # | Workstream | Status | Notes |
|---|---|---|---|
| F1 | Offline configuration independence (D-2) | VERIFIED | Earlier task; 13 + 87 unit tests |
| F2 | Schema: migrations `o_sync_foundations`, `p_sync_engine`, `q_offline_operations`, `r_monitoring_governance`, `s_user_sync_source`, `t_offline_capture` | TESTED | Applied only to local test DBs (`isokohub_local_test_utf8` and per-run e2e DBs); schema ↔ DB diff empty. Never applied to Production or to `isokohub_local` |
| F3 | Environment classification (`TESTING` for local test DBs, `DEVELOPMENT` for loopback) | TESTED | database-target unit tests pass |
| F4 | Audit environment attribution | TESTED | `audit.js` writes `environment`; the e2e test asserts no new row is `UNKNOWN` |
| S1 | Sync core: JCS canonical JSON, hashes, Ed25519, sealing, package read/write | TESTED | `sync-core.unit.test.js` 5/5 (RFC 8785 vector, tamper cases, sealed round trip) |
| S2 | Keys (`SyncKey`): generate, install peer, revoke | TESTED | e2e: per-side generation, install by fingerprint, wrong fingerprint refused. `revoke` not yet exercised by a test |
| S3 | Outbox capture and mirror protection (D-7, D-12) | TESTED | DB triggers tested by e2e (capture with acting user, mirrors and orders read-only). `setActor` in every platform-service transaction (vendors, marketplace, collections, account deletion); vendor routes use `attributed()` (offline only; Production unchanged, no extra round-trip). Guard refusals map to 409 `OFFLINE_MIRROR_READ_ONLY` / `SUBMITTED_VENDOR_DELETE_REFUSED` in the API and the CLI (`src/sync/dbRefusals.js`; asserted against the real Prisma error in e2e) |
| S4 | Production extraction (full and incremental) with allowlists | TESTED | e2e: sealed full package with no auth data; signed incremental request → extract since cursors |
| S5 | Offline import, deletions, protected removal, checkpoints, deferrals | TESTED | e2e: full and incremental import, idempotent re-import, deletion applied, accepted draft reconciled into the mirror. Protected removal and deferral retry are not yet covered by a test |
| S6 | Submission: assemble, export, transfer, receive, validate, apply, receipt, confirm, abandon, requeue | TESTED | `src/sync/submission.js`; e2e covers all ten operations, tamper refusal, idempotency, PARTIAL outcome, G.7 origin attribution |
| O1 | Vendor overlay services | TESTED | Offline, `vendor:suspend` / `vendor:reinstate` on a Production business write `VendorLocalOverlay` (the mirror stays untouched), audited `business.suspended.local` / `business.reinstated.local` with `local_only`. `vendor:note` adds a local note. `VISIBLE_VENDOR` hides locally suspended businesses (no overlay rows on Production, so no effect there). Vendor detail shows `origin`, `localSuspension` and `localNote`. e2e: hidden locally, kept across an incremental import, reinstated |
| O2 | Storage management | NOT STARTED | |
| O3 | Backup and restore preview | NOT STARTED | |
| M1 | Monitoring rules, signals, alerts | NOT STARTED | |
| M2 | Investigations, evidence, enforcement, appeals | NOT STARTED | |
| C1 | Unified CLI: 12-area interactive menu, search, help metadata | NOT STARTED | |
| C2 | CLI commands for every new service | IN PROGRESS | 25 `sync:*` commands in the one registry (same safety pipeline, Owner code for changes), npm scripts, `npm run ops:offline -- <command>`; `cli-sync.unit.test.js` 6/6. Storage, backup and monitoring commands follow their services |
| R1 | Owner Control Room pages | NOT STARTED | |
| V1 | End-to-end verification | NOT STARTED | |

## Test runs (latest)

| Date | Command | Result |
|---|---|---|
| 2026-12-14 | `npm run test:platform:unit` | 98/98 pass (adds `cli-sync.unit.test.js`) |
| 2026-12-14 | `npm run test:sync:e2e` | 12/12 pass (adds the overlay checks). Two fresh throwaway databases (`isokohub_local_test_sync_e2e_<run>_p` / `_o`) on the loopback test cluster; created, migrated, dropped |

## How the end-to-end test is isolated

- Credentials only from `server/.env.local-test`, checked by `validateLocalTestTarget` (loopback host, `isokohub_local_test*` name). `server/.env` (Neon) is never read: child processes run in a temporary folder, so dotenv finds no `.env`.
- Each side is a separate process with its own `ISOKOHUB_SYNC_ROLE`, random `PLATFORM_SECRET_KEY`, storage root and upload folder (`ISOKOHUB_UPLOAD_DIR`, new and only used by tests).
- `db-localtest drop` only accepts `isokohub_local_test_sync_e2e_<run>_p|o`.
- The Owner actor is built as the CLI builds it after the authenticator code is verified. TOTP itself is covered by `totp.unit.test.js`.

## Known limitations so far

- Production `AuditLog.environment` is `UNKNOWN` unless `PRODUCTION_DB_ENDPOINT` is set on Render.
- Production → Offline images remain remote URLs; only Offline → Production carries image files (Correction 9).
- An offline edit to a draft that was accepted, made before the next incremental import, is still captured as an UPDATE; Production applies it only if it was not changed there since (STALE_UPDATE otherwise).

## Fixes found during this work

- **Offline read commands were not read-only.** `scripts/ops/index.js` set the read-only URL before `env.js` loaded `.env.offline` with `override`, which replaced it. The read-only URL is now set after configuration loads, and existing connection options (the offline workspace marker) are kept. Checked with `npm run ops:localtest -- sync:status`, which printed "Connection: read-only".
- `npm run ops:offline -- <command>` runs the unified CLI through the offline launcher (only `.env.offline` values, loopback `isokohub_local` enforced).

## Known limitations so far (continued)

- New reviews cannot be written offline against mirrored businesses. The rating recompute updates the mirrored vendor, which the guard refuses. Offline orders are read-only, so reviews tied to orders cannot be created offline in any case.

## Completion directive (2026-12-14): progress log

| Workstream | Status | Evidence |
|---|---|---|
| Sync limitation A: Production audit environment | TESTED | `classifyDatabaseUrl(..., { production })`: a `NODE_ENV=production` process on a remote, non-test database is PRODUCTION without `PRODUCTION_DB_ENDPOINT`. A mismatched endpoint, a loopback or test-named database, or a testing-URL host gives UNKNOWN (fail safe). `database-target.unit.test.js` 3/3 |
| Sync limitation B: Production → Offline images | TESTED | `src/sync/images.js`. Images are attached to extract packages (local uploads; https only from the ImageKit endpoint or ik.imagekit.io; 5 MB limit; content-sniffed). Offline they are stored with a `MirroredFile` record keeping the original URL and SHA-256, and mirrors point at the local copy. e2e asserts the local path, original URL and an intact hash |
| Sync limitations D/E: key lifecycle and recovery | TESTED | e2e: revoked key refused (`UNTRUSTED_SIGNING_KEY`, nothing recorded); `SyncKey` DELETE refused by trigger; new key restores trust; deferred records retried after the conflict is fixed; crash between apply and bookkeeping re-imports with no duplicates; tampered sealed package → `UNSEAL_FAILED`, nothing changed; a crashed Production apply re-applies with the same outcome and no duplicates; TRANSFERRED packages without a receipt stay listed in `sync:status` |
| Migration `u_operations` | TESTED | `MirroredFile`, SyncKey no-delete/no-truncate triggers, indexes `AuditLog(action, created_at)`, `AuditLog(target_type, target_id)`, `Review(created_at)`. Local test DB only; schema diff empty |
| Storage (`src/operations/storage.js`) | IMPLEMENTED | usage, quotas, inventory with protection rules, cleanup to quarantine (token-checked), restore/purge, integrity; upload quota enforcement |
| Backup (`src/operations/backup.js`) | IMPLEMENTED | create/verify/list/protect/restore-preview/restore |
| Monitoring (`src/operations/monitoring.js`) | IMPLEMENTED | 6 rules, lifecycle, signals, alerts, investigations, evidence, enforcement, appeals |
| Offline operations / diagnostics | IMPLEMENTED | `src/operations/offline.js`, `src/operations/diagnostics.js` |
