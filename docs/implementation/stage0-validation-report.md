# Stage 0 — Final Architectural Validation Report

> Read-only documentation task. No source files, schema, migrations, environment files,
> packages, or database records are modified by this document.
> Stage 1 implementation requires separate explicit authorization.

> **Stage 0 recovery refinements (2026-12-14).** This report was re-verified against the three
> correction documents and the source code, read-only. Passages marked **Refinement [ID]** were
> corrected.
>
> - Inconsistencies are I-1 to I-15.
> - Missing specifications are M-1 to M-11.
> - Owner decisions are D-1 to D-14. **D-1 was approved on 2026-12-14**. **D-2 was approved
>   (Option A) and implemented on 2026-12-14.** D-3 to D-14 remain open (§F.3).
> - §F is now the complete decision register.
> - §G holds the completed technical specifications and the confirmed requirements.
> - §H lists every change (§H.3: D-1 approval and the unified CLI requirement; §H.4: CLI-1
>   terminal navigation and user guidance; §H.5: D-2 implementation; all 2026-12-14).
>
> A pre-refinement copy is kept in `ISOKOHUB/_backups/stage0-docs-20261214-192729/`.

---

## A. Validation of the 13 Corrections

### Correction 1 — Asymmetric Package-Signing Architecture
**Status: Accepted with documented refinements.**

The Ed25519 design is technically sound. `node:crypto` supports `generateKeyPairSync('ed25519')`,
`sign`, and `verify` natively since Node 15. No npm package is needed. The one-private /
one-public split correctly prevents Production from forging packages.

**Refinements required:**

1. The `SyncPackage` table is placed in migration `o_sync_foundations` in the correction
   document but logically belongs in `p_sync_engine` alongside the other sync infrastructure
   tables. It must move to `p_sync_engine` to keep `o_sync_foundations` limited to schema
   identity columns only.

2. The manifest signs `SHA-256(canonical JSON of manifest)`. "Canonical JSON" is not defined.
   The implementation must use a deterministic serialization: keys sorted alphabetically,
   no insignificant whitespace, UTF-8 encoding. This must be specified explicitly so both
   environments produce identical bytes.

3. Key rotation leaves in-flight packages orphaned: packages assembled before rotation but
   not yet submitted will fail verification after the key is replaced. The rotation procedure
   must include: (a) assemble and submit all pending packages before rotating, or (b) re-sign
   pending packages with the new key using a one-time `sync:package:resign` command that
   requires Owner TOTP. This must be documented in the operational runbook.

4. `PACKAGE_SIGNING_PUBLIC_KEY` in `.env.offline` is redundant — the public key can always
   be derived from the private key at runtime. Storing it separately creates a consistency
   risk if they diverge. Remove `PACKAGE_SIGNING_PUBLIC_KEY` from `.env.offline`. The public
   key is derived at runtime for display and for the initial provisioning step where it must
   be copied to Production.

5. *(Refinement [M-1], 2026-12-14.)* This key pair covers **Offline → Production** only. Two
   artefacts are also described as Production-signed and verified offline:
   - Production → Offline full and incremental packages (Correction 11)
   - Production's result receipt (§G.8)

   No Production signing key is defined. This is open owner decision **D-5** (§F.3, with
   alternatives in §G.10).

Refinements 1–4 have now been applied to Part 1 (I-1, I-2, I-3). Canonical JSON is fully
specified in §G.1 (M-2).

**No blocking issues. Proceed with refinements noted.**
*(Refinement: superseded by §F. M-1 / D-5 is blocking.)*

---

### Correction 2 — Safe AuditLog Migration Strategy
**Status: Verified and technically sound.**

The trigger logic in `5_platform_auth_hardening/migration.sql` was read directly. The trigger
fires `BEFORE UPDATE OR DELETE FOR EACH ROW` and raises an exception when `actor_id IS NOT NULL`
OR when any listed column changes. A direct `UPDATE "AuditLog" SET environment = ...` would
fail for every row where `actor_id` is set, which is the majority of rows.

The proposed strategy — disable trigger within the same transaction, add column, backfill,
re-enable, replace trigger function — is correct. PostgreSQL DDL is transactional; a rollback
restores the trigger. The `ACCESS EXCLUSIVE` lock from `ALTER TABLE` prevents concurrent
writes during the backfill window.

**One refinement required:**

The DB-level column default uses a `CASE` expression on `current_database()`. PostgreSQL
column defaults are evaluated at INSERT time, not at migration time. The expression
`CASE WHEN current_database() = 'isokohub_local' THEN 'OFFLINE' ELSE 'PRODUCTION' END`
is valid as a column default and will produce the correct value for new rows. However,
Prisma's `@default("PRODUCTION")` in the schema will conflict with the DB-level expression
default. The Prisma schema must use `@default(dbgenerated(...))` or the application must
always pass `environment` explicitly (which the correction already requires). The DB default
is a last-resort fallback; the application always passes the value from `config.environment`.

The `provisioning.js` preflight check verifies `audit_triggers !== 2`. After this migration
the count remains 2 (both triggers re-enabled). The preflight passes without modification.

**No blocking issues.**

---

### Correction 3 — Explicit Environment Classification
**Status: Accepted with one documented refinement.**

The existing `classifyDatabaseUrl()` in `databaseTarget.js` already returns `UNKNOWN` for
unrecognised URLs. The correction adds `DEVELOPMENT` classification for loopback +
`NODE_ENV=development` and makes `UNKNOWN` a startup failure.

**Refinement required:**

The proposed `DEVELOPMENT` branch passes `process.env.NODE_ENV` directly inside
`databaseTarget.js`. That module currently receives only `{ offline, productionEndpoint,
testingUrls }` as options. Passing `NODE_ENV` through the options object (rather than reading
`process.env` directly inside the classifier) keeps the function pure and testable. The
correction must add `nodeEnv` to the options parameter:

```js
export function classifyDatabaseUrl(raw, {
  offline = false,
  productionEndpoint = '',
  testingUrls = [],
  nodeEnv = 'development'
} = {}) { ... }
```

`env.js` already calls `classifyDatabaseUrl` and can pass `process.env.NODE_ENV` there.

**No blocking issues.**

---

### Correction 4 — Vendor Dual Role: Mirror vs. Locally Created
**Status: Accepted with a documented refinement on overlay model choice.**

The inline overlay columns approach (`local_suspended_at`, `local_suspended_reason`,
`local_note` on the `Vendor` table) is acceptable for the current scope. However, the
correction document itself notes "or a separate overlay table if the column count grows."

**Refinement — adopt a dedicated overlay table from the start:**

Adding overlay columns directly to `Vendor` has two problems:
1. Every future local operational state (local notes, local flags, local moderation history)
   requires another migration to add columns to a table that is also receiving `sync_ref`,
   `is_local_only`, and `production_id`. The table grows in two unrelated directions.
2. The `vendors/service.js` `LIST_SELECT` and `row()` function already select a fixed set of
   columns. Adding local-only columns that are meaningless in Production creates noise in
   Production queries.

**Proposed overlay model (migration `o_sync_foundations`):**

```prisma
model VendorLocalOverlay {
  vendor_id          Int      @id
  vendor             Vendor   @relation(fields: [vendor_id], references: [id], onDelete: Cascade)
  suspended_at       DateTime?
  suspended_reason   String?
  note               String?
  updated_at         DateTime @updatedAt
}
```

The `Vendor` table receives only `sync_ref`, `is_local_only`, and `production_id`.
The overlay table is created only in the offline environment's migration run (it is harmless
in Production — it exists but is always empty). Service layer checks `vendor.local_overlay`
instead of `vendor.local_suspended_at`.

*(Refinement [I-15]: Prisma migrations are identical in every environment, so the overlay table
is created everywhere. In Production it simply stays empty.)*

This is a design decision that must be confirmed before Stage 1. Both approaches are
technically valid; the overlay table is cleaner for long-term maintenance.

**Decision required before Stage 1:** inline columns vs. dedicated overlay table.

**Decided (D-1, APPROVED 2026-12-14):** dedicated `VendorLocalOverlay` table. The model shown
above is the original proposal. The approved column set, which adds actor attribution and
timestamps, is defined once in §B.2.

---

### Correction 5 — Complete Origin-Identity and Relationship-Mapping Strategy
**Status: Verified and technically sound with one gap identified.**

The three-tier identity strategy (UUID `sync_ref` for submitted entities, `production_id`
INT for mirrored-only entities, `user_ref` for Users) is correct and complete for the
entities listed.

**Gap identified — `CollectionItem` relationship mapping:**

The correction states "CollectionItem is covered by Collection sync_ref — junction table;
no separate identity needed." This is partially correct: the Collection itself has a
`sync_ref`. But `CollectionItem` references `menu_item_id` (a local integer FK). When a
Collection is submitted to Production, its items must be identified by `MenuItem.sync_ref`,
not by local `menu_item_id`. The package payload for a Collection must include the
`sync_ref` of each referenced MenuItem, not the local integer ID. Production resolves the
local MenuItem by its `sync_ref`. This is an implementation detail for the sync engine,
not a schema change, but it must be explicitly stated.

**Gap identified — `OrderItem` relationship mapping:**

`OrderItem` references `menu_item_id`. When an Order is imported from Production, the sync
engine must resolve `menu_item_id` using `MenuItem.production_id` (the Production integer PK
of the MenuItem). The correction covers `Order.vendor_id` and `Order.customer_id` but does
not mention `OrderItem.menu_item_id`. This must be added to the relationship mapping table.

**No schema changes required. Implementation note added.**

---

### Correction 6 — Order Synchronization Policy
**Status: Verified and technically sound.**

Orders are read-only mirrors. The rationale (live vendor, live customer session, real-time
payment) is correct. The existing CLI (`cli.js`) has no order-creation command; the only
order commands are `customer:orders` (read) and order-related support commands. No guard
needs to be added to existing commands. New sync-related order commands must include the
`assertOfflineOnly()` / `assertProductionOnly()` guards from Correction 8.

**One clarification required:**

The correction says "any command that would place, cancel, or modify an order is not
implemented in the offline CLI." The existing `support:status` command can transition a
support case that is linked to an order. This does not modify the order itself (it modifies
`SupportCase.status`), so it is permitted offline. No guard is needed on `support:status`.
The clarification is: order-modifying commands are blocked; support case commands that
reference orders are not.

**No blocking issues.**

---

### Correction 7 — Complete Outbox Design
**Status: Accepted with two documented refinements.**

The transactional consistency model (outbox entry in same transaction as entity change) is
correct and matches the existing pattern in `audit.js` where `record()` accepts a `tx`
parameter for exactly this purpose.

**Refinement 1 — The 24-hour PACKAGED reset is unsafe as stated.**

The correction says: "Entries with `status = 'PACKAGED'` but no `submitted_at` after 24
hours are reset to `PENDING`." This is problematic: if a package was assembled, exported to
a file, and the file is in transit (e.g. on a USB drive being physically carried), the
entries will be reset to PENDING and could be included in a new package. The operator then
has two packages containing the same entries. If both are submitted, Production receives
duplicate data.

**Corrected rule:** A `PACKAGED` entry is only reset to `PENDING` if the package file has
been explicitly abandoned by the operator using `sync:package:abandon --manifest-id <id>`.
This command requires Owner TOTP, sets the package status to `ABANDONED`, and resets all
associated outbox entries to `PENDING`. There is no automatic time-based reset.

**Refinement 2 — Missing `EXPORTED` and `TRANSFERRED` states.**

The outbox `status` field has `PENDING | PACKAGED | SUBMITTED | ACCEPTED | REJECTED | FAILED`.
The full lifecycle (Section 3.4 of the task) requires explicit states for "package exported
to file" and "package physically transferred." These map to the `SyncPackage` table status,
not the outbox entry status. The outbox entry status tracks the entry's own lifecycle:

- `PENDING` — change captured, not yet in a package.
- `PACKAGED` — included in an assembled package (manifest_id set).
- `SUBMITTED` — operator has confirmed physical transfer to Production.
- `ACCEPTED` — Production confirmed acceptance.
- `REJECTED` — Production rejected; retry_count incremented.
- `FAILED` — retry_count >= 5; requires manual review.
- `ABANDONED` — package was abandoned by operator; entry returned to PENDING on next assembly.

*(Refinement [I-5]: `ABANDONED` is a **package** state only. Entries of an abandoned package go
directly back to `PENDING`. `REJECTED` now means a final per-entry rejection, which is not
re-queued; retryable outcomes return to `PENDING` (M-10). The authoritative entry state machine
is §B.4.)*

The `SyncPackage` table carries the package-level lifecycle states:
`ASSEMBLED | EXPORTED | TRANSFERRED | RECEIVED | VALIDATED | ACCEPTED | REJECTED | PARTIAL | ABANDONED`.

These two state machines are separate and must not be conflated.

---

### Correction 8 — Separation of Local Submission Authority from Production Approval
**Status: Verified and technically sound.**

The `authorize()` function in `actors.js` already implements the `kind: 'grant'` check that
requires `ownerVerified` for terminal grant operations. The `sync.submit` and
`sync:package:review` commands map cleanly onto this existing pattern.

**One gap identified — `sync.package` permission scope:**

The correction assigns `sync.package` (assemble a package) to Admins with
`businesses.review` permission or Owner. This is inconsistent: `businesses.review` is about
reviewing vendor applications, not about assembling sync packages. These are different
responsibilities. `sync.package` should be its own assignable permission key, assignable
independently of `businesses.review`. An Admin responsible for sync operations may not be
the same Admin who reviews vendor applications.

**Corrected assignment:** `sync.package` requires the `sync.package` permission (or Owner).
It does not inherit from `businesses.review`.

*(Refinement [D-4], 2026-12-14.)* `terminalActor()` carries `permissions: []` (`actors.js:28`),
and `authorize()` requires the Owner's code for every terminal `grant` (`actors.js:38`). Admin-held
sync permissions are therefore usable only through Admin Portal routes, and none is specified.
This is open owner decision **D-4**.

---

### Correction 9 — Files Eligible for Production-Bound Packages
**Status: Verified and technically sound.**

The file eligibility rules are correct. The `privateUpload.js` middleware stores files in
`server/storage/private/` with random hex names. The `upload.js` middleware stores files in
`server/uploads/`. The correction correctly identifies `server/storage/private/` as entirely
off-limits.

**One clarification required:**

The condition "Vendor is `is_local_only = true` and `approval_status = APPROVED` locally"
for vendor images is too restrictive. A locally-created vendor's images should be included
in the package when the vendor is submitted, regardless of local approval status. The local
approval decision is what triggers the submission. The condition should be:

"Vendor is `is_local_only = true` and is being included in this submission package."

The approval status check belongs in the submission eligibility logic (which entities are
eligible for submission), not in the file eligibility logic (which files accompany eligible
entities).

**No blocking issues.**

---

### Correction 10 — Safe Idempotency for Conflicting Manifest Resubmission
**Status: Verified and technically sound.**

The three-case design (exact retry / payload mismatch / new manifest) is complete and
correctly handles all submission scenarios. The `MANIFEST_PAYLOAD_MISMATCH` error code is
distinct and diagnosable.

**One clarification required:**

The idempotency check must happen AFTER signature verification, not before. If a tampered
package arrives with a known `manifest_id`, Production must first verify the Ed25519
signature. A failed signature check returns `INVALID_SIGNATURE` before the idempotency
lookup. This prevents an attacker from using a known `manifest_id` to probe whether a
payload hash matches without a valid signing key.

**Correct order of checks on Production's import endpoint:**
*(Refinement [I-15]: "import endpoint" means the terminal intake command `sync:package:receive`.
The complete verification order, including file hashes and path eligibility, is §G.1.)*
1. Verify Ed25519 signature → fail with `INVALID_SIGNATURE` if invalid.
2. Verify `payload_hash` matches the actual payload bytes → fail with `PAYLOAD_HASH_MISMATCH`.
3. Look up `manifest_id` in `SyncPackage` → if found, apply idempotency rules.
4. Proceed with import.

**No blocking issues.**

---

### Correction 11 — Initial Full Sync vs. Incremental Sync
**Status: Accepted with two documented refinements.**

**Refinement 1 — Timestamp-only cursor is insufficient (as noted in Section 3.3 of the task).**

The correction uses `updated_at > last_sync_checkpoint` as the incremental sync cursor.
This has two problems:
- Two records updated in the same millisecond both have the same `updated_at`. If the
  checkpoint is set to the newest `updated_at` in the batch, the next sync uses
  `updated_at > checkpoint`, which excludes records with `updated_at = checkpoint`. Records
  updated at exactly the checkpoint timestamp are missed.
- Clock skew between the Production database server and the checkpoint recording time can
  cause records to be missed.

**Corrected cursor:** Use `(updated_at, id)` as a composite cursor. The query is:
```sql
WHERE (updated_at, id) > (checkpoint_updated_at, checkpoint_id)
ORDER BY updated_at ASC, id ASC
```
The checkpoint stores both `last_synced_at` (timestamp) and `last_synced_id` (integer PK).
This is deterministic and handles ties correctly.

**Refinement 2 — Interrupted full sync resume.**

The correction says "the full sync import is idempotent — running it twice imports the same
data without creating duplicates." This is correct for a complete re-run. But an interrupted
partial import (e.g. power loss after 500 of 2000 vendors are imported) leaves the database
in a partially populated state with no checkpoint set. On resume, the operator must either:
(a) run the full import again from the beginning (safe due to idempotency), or
(b) use a partial resume mechanism.

Option (a) is simpler and safer. The correction must explicitly state that interrupted full
sync imports are resumed by re-running the full import. The idempotency guarantee (upsert by
`production_id`) makes this safe. No partial resume mechanism is needed.

**Schema change required:** `SyncCheckpoint` must store `last_synced_id INT` in addition to
`last_synced_at TIMESTAMPTZ` to support the composite cursor.

---

### Correction 12 — KeePass/TOTP Workflow Preservation
**Status: Verified and technically sound.**

The TOTP implementation was read directly from `totp.js` and `authService.js`. The
`otpauthUrl()` function accepts `accountLabel` as a parameter. The `startSetup()` function
in `authService.js` sets `accountLabel` based on `user.role`:

```js
const accountLabel = user.role === 'PLATFORM_OWNER' ? 'Platform Owner' : 'Platform Admin';
```

This is the only place the label is set. To produce `"Platform Owner (Offline)"` for the
offline environment, `startSetup()` must check `config.isOffline` and append `" (Offline)"`
to the label. This is a one-line change to `authService.js` and is the only code change
required by this correction.

The `ownerTerminalActor()` in `provisioning.js` calls `checkTotp()` which calls
`totp.decryptSecret()` using the local `PLATFORM_SECRET_KEY`. Since each environment has its
own `PLATFORM_SECRET_KEY`, the secrets are environment-specific by construction. No change
to `provisioning.js` is needed.

**No blocking issues. One-line change to `authService.js` required in Stage 1.**

---

### Correction 13 — Local Admin Operations Remain Usable Offline
**Status: Verified and technically sound.**

The existing `cli.js` was read in full. All 80+ commands call the same service modules as
the API. The `authorize()` function in `actors.js` is the single authorization point. No
command has environment-specific guards today; all guards are permission-based.

The correction's approach — add `assertOfflineOnly()` / `assertProductionOnly()` guards to
sync commands only, leave all other commands unchanged — is correct. Existing commands
continue to work offline without modification.

**One gap identified — `vendor:approve` and `vendor:reject` CLI aliases:**

`cli.js` defines `vendor:approve` and `vendor:reject` as aliases that call
`c.svc.vendors.review()` directly. After Correction 4 is implemented, `vendors/service.js`
`review()` will check `is_local_only` and reject attempts to approve mirrored vendors. The
CLI aliases will therefore automatically respect the restriction through the service layer.
No separate CLI guard is needed. This is correct behavior.

**No blocking issues.**

---

---

## B. Five Remaining Requirements

### B.1 — Cross-Environment Identity and Relationship Integrity

**Three distinct identity concepts exist for every synchronized record:**

| Concept | Column | Type | Scope |
|---|---|---|---|
| Local database PK | `id` | INT autoincrement | Local only; meaningless in other environments |
| Production source PK | `production_id` | INT nullable | Set on mirrored records; null for locally-created |
| Stable cross-environment identity | `sync_ref` | UUID | Set on submitted entities; stable across both environments |

**Users are the exception:** `user_ref` (8-digit, immutable, DB-generated) serves as the
stable cross-environment identity. No `sync_ref` or `production_id` is needed on `User`.

**Relationship mapping during import — complete table:**

| Relationship | Resolution method |
|---|---|
| `MenuItem.vendor_id` | Look up `Vendor` by `sync_ref` |
| `Order.vendor_id` | Look up `Vendor` by `sync_ref` |
| `Order.customer_id` | Look up `User` by `user_ref` |
| `OrderItem.order_id` | Resolved via parent `Order.production_id` (cascade) |
| `OrderItem.menu_item_id` | Look up `MenuItem` by `production_id` (Production integer PK of the item) |
| `Review.vendor_id` | Look up `Vendor` by `sync_ref` |
| `Review.user_id` | Look up `User` by `user_ref` |
| `Review.order_id` | Look up `Order` by `production_id` |
| `ReviewPhoto.review_id` | Resolved via parent `Review.production_id` (cascade) |
| `Favorite.vendor_id` | Look up `Vendor` by `sync_ref` |
| `Favorite.user_id` | Look up `User` by `user_ref` |
| `CollectionItem.collection_id` | Resolved via parent `Collection.sync_ref` |
| `CollectionItem.menu_item_id` | Look up `MenuItem` by `sync_ref` (for submitted packages) or `production_id` (for inbound sync) |
| `Promo.vendor_id` | Look up `Vendor` by `sync_ref` |

**Handling missing parent records:**

When a dependent record's parent cannot be resolved locally (e.g. an Order references a
Vendor not yet in the local database), the import engine:
1. Logs the deferred record with its `production_id`, entity type, and the missing
   parent reference.
2. Continues importing other records.
3. On the next sync cycle, retries all deferred records before processing new ones.
4. After 3 consecutive sync cycles with unresolved deferrals, marks the record as
   `IMPORT_FAILED` in a `SyncImportError` log table and alerts the operator via
   `sync:status`.

**Handling duplicate identities:**

A `UNIQUE` constraint on `production_id` (for mirrored entities) and `sync_ref` (for
submitted entities) prevents duplicate rows at the database level. The import engine uses
`INSERT ... ON CONFLICT (production_id) DO UPDATE` (upsert) for all mirrored entities.
*(Refinement [I-11]: the conflict key depends on the entity, as follows. The full matrix is §G.3.)*

| Entities | Conflict key |
|---|---|
| Category B mirrors (`Order`, `Review`, `Promo`) | `production_id` |
| Category A entities (`Vendor`, `MenuItem`, `Category`, `Collection`) | `sync_ref` |
| `User` | `user_ref` |
| `Favorite` | `(user_id, vendor_id)`, after resolving `(user_ref, vendor.sync_ref)` |
A conflict on `sync_ref` during a locally-created entity insert indicates a UUID collision
(astronomically unlikely) and is treated as a fatal import error requiring manual
investigation.

**Handling invalid references:**

A reference to a `user_ref` that does not exist locally means the User was not included in
the sync scope. The import engine defers the dependent record (same mechanism as missing
parent). Users are never created locally from a sync import; they must be explicitly included
in the sync scope.

---

### B.2 — Vendor Data Ownership and Local Operational Overlays

**Decision required (from Correction 4 refinement):** inline columns vs. dedicated overlay table.

**Recommendation: dedicated `VendorLocalOverlay` table.**

**Decision D-1: APPROVED by the Platform Owner on 2026-12-14.** Local operational and moderation
state for Production-mirrored vendors is stored in a separate `VendorLocalOverlay` table. Local-only
columns are **not** added to `Vendor`. The database model and migration are **not** created by this
approval; they belong to the schema stage (§E, Stage 2).

**Three kinds of vendor data, kept distinct:**

| Kind | Where it lives | Who may change it |
|---|---|---|
| Production-owned vendor information | `Vendor` columns of a mirrored row (`is_local_only = false`) | Production only, through inbound sync |
| Locally created vendors | `Vendor` row with `is_local_only = true` | Offline services, subject to normal permissions; submitted through the outbox |
| Local decisions about a Production-mirrored vendor | `VendorLocalOverlay` row | Offline services only; never synchronized |

**Approved overlay content.** This is the canonical column specification; §D shows the matching
SQL.

| Column | Purpose |
|---|---|
| `vendor_id` (PK, FK `Vendor`) | One overlay row per mirrored vendor |
| `suspended_at`, `suspended_reason` | Local suspension (moderation state) |
| `suspended_by_id` (FK `User`, `ON DELETE SET NULL`), `suspended_by_label` | Who suspended the vendor locally |
| `note`, `note_updated_at`, `note_updated_by_id` (FK `User`, `SET NULL`), `note_updated_by_label` | Local administrative note and its author |
| `created_at`, `updated_at` | Row timestamps |

Future local operational fields are added to this table, never to `Vendor`.

**Rules:**
- **Auditability.** Every overlay change writes an `AuditLog` record in the **same transaction**,
  through the existing `audit.record()`, with `environment = 'OFFLINE'`. Examples of action names:
  `vendor.local_suspended`, `vendor.local_reinstated`, `vendor.local_note_updated`. The overlay
  holds the current state; `AuditLog` holds the history.
- **No overwrite in either direction.**
  - The import engine never reads or writes `VendorLocalOverlay`.
  - Inbound upserts change only `Vendor` columns.
  - Overlay rows are never included in any package.
  - Overlay changes never touch `Vendor` columns.
- **Locally created vendors** have no overlay row. Local decisions on them act on the `Vendor` row
  itself (table below).
- **Protection.** Overlay rows are protected data (§G.6). They survive the local → mirrored
  transition (step 5 below) and are removed only by an explicit, audited action.

Rationale confirmed by reading `vendors/service.js`: the `LIST_SELECT` constant and `row()`
function select a fixed set of columns. Adding local-only columns to `Vendor` would require
modifying `LIST_SELECT` and `row()` in a way that is meaningful only offline. A separate
overlay table keeps the `Vendor` model clean and Production queries unaffected.

**Ownership rules enforced at the service layer:**

| Operation | `is_local_only = true` | `is_local_only = false` (mirrored) |
|---|---|---|
| `review()` approve/reject | Permitted | Rejected: `CONFLICT` |
| `markVerified()` | Permitted | Rejected: `CONFLICT` |
| `suspendBusiness()` | Writes `Vendor.suspended_at` | Writes `VendorLocalOverlay.suspended_at` |
| `reinstateBusiness()` | Clears `Vendor.suspended_at` | Clears `VendorLocalOverlay.suspended_at` |
| `get()` / `list()` | Returns `approvalStatus` | Returns `approvalStatus` + `localSuspended` |

**Visibility logic (offline):**

```
visible = (approval_status = 'APPROVED') AND (suspended_at IS NULL) AND (local_overlay.suspended_at IS NULL OR local_overlay IS NULL)
```

For locally-created vendors, `local_overlay` is always null; visibility depends only on
`approval_status` and `suspended_at`.

**Sync transition (local → mirrored):**

When Production accepts a locally-created vendor and the next incremental sync runs:
1. The sync engine finds the vendor by `sync_ref` in the inbound package.
2. Sets `is_local_only = false` on the local record.
3. Sets `production_id` to Production's integer PK for this vendor.
4. The vendor is now treated as a mirror. Future Production changes overwrite local data.
5. The `VendorLocalOverlay` row (if any) is retained — local suspension state persists
   until explicitly cleared.

---

### B.3 — Reliable Full and Incremental Synchronization

**Full synchronization:**

Production assembles the full-sync package inside a single read transaction
(`BEGIN; SET TRANSACTION ISOLATION LEVEL REPEATABLE READ; ... COMMIT`). This ensures a
consistent snapshot: no record is partially updated during extraction. The package manifest
records the transaction's snapshot timestamp as `snapshot_at`.

*(Refinement [M-1 / D-5]: the package is described as signed, but no Production signing key
exists yet. See §F.3, D-5.)*

*(Refinement [M-5 / D-6]: the initial full sync assumes the offline database holds no pre-existing
rows. That precondition is open decision D-6.)*

Import is idempotent via upsert on `production_id` *(Refinement [I-11]: or `sync_ref` /
`user_ref`, per §G.3)*. Dependency order:
`User → Category → Vendor → MenuItem → Collection → CollectionItem → Order → OrderItem → Review → ReviewPhoto → Promo → Favorite`.

Each entity type is imported in a separate transaction. If one entity's import fails, the
import continues with the next entity. Failed entities are logged in `SyncImportError`.
The `SyncCheckpoint` is set only after all entities of a given type are successfully
imported. An interrupted import resumes by re-running the full import; idempotency makes
this safe.

**Incremental synchronization:**

Cursor: composite `(updated_at, id)` — not timestamp alone (see Correction 11 refinement).
The `SyncCheckpoint` table stores `last_synced_at TIMESTAMPTZ` and `last_synced_id INT`.

Query pattern on Production:
```sql
SELECT * FROM "Vendor"
WHERE (updated_at, id) > ($checkpoint_at, $checkpoint_id)
ORDER BY updated_at ASC, id ASC
LIMIT $page_size;
```

This is deterministic, handles ties, and is immune to clock skew within a single database.
*(Refinement [M-6]: one residual gap remains. A trigger's `NOW()` is the **transaction start**
time. A transaction that started before an extraction but commits after it carries an
`updated_at` that is earlier than the advanced checkpoint, so it would be skipped. Each extraction
therefore re-reads a configurable overlap window before the checkpoint. Re-delivered rows are
harmless because import is an idempotent upsert. See §G.4.)*

**Deletions:** Production maintains a `SyncDeletion` log. When a record is soft-deleted
(or hard-deleted for entities without soft-delete), Production inserts a row into
`SyncDeletion(entity_type, production_id, sync_ref, deleted_at)`. The incremental sync
package includes all `SyncDeletion` entries since the last checkpoint. The offline engine
removes the corresponding local mirror.

*(Refinement [M-6 / M-7 / M-8]:*
- *Soft deletes travel as ordinary updates through the cursor.*
- *`SyncDeletion` records **hard** deletes only, written by `AFTER DELETE` triggers on Production
  (§G.5).*
- *Change tracking for each entity is specified in §G.4.*
- *Removing a local mirror is subject to the protected-data rule (§G.6). A mirror with local-only
  dependants, an overlay row or unsynchronized outbox entries is **not** removed; the removal is
  recorded as unresolved in `SyncImportError`.)*

**Concurrent updates:** The offline environment is single-user (one operator at a time for
sync operations, enforced by Owner TOTP requirement). Production-side extraction runs in a
repeatable-read transaction. No concurrent update handling is needed beyond the composite
cursor.

**Checkpoint advancement:** The checkpoint is advanced only after the entire batch for an
entity type is successfully imported and committed. If the import of a batch fails midway,
the checkpoint is not advanced. The next sync re-fetches from the last successful checkpoint.

**Checkpoint rollback:** If an operator needs to re-sync from an earlier point (e.g. after
discovering a data corruption), the `sync:checkpoint:reset --entity-type <type> --to <ISO-timestamp>`
command resets the checkpoint. This requires Owner TOTP. The next incremental sync
re-fetches all records since the reset timestamp.

*(Refinement [I-10 / M-11]: the import engine writes **no** outbox entries. Only the service
functions listed in §G.9 capture outbox entries. Inbound Production data can therefore never be
re-submitted to Production. This is the import-loop guarantee; `sync_source` is attribution only.)*

---

### B.4 — Complete Package and Outbox Lifecycle

**Two separate state machines:**

**SyncOutbox entry states (per change):**

*(Refinement [I-5 / M-10]. The original diagram showed `REJECTED → PENDING`, made `ABANDONED` an
entry state, and showed `SUBMITTED → FAILED`. Those statements contradicted the text of this
report. They are replaced by this single transition table.)*

| From | To | Trigger |
|---|---|---|
| — | `PENDING` | Entity change committed (same transaction) |
| `PENDING` | `PACKAGED` | `sync:package:assemble` |
| `PACKAGED` | `PENDING` | `sync:package:abandon` (Owner TOTP); the package becomes `ABANDONED` |
| `PACKAGED` | `SUBMITTED` | `sync:package:transfer` (Owner TOTP) |
| `SUBMITTED` | `ACCEPTED` | `sync:package:confirm`: receipt outcome `ACCEPTED` (terminal state) |
| `SUBMITTED` | `REJECTED` | `confirm`: outcome `REJECTED_FINAL` (failed Production validation). Operator review; not re-queued |
| `SUBMITTED` | `PENDING` | `confirm`: outcome `RETRYABLE`; `retry_count++` |
| `SUBMITTED` | `FAILED` | `confirm`: outcome `RETRYABLE` with `retry_count` reaching 5. Operator review |
| `REJECTED` / `FAILED` | `PENDING` | Explicit operator re-queue after correction (Owner TOTP); `retry_count` reset |

**There are no automatic time-based transitions.**

**SyncPackage states (per package):**
```
ASSEMBLED → EXPORTED → TRANSFERRED → RECEIVED → VALIDATED → ACCEPTED
                                                           ↘ REJECTED
                                                           ↘ PARTIAL
ASSEMBLED → ABANDONED (operator action, requires Owner TOTP)
```

**Lifecycle steps with explicit transitions:**

1. **Change created:** Entity is created/updated/deleted in a transaction. Outbox entry
   written in the same transaction with `status = PENDING`.

2. **Added to outbox:** Outbox entry exists with `status = PENDING`, `manifest_id = null`.

3. **Included in a package:** `sync:package:assemble` runs. All `PENDING` entries are
   included. Outbox entries set to `status = PACKAGED`, `manifest_id` set. `SyncPackage`
   record created with `status = ASSEMBLED`.

4. **Package exported:** `sync:package:export --manifest-id <id>` writes the signed package
   file to disk. `SyncPackage.status` → `EXPORTED`. Outbox entries remain `PACKAGED`.

5. **Package transferred:** `sync:package:transfer --manifest-id <id>` is run by the
   operator after physical transfer (USB delivery, secure copy). Requires Owner TOTP.
   `SyncPackage.status` → `TRANSFERRED`. Outbox entries → `SUBMITTED`.

6. **Package received by Production:** Production's import endpoint receives the file.
   *(Refinement [I-15]: through `sync:package:receive`, a terminal command, not an HTTP route.)*
   `SyncPackage` record created on Production with `status = RECEIVED`.

7. **Package validated:** Production verifies signature, payload hash, schema version.
   `SyncPackage.status` → `VALIDATED` (or `REJECTED` if validation fails).

8. **Package accepted/rejected/partial:** Production applies the import.
   `SyncPackage.status` → `ACCEPTED`, `REJECTED`, or `PARTIAL`.

9. **Local reconciliation:** Operator runs `sync:package:confirm --manifest-id <id>` on
   the offline machine. Outbox entries → `ACCEPTED` or `REJECTED`. `retry_count` incremented
   for rejected entries. Entries with `retry_count >= 5` → `FAILED`.
   *(Refinement [M-10]: `confirm` reads Production's **result receipt** file (§G.8), which carries
   one outcome per outbox entry. The receipt is the return channel; it was not defined before.
   Entry transitions follow the table above. How the receipt is authenticated depends on
   decision D-5.)*

**Interrupted transfer:** If the package file is lost in transit, the operator runs
`sync:package:transfer` again with the same `manifest_id`. Production's idempotency check
(Correction 10) handles the re-submission safely.

**Repeated import:** Production's `manifest_id` uniqueness constraint prevents double
processing. Exact retry returns the original result.

**Package abandonment:** `sync:package:abandon --manifest-id <id>` (Owner TOTP required).
Sets `SyncPackage.status = ABANDONED`. Resets all associated outbox entries to `PENDING`.
The package file should be securely deleted by the operator.
*(Refinement [I-5]: `abandon` is permitted only from `ASSEMBLED` or `EXPORTED`. Once a package is
`TRANSFERRED`, Production may already hold it, so re-packaging its entries would risk duplicate
application.)*

**No automatic time-based state transitions.** All state changes require explicit operator
action or Production response.

---

### B.5 — Offline Admin Permissions and Production Authority

**Existing permission model is unchanged.** The 21 assignable permissions and 5 owner-only
powers in `permissions.js` are not modified. New sync-specific keys are additive.

**Complete permission boundary table:**

| Operation | Offline permitted | Production required | Permission |
|---|---|---|---|
| View customers, vendors, orders, reviews | Yes | No | Existing permissions |
| Suspend/reinstate customers | Yes | No | `customers.suspend` |
| Suspend mirrored vendor (local overlay) | Yes | No | `businesses.suspend` |
| Approve/reject local-only vendor | Yes | No | `businesses.review` |
| Approve/reject mirrored vendor | No | Yes | `businesses.review` (Production) |
| View audit log | Yes | No | `audit.view` |
| Manage categories (local) | Yes | No | `marketplace.manage` |
| Support case management | Yes | No | `support.manage` |
| Recruitment operations | Yes | No | `recruitment.assist` |
| View sync status/outbox | Yes | No | `sync.view` |
| Assemble submission package | Yes | No | `sync.package` |
| Mark package as transferred | Yes (Owner TOTP) | No | Owner only |
| Import incremental sync | Yes | No | `sync.import` — *Refinement [I-7]: Stage 7 and Correction 11 instead require Owner TOTP; open decision **D-10*** |
| Receive package on Production | No | Yes | `sync.receive` |
| Review/approve package on Production | No | Yes (Owner TOTP) | Owner only |
| Apply package on Production | No | Yes (Owner TOTP) | Owner only |
| Modify Production permissions | No | Yes | Owner only |

*(Refinement [D-4 / D-7]: rows granted to Admins through `sync.*` keys are reachable only through
Admin Portal routes, because terminal actors carry no Admin permissions (D-4). "Suspend/reinstate
customers" acts on mirrored `User` rows (D-7).)*

**Production authority isolation:**

Production never trusts offline permission assignments. When a package arrives at Production:
1. The Ed25519 signature is verified (Correction 1).
2. The `submitted_by` actor in the package manifest is recorded for audit purposes only.
3. Production applies its own permission check: the operator running `sync:package:review`
   on Production must be the Production Owner with a valid Production TOTP code.
4. Production validates all entity data against its own business rules independently.
5. Production's own audit log records the import with the Production actor, not the offline actor.
   *(Refinement [M-9], confirmed requirement. "Not the offline actor" is withdrawn. Production's
   audit records each applied change with **both** parties:*
   - *the Production-side actor and application identity, which is the authority*
   - *the original offline actor (role and label from the outbox entry), origin environment
     `OFFLINE` and the `manifest_id`, which are attribution*

   *Offline actor attribution is never discarded. The specification is §G.7.)*

**Stale permission handling:**

If an Admin's permissions are changed in Production while the offline environment is running,
the offline environment does not automatically learn of the change. The offline environment's
permission assignments are independent. This is by design: the offline environment is
air-gapped. When the offline environment next syncs, the Admin's Production permissions are
not downloaded (permissions are not in the sync scope — they are platform configuration, not
marketplace data). The offline Admin retains their offline-assigned permissions until the
offline Owner explicitly changes them.

This is the correct behavior: offline permissions are managed by the offline Owner, Production
permissions are managed by the Production Owner. They are independent.

---

---

## C. Final Architecture

### Production Environment
- Node.js API on Render (or equivalent), bound to `0.0.0.0`.
- Neon PostgreSQL (remote). `NODE_ENV=production`, `ISOKOHUB_ENV` unset.
- `databaseTarget.environment = 'PRODUCTION'`.
- Full Admin Portal, all 21 permissions + 5 owner-only powers active.
- ImageKit for image storage (required in production).
- Brevo for email (required in production).
- Receives offline packages via `sync:package:review` CLI (Owner TOTP required).
  *(Refinement [I-6]: the full intake sequence is `sync:package:receive` → `review` → `apply`.)*
- Maintains `SyncDeletion` log for incremental sync exports.
- `OFFLINE_PACKAGE_VERIFY_KEY` holds the offline environment's Ed25519 public key.

### Connected Local Workspace
- Node.js API on `127.0.0.1`, `NODE_ENV=development`, `ISOKOHUB_ENV` unset.
- Local PostgreSQL on loopback, database name is NOT `isokohub_local`.
- `databaseTarget.environment = 'DEVELOPMENT'`.
- Used for feature development and testing. Not for offline administration.
- No sync operations. No package signing keys.

### Truly Offline Local Workspace
- Node.js API on `127.0.0.1`, `ISOKOHUB_ENV=offline`, `NODE_ENV=development`.
- Local PostgreSQL on loopback, database name = `isokohub_local`.
- `databaseTarget.environment = 'OFFLINE'`.
- Started via `npm run offline:dev` (routes through `scripts/offline.js`).
- Full Admin Portal available. Owner enrolled separately (KeePass entry: "IsokoHub: Platform Owner (Offline)").
- ImageKit falls back to local disk (`imageKit.js` already handles this).
- Brevo disabled (no email service offline). Password reset emails not sent.
- Google sign-in disabled (no credentials offline).
- `PACKAGE_SIGNING_PRIVATE_KEY` holds the Ed25519 private key for package signing.

### Full Synchronization (Production → Offline, one-time)
1. Production Owner runs `sync:full:download` — assembles signed package in a
   `REPEATABLE READ` transaction. Package includes: Categories, active Vendors, MenuItems,
   published Collections, CollectionItems, referenced Users, Orders (90-day window),
   OrderItems, Reviews, ReviewPhotos, active Promos, Favorites.
2. Package physically transferred to offline machine.
3. Offline Owner runs `sync:full:import` — verifies signature, imports in dependency order
   using upsert on `production_id`, sets `SyncCheckpoint` for each entity type.
4. Interrupted imports resume by re-running `sync:full:import` (idempotent).

### Incremental Synchronization (Production → Offline, ongoing)
1. Offline Owner runs `sync:incremental:request --since <checkpoint>` to generate a request
   manifest (entity types + composite cursors).
2. Production Owner runs `sync:incremental:download --request <file>` — assembles signed
   incremental package using `(updated_at, id) > (checkpoint_at, checkpoint_id)` cursor.
   Includes `SyncDeletion` entries since checkpoint.
3. Package physically transferred to offline machine.
4. Offline Owner runs `sync:incremental:import` — upserts changed records, applies
   deletions, advances `SyncCheckpoint`.

### Submission (Offline → Production)
1. Offline Admin/Owner assembles outbox entries into a package: `sync:package:assemble`.
2. Package exported to file: `sync:package:export`.
3. Package physically transferred. Offline Owner marks as transferred: `sync:package:transfer`
   (Owner TOTP). Outbox entries → `SUBMITTED`.
4. Production Owner imports: `sync:package:review` (Owner TOTP). Production verifies
   signature, payload hash, validates entities, applies changes.
5. Offline Owner confirms result: `sync:package:confirm`. Outbox entries → `ACCEPTED` or
   `REJECTED`.

### Offline Package Exchange
- Format: signed JSON manifest + binary payload (JSON-encoded entity snapshots + file attachments).
- Signing: Ed25519. Private key on offline machine only. Public key on Production only.
- Canonical JSON: keys sorted alphabetically, no whitespace, UTF-8.
  *(Refinement [M-2]: RFC 8785 (JCS). Ed25519 signs the canonical manifest bytes. The manifest
  includes `files[]`. See §G.1.)*
- Replay protection: `manifest_id` (UUID v4) stored in `SyncPackage` on Production.
- Idempotency: same `manifest_id` + same `payload_hash` → return original result.
- Confidentiality: operator's responsibility at transport layer (encrypted USB/archive).
  *(Refinement [D-8]: signatures give integrity and origin authentication, **not**
  confidentiality. Whether package encryption becomes mandatory is open decision D-8.)*
- *(Refinement [M-1]: Production → Offline package authenticity has no key yet; open decision
  D-5.)*

### Authentication and Permissions
- TOTP: RFC 6238, HMAC-SHA1, 6 digits, 30s. Secrets encrypted with environment-specific
  `PLATFORM_SECRET_KEY`. Each environment enrolls independently.
- KeePass: two entries — "IsokoHub: Platform Owner" (Production) and
  "IsokoHub: Platform Owner (Offline)" (Offline). Label set by `startSetup()` checking
  `config.isOffline`.
- Permissions: 21 assignable + 5 owner-only + 7 new sync keys (4 offline-side, 3 production-side).
  *(Verified 2026-12-14: `permissions.js` holds 21 `PERMISSIONS` and 5 `OWNER_ONLY`. Which new
  sync keys are assignable and which are Owner-only depends on D-4 and D-10.)*
- *(Refinement [M-4], confirmed requirement: credentials and secrets are never synchronized. The
  `User` field allowlist is §G.2.)*
- Offline permissions managed by offline Owner. Production permissions managed by Production Owner.
  They are independent and not synchronized.
- All terminal grant operations require Owner TOTP via `ownerTerminalActor()` in `provisioning.js`.

### Audit and Monitoring
- `AuditLog` gains `environment TEXT NOT NULL` column (migration `o_sync_foundations`).
- Every audit record carries the environment it was written in.
- Append-only trigger updated to guard `environment` column.
- Offline audit records are local only; they are not submitted to Production.
  *(Refinement [M-9]: the offline actor of each submitted change still reaches Production's audit
  log as attribution, via the outbox entry. See §G.7.)*
- Monitoring follows the confirmed lifecycle: Observation → Shadow Mode → Review/Calibration →
  Controlled Enforcement. No automatic stage advancement. **Enforcement never activates
  automatically.** *(Refinement [I-15]: the stage name was given as "Review"; the explicit
  enforcement rule was added.)*
- All existing audit, support, moderation, and CLI infrastructure reused without duplication.

### Storage and Backups
- Public uploads: `server/uploads/` (JPG/PNG/WebP). Eligible for package inclusion.
- Private storage: `server/storage/private/` (PDF/JPG/PNG). Never included in packages.
- Offline backups: `pg_dump` with SHA-256 verification, stored in `database/backups/`.
- Existing `db-backup.js` script reused. No new backup infrastructure.
- File cleanup: only files not referenced by any entity may be cleaned up. Cleanup requires
  explicit operator action, not automatic deletion.
- *(Refinement [M-8], confirmed requirement:* ordinary cleanup must never remove unsynchronized,
  unresolved or protected data. This covers outbox entries not yet `ACCEPTED`, unresolved import
  errors, local-only entities, files referenced by pending packages and protected backups. See
  §G.6.)

---

---

## D. Database and Migration Plan

All migrations are additive. No existing migration is modified. Migrations run in
alphabetical order; `o` follows `n_recruitment_candidate_suspension`.

---

### Migration `o_sync_foundations`

**Purpose:** Stable identity columns, overlay model, environment attribution on audit log.
Must run before any sync logic is implemented.

**`Vendor` table:**
- ADD `sync_ref UUID` — nullable initially, backfilled with `gen_random_uuid()`, then
  `NOT NULL UNIQUE`. Immutability trigger (pattern from `h_user_reference_numbers`).
- ADD `is_local_only BOOLEAN NOT NULL DEFAULT false`.
- ADD `production_id INT UNIQUE` — nullable.
- ADD `sync_source TEXT` — nullable; set to `'OFFLINE_IMPORT'` on Production when importing.

**`MenuItem` table:**
- ADD `sync_ref UUID` — same pattern as Vendor.
- ADD `is_local_only BOOLEAN NOT NULL DEFAULT false`.
- ADD `production_id INT UNIQUE` — nullable.
- ADD `sync_source TEXT` — nullable.

**`Category` table:**
- ADD `sync_ref UUID` — same pattern.
- ADD `is_local_only BOOLEAN NOT NULL DEFAULT false`.
- ADD `sync_source TEXT` — nullable.
- Note: `Category` has no `production_id` because it is a submitted entity (Category A),
  not a mirrored-only entity. Its `sync_ref` is the stable identity.

**`Collection` table:**
- ADD `sync_ref UUID` — same pattern.
- ADD `is_local_only BOOLEAN NOT NULL DEFAULT false`.
- ADD `sync_source TEXT` — nullable.
- Note: `Collection` already has `@updatedAt` (Prisma-managed). Replace with a DB trigger
  for consistency with raw SQL updates. The trigger fires `BEFORE UPDATE FOR EACH ROW` and
  sets `updated_at = NOW()` when any column other than `updated_at` changes.

**`Promo` table:**
- ADD `production_id INT UNIQUE` — nullable.
- ADD `sync_source TEXT` — nullable.

**`Order` table:**
- ADD `production_id INT UNIQUE` — nullable.
- ADD `sync_source TEXT` — nullable.

**`Review` table:**
- ADD `production_id INT UNIQUE` — nullable.
- ADD `sync_source TEXT` — nullable.

**`AuditLog` table:**
- Disable `AuditLog_append_only` trigger within transaction.
- ADD `environment TEXT` — nullable initially.
- Backfill: `CASE WHEN current_database() = 'isokohub_local' THEN 'OFFLINE' WHEN current_database() LIKE '%test%' THEN 'TESTING' WHEN current_database() LIKE '%dev%' THEN 'DEVELOPMENT' ELSE 'PRODUCTION' END`.
  *(Refinement [I-14]: the `ELSE 'PRODUCTION'` branch contradicts Correction 3's rule that
  unrecognised databases are never silently treated as Production. The `%test%` / `%dev%`
  branches are name heuristics. How unrecognised databases are handled is open decision
  **D-11**. Options are in §F.3.)*
- SET NOT NULL.
- SET DEFAULT (same CASE expression).
- Replace `audit_log_append_only` trigger function to include `environment` in the column check.
- Re-enable trigger.

**New table `VendorLocalOverlay`** *(D-1 approved 2026-12-14. Columns follow §B.2; the
attribution and timestamp columns were added on approval.)*:
```sql
CREATE TABLE "VendorLocalOverlay" (
  "vendor_id"             INTEGER NOT NULL PRIMARY KEY,
  "suspended_at"          TIMESTAMPTZ,
  "suspended_reason"      TEXT,
  "suspended_by_id"       INTEGER,
  "suspended_by_label"    TEXT,
  "note"                  TEXT,
  "note_updated_at"       TIMESTAMPTZ,
  "note_updated_by_id"    INTEGER,
  "note_updated_by_label" TEXT,
  "created_at"            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at"            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "VendorLocalOverlay_vendor_id_fkey"
    FOREIGN KEY ("vendor_id") REFERENCES "Vendor"("id") ON DELETE CASCADE,
  CONSTRAINT "VendorLocalOverlay_suspended_by_id_fkey"
    FOREIGN KEY ("suspended_by_id") REFERENCES "User"("id") ON DELETE SET NULL,
  CONSTRAINT "VendorLocalOverlay_note_updated_by_id_fkey"
    FOREIGN KEY ("note_updated_by_id") REFERENCES "User"("id") ON DELETE SET NULL
);
```
*`ON DELETE CASCADE` from `Vendor` remains. Under §G.6 the import engine checks for an overlay row
**before** any inbound vendor removal, so the cascade never fires as part of sync.*

**`updated_at` DB triggers for `Vendor`, `MenuItem`, `Category`:**
These models currently lack `@updatedAt` in the Prisma schema (confirmed by reading
`schema.prisma`). Add DB triggers:

*(Refinement [I-12]: re-verified 2026-12-14, and the claim above is only partly correct.*
- *`Vendor` and `MenuItem` have **no** `updated_at` column.*
- *`Category`, `Order` and `Collection` **already** have `updated_at DateTime @updatedAt`, which
  Prisma maintains but raw SQL does not advance.*
- *`Review`, `Promo`, `Favorite` and `User` have no `updated_at`.*

*The full per-entity change-tracking scope is §G.4. Its approval is decision **D-3**.)*
```sql
CREATE OR REPLACE FUNCTION isokohub_set_updated_at() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Vendor_updated_at"
  BEFORE UPDATE ON "Vendor"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
  EXECUTE FUNCTION isokohub_set_updated_at();
-- Same for MenuItem, Category
```

Add `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` to `Vendor`, `MenuItem`, `Category`
if not already present. Backfill to `created_at`.

**Indexes added:**
- `CREATE INDEX "Vendor_sync_ref_idx" ON "Vendor"("sync_ref")` (for sync lookups).
- `CREATE INDEX "Vendor_production_id_idx" ON "Vendor"("production_id")`.
- `CREATE INDEX "MenuItem_sync_ref_idx" ON "MenuItem"("sync_ref")`.
- `CREATE INDEX "MenuItem_production_id_idx" ON "MenuItem"("production_id")`.
- `CREATE INDEX "Category_sync_ref_idx" ON "Category"("sync_ref")`.
- `CREATE INDEX "Collection_sync_ref_idx" ON "Collection"("sync_ref")`.
- `CREATE INDEX "Order_production_id_idx" ON "Order"("production_id")`.
- `CREATE INDEX "Review_production_id_idx" ON "Review"("production_id")`.
- `CREATE INDEX "Promo_production_id_idx" ON "Promo"("production_id")`.
- `CREATE INDEX "AuditLog_environment_idx" ON "AuditLog"("environment")`.

**Rollback strategy:** All changes are additive (new columns, new tables, new indexes,
new triggers). Rollback removes the added objects. Existing data is unaffected. The
`AuditLog` trigger replacement is the only change to existing objects; the original trigger
function is saved before replacement so it can be restored on rollback.

---

### Migration `p_sync_engine`

**Purpose:** Sync infrastructure tables. Depends on `o_sync_foundations`.

**New table `SyncOutbox`:**
```
id INT PK autoincrement
entity_type TEXT NOT NULL        -- 'Vendor'|'MenuItem'|'Category'|'Collection'
entity_id INT NOT NULL           -- local integer PK
sync_ref TEXT NOT NULL           -- UUID
operation TEXT NOT NULL          -- 'INSERT'|'UPDATE'|'DELETE'
payload JSONB                    -- null for DELETE
actor_id INT                     -- FK User nullable
actor_role TEXT NOT NULL
actor_label TEXT
captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
entity_updated_at TIMESTAMPTZ    -- copy of entity's updated_at at capture time
manifest_id TEXT                 -- set when included in a package
submitted_at TIMESTAMPTZ
status TEXT NOT NULL DEFAULT 'PENDING'
retry_count INT NOT NULL DEFAULT 0
last_error TEXT
INDEX (status, captured_at)
INDEX (sync_ref)
INDEX (manifest_id)
```

**New table `SyncPackage`:**
```
id INT PK autoincrement
manifest_id TEXT NOT NULL UNIQUE
environment_id TEXT NOT NULL     -- 'OFFLINE'
status TEXT NOT NULL DEFAULT 'ASSEMBLED'
payload_hash TEXT NOT NULL       -- SHA-256 hex of payload bytes
entity_count INT NOT NULL
schema_version INT NOT NULL DEFAULT 1
assembled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
exported_at TIMESTAMPTZ
transferred_at TIMESTAMPTZ
received_at TIMESTAMPTZ          -- set on Production
validated_at TIMESTAMPTZ         -- set on Production
accepted_at TIMESTAMPTZ          -- set on Production
rejected_at TIMESTAMPTZ          -- set on Production
submitted_by_id INT              -- FK User nullable
rejection_reason TEXT
INDEX (status)
INDEX (assembled_at)
```

*(Refinement [M-2 / M-10], additional columns:*

```
package_type TEXT NOT NULL       -- 'SUBMISSION' | 'FULL' | 'INCREMENTAL'
direction TEXT NOT NULL          -- 'OFFLINE_TO_PRODUCTION' | 'PRODUCTION_TO_OFFLINE'
signing_key_fingerprint TEXT NOT NULL  -- SHA-256 hex of the verifying public key
origin_actor_label TEXT          -- manifest.submitted_by, kept for attribution (M-9)
result_receipt_hash TEXT         -- SHA-256 of the result receipt (§G.8), set when produced or consumed
```

*`environment_id` stays the environment that **wrote** the row. Both environments use this one
table. Production creates its row at `RECEIVED`; Offline creates its row at `ASSEMBLED`.)*

**New table `SyncCheckpoint`:**
```
entity_type TEXT NOT NULL
direction TEXT NOT NULL          -- 'INBOUND'|'OUTBOUND'
last_synced_at TIMESTAMPTZ NOT NULL
last_synced_id INT NOT NULL DEFAULT 0
updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
PRIMARY KEY (entity_type, direction)
```

**New table `SyncDeletion`:**
```
id INT PK autoincrement
entity_type TEXT NOT NULL
production_id INT NOT NULL
sync_ref TEXT
deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
INDEX (entity_type, deleted_at)
```

*(Refinement [M-6 / M-7]:*
- *`production_id` becomes **nullable**.*
- *Add `entity_key JSONB`. Composite-key entities such as `Favorite` have no integer key; they
  are recorded as `{"user_ref": …, "vendor_sync_ref": …}`.*
- *The cursor index becomes `(deleted_at, id)`.*
- *Rows are written by `AFTER DELETE` triggers on Production (§G.5).)*

**New table `SyncImportError`:**
```
id INT PK autoincrement
entity_type TEXT NOT NULL
production_id INT
sync_ref TEXT
error_message TEXT NOT NULL
import_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
resolved_at TIMESTAMPTZ
manifest_id TEXT                 -- which package this came from (nullable for full sync)
INDEX (entity_type, resolved_at)
```

*(Refinement [non-blocking / M-8]:*
- *Add `attempt_count INT NOT NULL DEFAULT 1`. The "IMPORT_FAILED after 3 consecutive cycles"
  rule (§B.1) otherwise has nothing to count.*
- *Add `kind TEXT NOT NULL`, with values `'DEFERRED'` / `'IMPORT_FAILED'` / `'PROTECTED_REMOVAL'`.
  The third value records an inbound removal withheld by the protected-data rule (§G.6).)*

**Rollback strategy:** All new tables. Drop tables on rollback. No existing objects modified.

---

### Migration `q_offline_operations`

**Purpose:** Offline session tracking. Depends on `p_sync_engine`.

**New table `OfflineSession`:**
```
id INT PK autoincrement
started_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
ended_at TIMESTAMPTZ
operator_id INT                  -- FK User nullable
operator_label TEXT
sync_state_at_start JSONB        -- snapshot of SyncCheckpoint at session start
sync_state_at_end JSONB          -- snapshot of SyncCheckpoint at session end
notes TEXT
INDEX (started_at)
```

**Rollback strategy:** New table only. Drop on rollback.

---

### Prisma Schema Changes (summary)

The following models require additions to `schema.prisma`. No existing field is removed or
renamed.

| Model | New fields |
|---|---|
| `Vendor` | `sync_ref String? @unique`, `is_local_only Boolean @default(false)`, `production_id Int? @unique`, `sync_source String?`, `updated_at DateTime`, `local_overlay VendorLocalOverlay?` |
| `MenuItem` | `sync_ref String? @unique`, `is_local_only Boolean @default(false)`, `production_id Int? @unique`, `sync_source String?`, `updated_at DateTime` |
| `Category` | `sync_ref String? @unique`, `is_local_only Boolean @default(false)`, `sync_source String?`, `updated_at DateTime` |
| `Collection` | `sync_ref String? @unique`, `is_local_only Boolean @default(false)`, `sync_source String?` (updated_at already present) |
| `Promo` | `production_id Int? @unique`, `sync_source String?` |
| `Order` | `production_id Int? @unique`, `sync_source String?` |
| `Review` | `production_id Int? @unique`, `sync_source String?` |
| `AuditLog` | `environment String @default(dbgenerated(...))` |
| New: `VendorLocalOverlay` | full model as above |
| New: `SyncOutbox` | full model as above |
| New: `SyncPackage` | full model as above |
| New: `SyncCheckpoint` | full model as above |
| New: `SyncDeletion` | full model as above |
| New: `SyncImportError` | full model as above |
| New: `OfflineSession` | full model as above |

*(Refinement [I-12 / I-15]: corrections to the table above.)*

| Item | Correction |
|---|---|
| `sync_ref` | Declared `String @unique @default(dbgenerated("gen_random_uuid()")) @db.Uuid`. It is non-optional to match the migration's `NOT NULL` after backfill, and has a default so application creates receive a value. |
| `Vendor` / `MenuItem` new `updated_at` | Needs `@default(now())`, or creates fail. |
| `Category` | "updated_at DateTime" is **not** new: the column already exists with `@updatedAt`. |
| `Order` | Already has `@updatedAt` (`Collection` likewise). |
| Further columns | Change-tracking additions for `Review`, `Promo`, `Favorite` and `User` are listed in §G.4, subject to D-3. |
| `AuditLog.environment` | `@default(dbgenerated("<migration's default expression>"))`. |

---

---

## E. Implementation Roadmap

Each stage is independently testable. No stage introduces partially working sync behavior
into Production. Stages 1–3 are purely additive schema and config changes. Stages 4–6
implement the sync engine. Stage 7 implements the CLI commands.
*(2026-12-14: Stage C, the unified operations CLI, was added. It follows Stage 1, runs in parallel
with Stages 2–6, and precedes Stage 7. See §G.11.8.)*

---

### Stage 1 — Environment Classification and Config Hardening

**Objective:** Make environment classification explicit and fail-safe before any sync
columns exist.

**Files to modify:**
- `server/src/config/databaseTarget.js` — add `DEVELOPMENT` branch, accept `nodeEnv` option.
- `server/src/config/env.js` — add `UNKNOWN` startup failure, extend production guards to
  cover `TESTING` and `DEVELOPMENT`, pass `nodeEnv` to `classifyDatabaseUrl`.
- `server/src/platform/auth/authService.js` — one-line change: append `" (Offline)"` to
  `accountLabel` when `config.isOffline` is true in `startSetup()`.

**New files:** None.

**Dependencies:** None (no schema changes).

**Security considerations:** Startup failure on `UNKNOWN` environment prevents accidental
production operations against an unclassified database.

**Tests:**
- All 6 classification cases from Correction 3.
- `startSetup()` in offline mode returns `otpauth://` URI with "Offline" in label.
- `startSetup()` in production mode returns URI without "Offline".

**Acceptance criteria:** All existing tests pass. New classification tests pass. Server
starts correctly in all four environments.

**Rollback:** Revert the three file changes. No schema changes to undo.

---

### Stage 2 — Schema: Sync Foundations (Migration `o_sync_foundations`)

**Objective:** Add stable identity columns, overlay model, and audit environment column.

**Files to modify:**
- `server/prisma/schema.prisma` — add all new fields and models listed in Section D.
- `server/prisma/migrations/o_sync_foundations/migration.sql` — new migration file.

**New files:**
- `server/prisma/migrations/o_sync_foundations/migration.sql`

**Dependencies:** Stage 1 (environment classification must be correct before `environment`
column is backfilled).
*(Refinement [non-blocking]: the backfill uses `current_database()`, not the application
classifier. The real dependency is that new audit rows written after the migration take their
value from `config.databaseTarget.environment`, which Stage 1 makes fail-safe.)*

**Security considerations:** The `AuditLog` trigger disable/re-enable window is protected
by `ACCESS EXCLUSIVE` lock. No concurrent writes possible during migration.

**Tests:**
- Migration runs on `isokohub_local` → `AuditLog.environment = 'OFFLINE'` for all rows.
- Migration runs on production DB → `AuditLog.environment = 'PRODUCTION'` for all rows.
- After migration, `UPDATE "AuditLog" SET environment = 'X'` → trigger exception.
- Both triggers remain enabled after migration.
- `Vendor.sync_ref` is unique and immutable (trigger test).
- `Vendor.production_id` is unique (constraint test).
- `VendorLocalOverlay` cascade-deletes when Vendor is deleted.

**Acceptance criteria:** Migration applies cleanly on both `isokohub_local` and production
schema. All existing tests pass. New constraint tests pass.

**Rollback:** Drop added columns, drop new tables, drop new triggers, restore original
`audit_log_append_only` trigger function.

---

### Stage 3 — Schema: Sync Engine Tables (Migration `p_sync_engine`)

**Objective:** Add sync infrastructure tables.

**Files to modify:**
- `server/prisma/schema.prisma` — add `SyncOutbox`, `SyncPackage`, `SyncCheckpoint`,
  `SyncDeletion`, `SyncImportError`.
- `server/prisma/migrations/p_sync_engine/migration.sql` — new migration file.

**New files:**
- `server/prisma/migrations/p_sync_engine/migration.sql`

**Dependencies:** Stage 2.

**Security considerations:** None — new tables only, no existing data affected.

**Tests:**
- Tables created with correct columns, constraints, and indexes.
- `SyncPackage.manifest_id` unique constraint enforced.
- `SyncCheckpoint` composite PK enforced.

**Acceptance criteria:** Migration applies cleanly. All existing tests pass.

**Rollback:** Drop the five new tables.

---

### Stage 4 — Schema: Offline Operations Table (Migration `q_offline_operations`)

**Objective:** Add `OfflineSession` tracking table.

**Files to modify:**
- `server/prisma/schema.prisma` — add `OfflineSession`.
- `server/prisma/migrations/q_offline_operations/migration.sql` — new migration file.

**New files:**
- `server/prisma/migrations/q_offline_operations/migration.sql`

**Dependencies:** Stage 3.

**Tests:** Table created with correct columns and indexes.

**Rollback:** Drop `OfflineSession` table.

---

### Stage 5 — Sync Engine: Package Signing and Verification

**Objective:** Implement Ed25519 package signing (offline) and verification (production).
No CLI commands yet — this is the cryptographic core only.

**New files:**
- `server/src/sync/packageSigning.js` — `signManifest(manifest, privateKeyBase64url)`,
  `verifyManifest(manifest, signature, publicKeyBase64url)`, `canonicalJson(obj)`,
  `hashPayload(payloadBytes)`.
- `server/src/sync/keyProvisioning.js` — `generateSigningKeypair()` (returns base64url
  private and public keys), `derivePublicKey(privateKeyBase64url)`.

**Files to modify:**
- `server/src/config/env.js` — add `PACKAGE_SIGNING_PRIVATE_KEY` (offline only, optional
  with warning if absent), `OFFLINE_PACKAGE_VERIFY_KEY` (production only, optional with
  warning if absent).
  *(Refinement [I-2 / D-5]: no `PACKAGE_SIGNING_PUBLIC_KEY` variable, because the key is derived.
  Variables for a Production signing key are added only if D-5 introduces one. `canonicalJson`
  implements RFC 8785 (§G.1). `signManifest` signs the canonical bytes directly.)*

**Dependencies:** Stage 1 (environment classification needed to validate which key is required).

**Security considerations:**
- Private key never logged, never included in error messages.
- `canonicalJson` must produce identical bytes on both environments (sorted keys, no
  whitespace, UTF-8).
- Signature verification uses `crypto.verify()` with constant-time comparison.

**Tests:**
- Sign a manifest, verify with derived public key → passes.
- Tamper with one byte of manifest JSON, verify → fails.
- `canonicalJson` produces identical output for same object regardless of insertion order.
- `hashPayload` produces correct SHA-256 hex.
- `generateSigningKeypair` produces a valid Ed25519 keypair.
- `derivePublicKey` produces the same public key as `generateSigningKeypair`.

**Acceptance criteria:** All signing/verification tests pass. No private key appears in
any log output.

**Rollback:** Remove the two new files and the env.js additions.

---

### Stage 6 — Sync Engine: Outbox, Import, and Checkpoint Logic

**Objective:** Implement the outbox write path, import engine, and checkpoint management.
No CLI commands yet.

**New files:**
- `server/src/sync/outbox.js` — `captureChange(tx, entityType, entity, operation, actor)`,
  `pendingEntries()`, `markPackaged(tx, entryIds, manifestId)`,
  `markSubmitted(tx, manifestId)`, `reconcile(tx, manifestId, result)`.
- `server/src/sync/importEngine.js` — `importFullPackage(packagePath)`,
  `importIncrementalPackage(packagePath)`, `resolveRelationship(entityType, field, productionId, syncRef)`,
  `upsertEntity(tx, entityType, data)`, `applyDeletion(tx, deletion)`.
- `server/src/sync/checkpoint.js` — `getCheckpoint(entityType, direction)`,
  `advanceCheckpoint(tx, entityType, direction, updatedAt, id)`,
  `resetCheckpoint(entityType, direction, toTimestamp)`.
- `server/src/sync/packageAssembler.js` — `assemblePackage(outboxEntries, signingKey)`,
  `exportPackage(manifest, payload, outputPath)`.

**Files to modify:**
- `server/src/platform/vendors/service.js` — add outbox capture calls inside existing
  transactions for create/update/delete operations on `is_local_only = true` vendors.
  Add `VendorLocalOverlay` logic for mirrored vendor suspension.
- `server/src/platform/marketplace/service.js` — add outbox capture for Category
  create/update.
- *(Refinement [M-11]: capture points are required for **every** Category A entity: `Vendor`,
  `MenuItem`, `Category` and `Collection`, including `CollectionItem` changes, which are captured
  as an UPDATE of their Collection. The authoritative list, with the service module that owns each
  write, is §G.9.)*

**Dependencies:** Stages 2–5.

**Security considerations:**
- Import engine validates `sync_source` to prevent import loops.
- All relationship resolution uses stable identifiers (`sync_ref`, `user_ref`,
  `production_id`), never local integer IDs.
- Deferred records are logged in `SyncImportError`, not silently dropped.

**Tests:**
- Create a vendor in a transaction → outbox entry created atomically.
- Roll back vendor creation → outbox entry absent.
- Update a vendor → UPDATE outbox entry with full snapshot.
- Delete a local-only vendor → DELETE outbox entry.
- Attempt to delete a mirrored vendor → rejected at service layer.
- `importEngine` upserts by `production_id` (no duplicates on re-import).
- `importEngine` defers records with missing parent, logs to `SyncImportError`.
- `checkpoint.advanceCheckpoint` uses composite `(updated_at, id)` cursor.
- `packageAssembler` produces a signed package that `verifyManifest` accepts.

**Acceptance criteria:** All outbox and import tests pass. All existing service tests pass.

**Rollback:** Remove new files. Revert service file changes.

---

### Stage C — Unified Operations CLI (CLI-1)

**Objective:** Deliver the approved unified CLI (§G.11). It extends the existing registry and
pipeline; it does not replace them.
- An interactive numbered menu opened by `npm run ops`.
- Direct execution of every command.
- Complete discovery and help.
- Plain-language guidance, safe change workflows and consistent errors.

**Scope, in implementation order:**
1. **Registry metadata.** Extend each `COMMANDS` entry with the G.11.5 fields, including `group`,
   `guidance`, `inputs`, `previewSpec` and `terms`. Write guidance for all 99 existing commands.
2. **Registry coverage.** Register the operational scripts listed in G.11.1 (as `external`
   entries, or moved into the pipeline). Classify developer tooling. Make the npm aliases generated
   from, or checked against, the registry.
3. **Discovery.** `help`, `help --all`, `help <area>`, `help <command>`, `commands list`,
   `commands search` (G.11.4).
4. **Interactive shell.** The header (environment, database identity and status, API and platform
   health, status badge); the 12-area main menu; registry-generated submenus; B / H / Q navigation;
   search (G.11.3).
5. **Guidance and workflows.** The operation card, input prompts with format and example, the
   preview content, truthful result screens, and the error format (G.11.9 – G.11.11). These go
   into the shared `run()` pipeline, so the menu and direct mode behave identically.

**Files to modify:**
- `server/scripts/ops/cli.js`: registry, help and pipeline.
- `server/scripts/ops/index.js`: no-argument entry opens the menu.
- `server/package.json`: aliases (generation or check only).

**New files:** a menu/shell module and a guidance-content module under `server/scripts/ops/`.
Names are set at implementation time. No new backend services.

**Dependencies:**
- **Stage 1**, for the classification shown in the header.
- **D-14**, for the `CONNECTED LOCAL` label. The stage can ship without that label while D-14 is
  open.
- **D-4 and D-10** affect only the `authorizedActors` metadata of sync commands. Those entries are
  added in Stage 7.

**Security considerations:**
- No new authorization path: every command still goes through the services and `authorize()`.
- The menu never bypasses the preview, typed confirmation, operator name, reason, Owner code or
  audit steps.
- Writes still require an interactive terminal.
- Masking and redaction apply to all new output.
- There is no persistent input history.

**Tests:**
- Registry completeness: metadata, area, guidance and inputs for every entry.
- Every npm alias maps to a registry entry, and every operational script is registered or
  classified.
- Each discovery command, including `npm run ops -- help sync:package:transfer` once Stage 7
  registers it.
- Menu navigation: numbers, B, H, Q, invalid input, cancellation before commit reports "Nothing was
  changed".
- A write reached from the menu and the same write run directly produce identical prompts,
  checks and audit records.
- No secret or unmasked personal data appears in any screen (redaction tests).
- Header values come from live checks (`HEALTHY` never shown without a successful check).
- Non-TTY: the menu does not open, and writes are refused.

**Acceptance criteria:**
- All 12 areas are reachable, and every registry command is reachable from the menu and runs
  directly.
- All existing CLI tests pass.
- The behaviour of existing commands is unchanged apart from the added guidance and output format.

**Rollback:** revert the CLI files. There are no schema or data changes.

### Stage 7 — CLI: Sync Commands

**Objective:** Add sync CLI commands to `cli.js` and `index.js`.

*(Cross-reference, 2026-12-14: these commands are registered in the single command registry under
area 3, Synchronization, with the metadata required by §G.11.5. They run through the shared
pipeline in §G.11.6.)*

**New files:**
- `server/src/sync/syncService.js` — orchestrates sync operations, called by CLI commands.

**Files to modify:**
- `server/scripts/ops/cli.js` — add sync command definitions using existing `def()` pattern.
- `server/scripts/ops/index.js` — add `sync: await import('../../src/sync/syncService.js')`
  to the `svc` object.

**New CLI commands:**

| Command | Kind | Environment | Owner TOTP |
|---|---|---|---|
| `sync:status` | READ | Both | No |
| `sync:outbox:list` | READ | Offline | No |
| `sync:package:assemble` | GRANT | Offline | No (sync.package permission) |
| `sync:package:export` | GRANT | Offline | No |
| `sync:package:transfer` | GRANT | Offline | Yes |
| `sync:package:abandon` | GRANT | Offline | Yes |
| `sync:package:confirm` | GRANT | Offline | No |
| `sync:package:resign` | GRANT | Offline | Yes |
| `sync:full:import` | GRANT | Offline | Yes |
| `sync:incremental:import` | GRANT | Offline | Yes |
| `sync:checkpoint:reset` | GRANT | Offline | Yes |
| `sync:package:receive` | GRANT | Production | Yes |
| `sync:package:review` | GRANT | Production | Yes |
| `sync:package:apply` | GRANT | Production | Yes |
| `sync:full:download` | GRANT | Production | Yes |
| `sync:incremental:download` | GRANT | Production | Yes |

Each command calls `assertOfflineOnly()` or `assertProductionOnly()` as appropriate.

*(Refinement [I-8 / D-4 / D-10], 2026-12-14.)*

**Correction to the table.** `authorize()` requires the Owner's code for **every** terminal
`grant` operation (`actors.js:38`). So `sync:package:assemble`, `sync:package:export` and
`sync:package:confirm` cannot be "GRANT without Owner TOTP" at the terminal. Under the existing
model, these three commands **require Owner TOTP at the terminal**. The "No" entries above are
superseded.

Whether Admins may perform these steps without the Owner (through Admin Portal routes) is
decision **D-4**. The two import commands are additionally subject to **D-10**.

**Additional commands from §B.4 / §G:**

| Command | Kind | Environment | Owner TOTP |
|---|---|---|---|
| `sync:outbox:requeue` | GRANT | Offline | Yes |
| `sync:key:generate` | GRANT | Offline | Yes |
| `sync:incoming:preview` | READ | Both | No |
| `sync:conflicts` | READ | Both | No |
| `sync:history` | READ | Both | No |

- `sync:outbox:requeue` returns a `REJECTED` or `FAILED` entry to `PENDING` after operator
  correction.
- `sync:key:generate` is a proposed name; it is subject to D-9.
- `sync:incoming:preview`, `sync:conflicts` and `sync:history` serve the Synchronization submenu
  (§G.11.3). They are read-only, and their names are provisional.

**Dependencies:** Stages 1–6, and Stage C (the unified CLI, so that sync commands are built
directly into the extended registry, the Synchronization submenu of G.11.3, and the guidance of
G.11.9).

**Security considerations:**
- All write commands require interactive terminal (existing `isTTY` check in `run()`).
- All grant-kind commands require Owner TOTP via existing `ownerTerminalActor()`.
- Environment guards prevent cross-environment command execution.

**Tests:**
- `sync:package:assemble` in production → `PRODUCTION_ONLY` error.
- `sync:package:review` in offline → `OFFLINE_ONLY` error.
- `sync:package:transfer` without Owner TOTP → `OWNER_CODE_REQUIRED`.
- `sync:status` shows correct checkpoint timestamps and outbox counts.
- Full sync import end-to-end: download on production, import on offline, checkpoints set.

**Acceptance criteria:** All sync CLI tests pass. All existing CLI tests pass. No sync
command is accessible in the wrong environment.

**Rollback:** Remove sync command definitions from `cli.js`, remove sync service import
from `index.js`, remove `syncService.js`.

---

## F. Final Readiness Decision (revised 2026-12-14)

> **Refinement [Decision register]:** This section replaces the original §F. The original list
> of three decisions and its verdict are retained verbatim in §H.2 for traceability. The register
> separates four categories:
> 1. confirmed decisions (F.1)
> 2. confirmed requirements made explicit during the recovery (F.2)
> 3. decisions requiring owner approval (F.3)
> 4. technical specifications that change no architecture (F.4)
>
> Non-blocking improvements are in F.5.

### F.1 Confirmed decisions (settled; not open)

1. Production is authoritative.
2. Offline operation uses the same IsokoHub application architecture and business logic.
3. Synchronization is controlled, selective and record/event-level, not database replication.
4. Initial full synchronization and incremental synchronization are separate processes.
5. Offline changes remain local until deliberately submitted.
6. Production independently validates every incoming submission.
7. Production-bound submissions are Owner-controlled.
8. Offline Admins retain their existing authorized responsibilities.
9. Orders are read-only mirrors offline (Correction 6).
10. Vendor local operational decisions use local overlays and never overwrite
    Production-authoritative data (Correction 4). The overlay *form* is a dedicated
    `VendorLocalOverlay` table (**D-1, approved 2026-12-14**; specification in §B.2).
11. Authentication credentials and secrets are never synchronized.
12. Existing KeePass/TOTP arrangements are preserved (Correction 12).
13. Ed25519 signs Offline → Production packages. Signatures provide integrity and origin
    authentication, not confidentiality.
14. Private recruitment documents are excluded from ordinary synchronization packages
    (Correction 9).
15. Audit records preserve original actor attribution and environment.
16. Monitoring progresses Observation → Shadow Mode → Review/Calibration → Controlled
    Enforcement. Enforcement never activates automatically.
17. Unsynchronized, unresolved and protected data are never removed by ordinary cleanup.
18. The AuditLog migration strategy is in-transaction trigger disable/re-enable (Correction 2),
    and the idempotency rules are as in Correction 10, with signature verification first.
19. **Unified operations CLI** (approved by the Platform Owner on 2026-12-14). One command system
    with two interfaces: an interactive numbered menu (`npm run ops`) and direct command execution
    for every supported operation. It has one command registry for all existing and future
    operational commands, and the same services, authorization, environment rules and audit as the
    Owner Control Room. The specification is §G.11.

*(The original text referred to "14 previously confirmed decisions" without listing them. This
list replaces that reference.)*

### F.2 Confirmed requirements made explicit in this recovery

These follow from F.1 and are specified as **requirements**, not options:

| ID | Requirement | Specification |
|---|---|---|
| M-4 | Credentials and secrets are never synchronized; `User` field allowlist | §G.2 |
| M-8 | Unsynchronized, unresolved and protected data are preserved | §G.6 |
| M-9 | Production audit keeps the original offline actor, origin environment and `manifest_id`, alongside the Production actor and application identity | §G.7 |
| CLI-1 | Unified interactive and direct-command CLI, with a complete command registry (approved 2026-12-14). Extended the same day with the terminal layout, plain-language operation guidance, safe change workflow and error handling. Scheduled as §E Stage C. | §G.11 |

### F.3 Decisions requiring owner approval

**Status:** D-1 was **APPROVED** by the Platform Owner on 2026-12-14. D-2 was **APPROVED
(Option A)** and **IMPLEMENTED** on 2026-12-14. D-3 to D-14 are **OPEN**
(D-14 was raised by the CLI-1 extension on 2026-12-14):
none of them has been decided in this document. Where an earlier recommendation exists, it is
shown as such.

**D-1 — Vendor overlay form** (Correction 4) — **APPROVED 2026-12-14**
- **Options that were considered:**
  - (a) dedicated `VendorLocalOverlay` table (earlier recommendation)
  - (b) inline overlay columns on `Vendor`
- **Decision:** option (a). Local operational and moderation state for Production-mirrored
  vendors lives in a separate `VendorLocalOverlay` table. No local-only columns are added to
  `Vendor`.
- **Rationale (unchanged):**
  - `Vendor` stays limited to Production-owned data plus the sync identity columns.
  - Production queries (`LIST_SELECT`, `row()` in `vendors/service.js`) are unaffected.
  - Future local fields need no change to `Vendor`.
- **Implications:**
  - The overlay carries moderation state, actor attribution and timestamps; every change is
    audited in the same transaction.
  - The overlay is never synchronized, and sync never overwrites it.
  - It is protected data (§G.6).
  - The specification is in §B.2, with the SQL in §D.
- **Not done by this approval:** no Prisma model or migration has been created. They belong to
  Stage 2.
- **Previously blocked:** Stage 2. It no longer blocks Stage 2; the other Stage 2 decisions still
  do.

**D-2 — Unused credentials in `.env.offline.example`** — **APPROVED (Option A) 2026-12-14 ·
IMPLEMENTED 2026-12-14**
- **Question:** Remove the unused Google, Brevo and ImageKit entries?
- **Blocks:** listed by the original report as a Stage 1 prerequisite. No longer blocks Stage 1.
- **Decision:** Option A, a fully independent offline configuration. Offline mode
  (`ISOKOHUB_ENV=offline`) needs no Brevo, Google or ImageKit credentials and selects local
  providers on purpose:
  - email is captured locally and reported as NOT sent;
  - public images are stored on local disk;
  - Google sign-in is off.
- **Rationale (from the original report, §H.2 Decision 2):** the entries are not needed offline
  and create confusion.
  - Inspection on 2026-12-14 found a stronger reason. When the values were present,
    offline mode **did** use the external services: Brevo for email, ImageKit for images, and
    Google sign-in.
  - Nothing selected local providers explicitly.
- **What was implemented:**
  - `server/.env.offline.example`: the seven external-service lines were removed, and comments
    explain the local providers and the required secrets.
  - New `server/src/config/offlineProviders.js`. Offline, `env.js` removes `BREVO_*`, `GOOGLE_*`
    and `IMAGEKIT_*` from the process environment before any module reads them, and prints a
    warning listing the ignored **names** only.
  - `env.js` forces `brevo.enabled` and `google.enabled` to false and sets `config.providers`.
    Offline startup now itself requires `JWT_SECRET`, `PLATFORM_SECRET_KEY` and
    `PLATFORM_JWT_SECRET` (present, not a template placeholder, at least 32 characters,
    distinct) and refuses `NODE_ENV=production`.
  - `imageKit.js`: offline always stores locally, at the same `/uploads/` path with the same
    caller validation. It never uploads to or deletes from ImageKit. A skipped remote deletion is
    logged as "NOT deleted".
  - `emailService.js`: offline always uses the local console capture. It is labelled
    `offline local capture, NOT sent` and returns `via: "console"`.
  - Delivery wording was corrected where it overstated delivery:
    - the recruitment invitation message (`recruitment/service.js`);
    - the vendor Team invitation toast (`client/src/views/vendor/TeamView.vue`).
  - Private documents were already stored locally in every environment; that is unchanged.
  - Production and online development are unchanged: every gate keys on
    `ISOKOHUB_ENV=offline`, which Production cannot use.
  - Test-only hook: `ISOKOHUB_OFFLINE_ENV_FILE` may point at another file, which must be named
    exactly `.env.offline`.
- **Verification (2026-12-14):**
  - New `server/tests/platform/offline-providers.unit.test.js`: 13 of 13 pass.
  - `npm run test:platform:unit` (now includes it): 87 of 87 pass.
  - `binding.unit.test.js`: 26 of 26 pass.
  - The tests cover:
    - offline startup without Brevo, without Google, without ImageKit, and with none of them;
    - local email capture of codes and notices;
    - local image storage;
    - no network contact, checked by trapping fetch, http, https, net and tls;
    - clear failures for missing, placeholder or short offline secrets;
    - Production enforcement;
    - unchanged online development.
- **Not changed:** the actual `server/.env.offline`, which still contains external-service
  values. They are now ignored and named in a startup warning; removing them is an optional
  owner cleanup.
- **Known limitations (not part of D-2):**
  - In console capture, `?token=` links are redacted unless `PLATFORM_TEST_DATABASE_URL` is set.
    Offline staff-invitation links therefore cannot be followed from the captured email.
    Verification and password-reset codes are shown in full.
  - The temporary-2FA worker records `*_notification_sent_at` for a console capture. This is an
    internal de-duplication marker; the command result reports `notification: "console"`.
  - A full `npm run dev:offline` boot was not run as part of verification, because its
    background workers can write to `isokohub_local`.

**D-3 — Change-tracking scope** (I-12, M-6, §G.4)
- **Questions:**
  - (a) Add `updated_at` and a trigger to `Vendor` and `MenuItem`.
  - (b) For `Category`, `Order` and `Collection`: replace `@updatedAt` with a DB trigger, or add a
    trigger alongside it.
  - (c) Add `updated_at` and a trigger to `Review`, `Promo` and `User` (the authentication table).
  - (d) Parent-touch triggers for `OrderItem` and `ReviewPhoto`.
- **Blocks:** Stage 2.

**D-4 — How Admins exercise sync permissions** (I-8)
- **Context:** Terminal actors carry no Admin permissions (`actors.js:28`).
- **Options:**
  - (a) Sync is Owner-only at the terminal, and the assignable `sync.*` keys are dropped or
    reserved.
  - (b) Add Admin Portal sync routes for `sync.view`, `sync.package` and `sync.import`.
  - (c) Change the terminal actor model to carry an Admin identity. This is a change to the
    existing authorization model.
- **Blocks:** the permission-key definition and Stage 7.

**D-5 — Authenticity of Production → Offline packages and of the result receipt** (M-1)
- **Options:** see §G.10.
- **Blocks:** Stages 5–7 and the first full sync.

**D-6 — Pre-existing data in `isokohub_local` before the initial full sync** (M-5)
- **Options:**
  - (a) Require a backed-up, emptied or reset offline database.
  - (b) Classify existing rows as local-only drafts, keeping their `sync_ref`s, and re-key
    colliding `user_ref`s.
  - (c) Match existing rows to Production by natural keys.
- **Blocks:** Stage 2 backfill semantics and the first full sync.

**D-7 — Offline changes to mirrored records other than the Vendor overlay** (Correction 13)
- **Scope:** customers suspend/reinstate (`User`), reviews hide/restore (`Review`), category
  management, and edits to mirrored `MenuItem` / `Collection` rows.
- **Options:**
  - (a) Extend the overlay principle to these types.
  - (b) Restrict these operations offline to local-only records.
  - (c) Accept them as transient local state that the next sync overwrites.
- **Blocks:** Stage 6 service rules.

**D-8 — Is package encryption mandatory?**
- **Options:**
  - (a) Transport-layer responsibility only (the current text).
  - (b) Mandatory sealing to the recipient's X25519 public key, in both directions.
  - (c) Mandatory only for Production → Offline packages, which carry customer personal data.
- **Blocks:** the Stage 5 package format.

**D-9 — Offline signing-key backup, loss replacement and compromise response** (M-3)
- **Options:** see §G.10.
- **Blocks:** operational readiness and Stage 5.

**D-10 — Who may run `sync:full:import` / `sync:incremental:import`** (I-7)
- **Options:**
  - (a) An Admin holding `sync.import` (§B.5).
  - (b) The Owner only, with TOTP (Correction 11, Stage 7).
- **Interacts with:** D-4.
- **Blocks:** Stage 7.

**D-11 — AuditLog backfill on a database name the migration does not recognise** (I-14)
- **Options:**
  - (a) Keep the heuristic `CASE` with `ELSE 'PRODUCTION'`.
  - (b) The migration aborts unless `current_database()` is on an explicit list of known names.
  - (c) Backfill a visible marker such as `'UNKNOWN'`. This adds a fifth value for historic rows
    only; runtime still refuses `UNKNOWN`.
- **Blocks:** Stage 2.

**D-12 — Production behaviour for an offline DELETE of a `Vendor`** (M-7)
- **Context:** `Vendor` has no soft-delete column.
- **Options:**
  - (a) Add a soft-delete column to `Vendor`.
  - (b) Forbid DELETE for vendors once submitted, and use suspension instead.
  - (c) Map the DELETE to an existing state such as `approval_status` or `suspended_at`.
- **Blocks:** Stage 6.

**D-13 — Optional personal-data fields in mirrored records** (§G.2)
- **Context:** The minimum `User` allowlist is fixed (§G.2). Other fields are optional.
- **Question:** Include or exclude:
  - `User`: `phone`, `address`, `avatar_url`, `suspended_reason`
  - `Order.payment_phone`
- **Blocks:** the Stage 6 extraction projection.

**D-14 — Meaning of the `CONNECTED LOCAL` environment label** (CLI-1 header, §G.11.3; raised
2026-12-14)
- **Context:** The approved header lists `CONNECTED LOCAL` alongside `PRODUCTION`, `OFFLINE`,
  `TESTING` and `DEVELOPMENT`. The classifier (Correction 3) has no such value. §C currently
  classifies the "Connected Local Workspace" as `DEVELOPMENT`, and no code distinguishes it
  (verified 2026-12-14).
- **Options:**
  - (a) `CONNECTED LOCAL` is the display name for the §C Connected Local Workspace, a local process
    on a local non-offline database. `DEVELOPMENT` would then label some other runtime, which needs
    defining.
  - (b) `CONNECTED LOCAL` means a local process connected to a **remote** database, for example a
    developer machine pointed at Neon. This needs a new classification rule and its own safety
    rules.
  - (c) Drop the label and show the classifier value only.
- **Blocks:** the `CONNECTED LOCAL` header label only. Stage C can ship without it.

### F.4 Technical specifications completed in this recovery (no architecture change)

| ID | Subject | Location |
|---|---|---|
| M-2 | Canonical serialization (RFC 8785), payload hashing, signed bytes, manifest fields, verification order | §G.1 |
| — | Identity matrix for all synchronized entities (I-11) | §G.3 |
| M-6 | Per-entity change tracking and cursor overlap (schema scope under D-3) | §G.4 |
| M-7 | Deletion propagation (Vendor semantics under D-12) | §G.5 |
| M-10 | Result receipt, per-entry outcomes and retry classification | §G.8 and §B.4 |
| M-11 | Outbox capture points | §G.9 |
| I-1 – I-15 | Cross-document inconsistencies | Corrected in Parts 1–3 and in this report; listed in §H.1 |

### F.5 Non-blocking improvements
- `SyncImportError` gains `attempt_count` and `kind` (§D).
- Lock wording for the AuditLog migration (Part 1, Correction 2).
- Stage 2 dependency wording (§E).
- The monitoring lifecycle has only a one-paragraph definition. Signals, thresholds and
  calibration criteria belong in a later monitoring document.
- The Task-01 status was reconciled with the verified PostgreSQL isolation evidence
  (`task-01-backend-binding.md`).

### F.6 Verdict

**NOT READY FOR STAGE 1.**

D-1 was approved on 2026-12-14. D-2 was approved (Option A) and implemented on 2026-12-14.
Twelve owner decisions (D-3 to D-14) remain open. Two of them
close architectural gaps, not preferences:
- **D-5:** there is no key for Production → Offline authenticity.
- **D-6:** pre-existing offline data would collide with mirrored identities.

All 13 corrections are preserved with their refinements marked. All five requirements B.1–B.5
remain addressed, with the M-4, M-8 and M-9 requirements now specified. The documents are
internally consistent as of this revision (§H.1).

A documented implementation roadmap (§E) is not authorization to implement it. Stage 1 requires
the owner decisions above and separate explicit written authorization.

---

## G. Technical Specifications and Confirmed Requirements (Stage 0 recovery, 2026-12-14)

### G.1 Canonical serialization, hashing and the signed manifest (M-2)

**Canonical form.** RFC 8785, the JSON Canonicalization Scheme (JCS):
- Object members are sorted by the UTF-16 code units of their keys, recursively.
- There is no insignificant whitespace.
- Numbers use ECMAScript shortest round-trip form.
- Strings use the minimal escaping defined by the RFC.
- Array order is preserved and is significant.
- Output is UTF-8.

**Value rules:**
- Every field defined by a payload schema is always emitted; a missing value is `null`.
- Timestamps are ISO-8601 UTC strings with millisecond precision (`YYYY-MM-DDTHH:mm:ss.sssZ`).
- All amounts and identifiers in scope are 32-bit integers. There are no `Decimal` fields in
  `schema.prisma`, verified 2026-12-14.
- Binary content never appears inside JSON.

**Package layout:**

| File | Content |
|---|---|
| `manifest.json` | Canonical bytes |
| `manifest.sig` | Base64url of the 64-byte Ed25519 signature |
| `payload.json` | Canonical bytes |
| `files/<sha256>` | Raw file bytes, one per `files[]` entry |

**Hashes and signature:**
- `payload_hash` = SHA-256 hex of the exact `payload.json` bytes.
- The signature is pure Ed25519 over the exact `manifest.json` bytes:
  `crypto.sign(null, manifestBytes, privateKey)` and `crypto.verify(null, manifestBytes, publicKey, sig)`.
  The manifest is not pre-hashed.

**Manifest fields:**

| Field | Notes |
|---|---|
| `manifest_id`, `created_at`, `environment_id`, `payload_hash`, `entity_count`, `schema_version` | Original six |
| `package_type` | `SUBMISSION` / `FULL` / `INCREMENTAL` |
| `direction` | |
| `signing_key_fingerprint` | SHA-256 hex of the raw 32-byte public key |
| `submitted_by` | `{actor_role, actor_label}`; submissions only |
| `snapshot_at` | Production → Offline only |
| `files[]` | Each entry: `stored_name`, `original_name`, `mime_type`, `size_bytes`, `sha256`, `entity_ref`, `field` (Correction 9) |

**Verification order on the receiving side.** Any failure stops the import and nothing is
applied:
1. Signature.
2. `signing_key_fingerprint` matches the configured key.
3. `payload_hash`.
4. Every file's `size_bytes` and `sha256`.
5. Path eligibility (Correction 9).
6. `schema_version` supported.
7. `manifest_id` idempotency (Correction 10).
8. Entity validation.
9. Apply.

**Tests:**
- RFC 8785 published test vectors.
- The same object built with different key insertion orders → identical bytes.
- Altering, adding or removing any file → verification fails.

### G.2 User synchronization field allowlist (M-4, confirmed requirement)

**Scope.** Only users with role `CUSTOMER` or `VENDOR` who are referenced by synced records
(Correction 11). `PLATFORM_OWNER`, `PLATFORM_ADMIN` and `CANDIDATE` accounts are never
synchronized, in any direction.

**Allowlist (minimum, fixed):**
- `user_ref`, the stable identity
- `name`
- `role`
- `email`. The `User_email_required_unless_platform_admin` CHECK (migration
  `j_optional_platform_signin_email`) requires it for these roles, so excluding it would need a
  schema change.
- `created_at`
- `suspended_at`, Production's authoritative account status

**Optional fields** (decision D-13): `phone`, `address`, `avatar_url`, `suspended_reason`.

**Never synchronized, regardless of any decision:**

| Kind | Items |
|---|---|
| `User` columns | `password_hash`, `google_id`, `token_version`, `totp_secret_enc`, `totp_enabled_at`, `action_2fa_required`, `email_verified_at`, `pending_email`, `avatar_file_id`, `avatar_storage_provider` |
| Related models | `AuthToken`, `RecoveryCode`, `WebAuthnCredential`, `PlatformAuthState`, `PlatformAdmin`, `PlatformInvitation`, `AdminResponsibility` |
| Environment-level secrets | `PLATFORM_SECRET_KEY`, `PACKAGE_SIGNING_PRIVATE_KEY`, database URLs, API keys |

**Enforcement:**
1. **Extraction on Production.** A positive column projection is used; queries never use
   `SELECT *` or a whole Prisma model.
2. **Import on Offline.** The import engine rejects any package whose `User` objects contain a
   field outside the allowlist, with error `PAYLOAD_FIELD_NOT_ALLOWED`. Nothing is imported.
3. **Nested references.** Other entities reference users by `user_ref` only and never embed user
   objects.

**Consequences:**
- Mirrored users have `password_hash = NULL` and no TOTP, so they cannot sign in offline.
- `user_ref` is protected against UPDATE only (`h_user_reference_numbers`), so the import may
  insert it explicitly.

**Tests:**
- An extraction result contains only allowlisted keys.
- A package containing `password_hash`, `totp_secret_enc` or any denied key → rejected, nothing
  imported.
- A platform-admin user referenced by a record → not exported.

### G.3 Identity matrix (I-11)

| Entity | Class | Inbound match key (Production → Offline) | Outbound key (Offline → Production) | Stable columns |
|---|---|---|---|---|
| `Vendor` | A | `sync_ref` | `sync_ref` | `sync_ref`, `production_id`, `is_local_only` |
| `MenuItem` | A | `sync_ref` | `sync_ref` | `sync_ref`, `production_id`, `is_local_only` |
| `Category` | A | `sync_ref` | `sync_ref` | `sync_ref`, `is_local_only` |
| `Collection` | A | `sync_ref` | `sync_ref` | `sync_ref`, `is_local_only` |
| `CollectionItem` | child | parent `Collection.sync_ref` + `MenuItem.production_id` | parent `sync_ref` + `MenuItem.sync_ref` | none |
| `Order` | B | `production_id` | never submitted | `production_id` |
| `OrderItem` | child | parent `Order.production_id`; `menu_item_id` via `MenuItem.production_id` | — | none |
| `Review` | B | `production_id`; `order_id` via `Order.production_id` | — | `production_id` |
| `ReviewPhoto` | child | parent `Review.production_id` | — | none |
| `Promo` | B | `production_id` | — | `production_id` |
| `Favorite` | B | `(user_ref, vendor sync_ref)` | — | none (composite primary key) |
| `User` | — | `user_ref` | referenced only | `user_ref` |

Category A identity on Production comes from migration `o_sync_foundations`, which backfills
`sync_ref` for Production's existing rows. Offline receives those values through the full sync.
Identity of rows that already exist offline is decision D-6.

### G.4 Change tracking per entity (M-6)

Current state as verified in `schema.prisma` on 2026-12-14. The schema changes listed are
subject to D-3.

| Entity | Current | Required for the cursor | Cursor |
|---|---|---|---|
| `Vendor` | No `updated_at` | Add `updated_at` and trigger | `(updated_at, id)` |
| `MenuItem` | No `updated_at` | Add `updated_at` and trigger | `(updated_at, id)` |
| `Category` | `@updatedAt` | DB trigger (D-3 b) | `(updated_at, id)` |
| `Collection` | `@updatedAt` | DB trigger | `(updated_at, id)` |
| `Order` | `@updatedAt` | DB trigger | `(updated_at, id)` |
| `OrderItem` | None | Exported with its parent; item changes must advance parent `Order.updated_at` | via parent |
| `Review` | None | Add `updated_at` and trigger | `(updated_at, id)` |
| `ReviewPhoto` | None | Exported with its parent; changes advance parent `Review.updated_at` | via parent |
| `Promo` | None | Add `updated_at` and trigger | `(updated_at, id)` |
| `Favorite` | Insert/delete only; composite PK | none | `(created_at, user_id, vendor_id)`; removals via `SyncDeletion.entity_key` |
| `User` | None | Add `updated_at` and trigger | `(updated_at, id)` |

**Cursor rules:**
- Production evaluates `(updated_at, id) > (checkpoint_at, checkpoint_id)` with
  `ORDER BY updated_at, id`, against Production's own database clock.
- Each extraction starts a configurable **overlap window** before the checkpoint. This covers
  transactions that committed after the previous extraction with an earlier `NOW()`.
  Re-delivered rows are upserted idempotently.
- The checkpoint advances only after the entity type's batch is committed offline.

### G.5 Deletion propagation (M-7)

**Production → Offline:**
- Soft deletes are ordinary state changes and travel as updates:
  - `MenuItem.removed_at`
  - `Category.is_active`
  - `Collection.status = ARCHIVED`
  - `Review.hidden_at`
  - `Promo.is_active`
- Hard deletes of mirrored entity types are recorded by `AFTER DELETE FOR EACH ROW` triggers on
  Production. Each trigger writes a `SyncDeletion` row:
  - `entity_type`
  - `production_id`, or `entity_key` for `Favorite`
  - `sync_ref` where the entity has one
- Cascaded child deletes (`OrderItem`, `ReviewPhoto`) are covered by their parent's row.
- The triggers exist in both environments, because migrations are identical. Offline
  `SyncDeletion` rows are never exported.
- Every inbound removal is subject to §G.6.

**Offline → Production** (Correction 7 DELETE entries for local-only entities):

| Entity | Production action |
|---|---|
| `MenuItem` | Set `removed_at` |
| `Category` | Set `is_active = false` |
| `Collection` | Set `status = ARCHIVED` |
| `Vendor` | Decision D-12 |

Production never hard-deletes in response to an offline package.

### G.6 Protected data (M-8, confirmed requirement)

**Protected items.** Ordinary cleanup must never remove:
1. `SyncOutbox` entries in any state other than `ACCEPTED`: `PENDING`, `PACKAGED`, `SUBMITTED`,
   `REJECTED` and `FAILED`. Ordinary cleanup removes no outbox entries at all. Pruning `ACCEPTED`
   entries is a separate, explicit, Owner-verified operation and is not specified here.
2. `SyncImportError` rows with `resolved_at IS NULL`.
3. Local-only entities (`is_local_only = true`) and every `VendorLocalOverlay` row.
4. Files referenced by:
   - any entity
   - any outbox payload not yet `ACCEPTED`
   - any `SyncPackage` not in a terminal state (`ACCEPTED`, `REJECTED`, `ABANDONED`)

   This includes the package files of such packages.
5. All `SyncPackage` rows, which form the package audit trail.
6. Protected backups:
   - the most recent verified backup
   - every safety backup taken before a migration, a full import, a checkpoint reset or a key
     rotation

   Retention beyond these is configuration.
7. `AuditLog`, which is append-only by trigger.

**What counts as ordinary cleanup:** any routine or automatic removal. This includes:
- file cleanup and retention jobs
- inbound deletion sync
- database cascades triggered by sync

**Inbound removal rule.** Before removing a local mirror, the import engine checks for:
- local-only dependants (for example, local-only `MenuItem`s under a mirrored `Vendor`, or
  `CollectionItem`s in a local-only `Collection`)
- an overlay row
- outbox entries not yet `ACCEPTED` for the entity or its dependants
- unresolved import errors

If any exist, the mirror is **not** removed. A `SyncImportError` row of kind `PROTECTED_REMOVAL`
is recorded and shown by `sync:status`. Database `ON DELETE CASCADE` is never relied on to decide
this; the check runs before any delete.

**Explicit removal.** Protected data is removed only by an explicit, Owner-verified, audited
action that names the specific records.

**Tests:**
- Production deletes a mirrored vendor that has a local-only menu item → the vendor is retained,
  `PROTECTED_REMOVAL` is recorded, and the menu item is intact.
- File cleanup with a file referenced by a `PACKAGED` outbox payload → the file is retained.
- Retention job → no `PENDING` or `FAILED` outbox entry is removed.

### G.7 Audit attribution on Production (M-9, confirmed requirement)

For every change Production applies from an offline package, Production writes an `AuditLog`
row.

**Authority:**
- `actor_id`, `actor_label`, `actor_role` are the Production actor. At the terminal this is
  `terminal: <operator>`, with `owner_code_verified` recorded by `auditActor()`.
- `environment = 'PRODUCTION'`, the environment the row is written in.

**`details` (attribution):**

```json
{
  "origin": {
    "environment": "OFFLINE",
    "actor_role": "...",
    "actor_label": "...",
    "captured_at": "...",
    "outbox_entry_id": 0
  },
  "manifest_id": "...",
  "signing_key_fingerprint": "...",
  "sync_ref": "...",
  "operation": "INSERT|UPDATE|DELETE",
  "application": { "instance_id": "<runtime instanceId of the Production process>" }
}
```

**Further rules:**
- Package-level events are audited with `manifest_id`: `sync.package.received`, `validated`,
  `accepted`, `rejected` and `partial`.
- The offline actor's local integer `actor_id` is **not** carried, because it has no meaning in
  Production. Role and label are carried instead.
- The offline `AuditLog` row for the original change remains in the offline database with
  `environment = 'OFFLINE'`. Offline `sync:package:confirm` writes `sync.package.confirmed`.
- The append-only trigger covers `details`, so the attribution is immutable once written.

**Tests:**
- Apply a package → each applied change has one audit row carrying both the Production actor and
  `origin.*`, with `manifest_id`.
- An `UPDATE` of `details` on that row → trigger exception.

### G.8 Result receipt and retry classification (M-10)

**The receipt.** After `sync:package:apply`, Production writes a **result receipt**: a canonical
JSON file (§G.1). The submission payload must therefore include each `outbox_entry_id`.

```json
{
  "manifest_id": "...",
  "payload_hash": "...",
  "package_status": "ACCEPTED|REJECTED|PARTIAL",
  "processed_at": "...",
  "entries": [{
    "outbox_entry_id": 0,
    "sync_ref": "...",
    "operation": "...",
    "outcome": "ACCEPTED|REJECTED_FINAL|RETRYABLE",
    "production_id": null,
    "reason_code": "...",
    "message": "..."
  }]
}
```

**Outcome classes:**

| Outcome | Meaning |
|---|---|
| `RETRYABLE` | A dependency missing on Production (for example, the referenced vendor is not yet accepted), or a transient failure |
| `REJECTED_FINAL` | Failed Production validation, or a stale update superseded by a newer Production version (Correction 7 `entity_updated_at` rule; `reason_code = STALE_UPDATE`) |

**`sync:package:confirm` checks:**
- The receipt's `manifest_id` matches a `TRANSFERRED` package.
- Its `payload_hash` matches that package.
- Every `outbox_entry_id` belongs to that package.

It then applies the §B.4 transitions and stores `result_receipt_hash`.

**Repeat confirmations:**
- Re-confirming the same receipt is a no-op.
- A different receipt for the same `manifest_id` is refused.

**Authenticity** of the receipt depends on decision D-5 and is unspecified until then.

### G.9 Outbox capture points (M-11)

**Write paths found on 2026-12-14.** Stage 6 must re-inventory these before implementing.

| Entity | Modules that write it |
|---|---|
| `Vendor` | `src/platform/vendors/service.js`, `src/routes/vendor.js`, `src/platform/accounts/deleteService.js`, `src/utils/helpers.js` |
| `MenuItem` | `src/platform/marketplace/service.js`, `src/routes/vendor.js` |
| `Category` | `src/platform/marketplace/service.js` |
| `Collection`, `CollectionItem` | `src/platform/marketplace/collections.js` |

**Rules:**
1. Every offline write path for a Category A entity either captures an outbox entry in the
   **same transaction**, or refuses the write. Capture applies to local-only entities.
   Treatment of offline edits to *mirrored* Category A records follows Correction 4 (Vendor) and
   decision D-7 (the others).
2. `CollectionItem` changes are captured as an `UPDATE` of the parent `Collection`, with items
   identified by `MenuItem.sync_ref`.
3. The import engine never writes outbox entries. This is the import-loop guarantee (I-10).
4. A test enumerates the write paths above and fails if one neither captures nor refuses.

### G.10 Key management: problem statement and alternatives (M-1, M-3; no choice made)

**M-1 / D-5 — Production → Offline authenticity**

*Problem.* Correction 1's only private key is offline. Full and incremental downloads, and
Production's result receipt, are described as signed and verified, but no signing key exists for
that direction.

| Alternative | Description | Trade-off |
|---|---|---|
| (a) Second Ed25519 pair | Production holds a signing key (a new Production secret on Render). Offline holds its public key. | Symmetric with Correction 1. Adds one Production secret that must be protected and rotated. |
| (b) No Production signature | Rely on physical custody plus a SHA-256 of the package compared out of band by the Owner. | No new secret. Authenticity depends on the operator; weaker against tampering in transit. |
| (c) Owner-held Production signing key | The key never resides on Render. The Owner signs packages and receipts in a separate step. | Strongest key custody. Adds a manual step to every Production → Offline transfer. |

**M-3 / D-9 — Offline key lifecycle**

*Specified technically, with no architectural choice:*
- Fingerprint = SHA-256 of the raw public key. It is displayed on both sides and compared out of
  band before installation.
- `resign` is limited to `ASSEMBLED` or `EXPORTED` packages.
- Planned rotation follows the corrected order in Part 1.

*Open, with alternatives:*

| Item | Alternatives |
|---|---|
| Private-key backup | (a) KeePass entry alongside the offline TOTP entry. (b) Encrypted offline medium. (c) No backup: treat loss as replacement. |
| Machine-loss replacement | Revoke the old key, generate a new key on the replacement machine, re-provision Production. Packages that were never transferred are lost and are re-assembled from a restored outbox, if available. Depends on the backup choice. |
| Compromise response | (a) Revoke and re-key, then review every package accepted since the last known-good time. (b) As (a), plus temporarily suspend Production intake until the review completes. |
| Key-generation command | A dedicated terminal command, for example `sync:key:generate` (Owner TOTP). The name and the inclusion of the command are subject to D-9. |

---

### G.11 Unified operations CLI (CLI-1, confirmed requirement; approved 2026-12-14)

**Approval.** On 2026-12-14 the Platform Owner approved a unified CLI that offers **both**:
- an interactive numbered-menu terminal experience
- direct command execution for every supported operation

These are **two interfaces to one operational command system**, not separate systems.

This section is the single canonical statement of the requirement. Other documents refer to it
and do not repeat it. Approval of the requirement does not authorize implementation.

**Extended 2026-12-14 (terminal navigation and user guidance, also approved).** The terminal
layout, operation guidance, safe-change workflow and error handling are now part of CLI-1:
G.11.3, G.11.4, G.11.9, G.11.10 and G.11.11.

The visual reference is the Owner-supplied mock-up of the "ISOKOHUB OPERATIONS" screen. Its
navigation structure and readability are reproduced in a **real text terminal**; no graphical
terminal interface is built.

The work is scheduled as roadmap **Stage C** (§E, G.11.8).

#### G.11.1 Current state (verified in the codebase on 2026-12-14)

| Aspect | What exists today | Source |
|---|---|---|
| Entry point | `npm run ops` → `node scripts/ops/index.js`. With no arguments it prints the help text and exits with code 1. | `server/package.json`; `cli.js` `run()` |
| Registry | One in-code registry, `COMMANDS`, populated by 99 `def()` calls | `server/scripts/ops/cli.js` |
| Registry fields | `name`, `area`, `kind` (`read` / `remove` / `grant` / `external`), `summary`, `reason`, `preview`, `needKeys`, `ownerOnly`, `ownerAuthorization`, `oneTimeSecret`, `run`, `show`, `external` | `cli.js` |
| Current areas (9) | Customers; Vendors and businesses; Business staff; Platform administrators; Platform owner; Platform; Recruitment; Support; Moderation and settings | `cli.js` |
| Help | `npm run ops -- help [area]` and `npm run ops:help`. The optional argument is an area-name **substring filter**. | `cli.js` `helpText()` |
| Direct aliases | About 100 `npm run <command>` aliases, each mapped to `scripts/ops/index.js <command>` | `server/package.json` |
| Safety pipeline | Database target printed; preflight (migrations, audit triggers, keys); read commands on a verified read-only connection; writes refused without a TTY, then preview, typed confirmation, operator name, reason, and the Owner's code for `grant`; personal-data masking; secrets always redacted; audited reveal (`--show-private`) | `cli.js` `run()`; `index.js` |
| Services | The CLI calls the same service modules as the Admin Portal API (`svc`: customers, vendors, admins, owner, audit, insights, recruitment, support, marketplace, settings, twoFactor, staff, reports) | `index.js` |

**Not present today:**
- interactive menu
- `help --all`
- `commands list`
- `commands search`
- per-command help
- registry metadata for argument schemas, examples, permission keys, allowed environments, and
  related commands

**Operational scripts outside the registry:**
- database operations: `db`, `db:check`, `db:status`, `db:which`, `db:use:*`, `db:deploy`,
  `db:deploy:production`, `db:deploy:testing`, `db:backup`
- offline operations: `db:offline:check`, `db:offline:status`, `db:offline:deploy`, `dev:offline`
- platform scripts: `owner:bootstrap`, `owner:list`, `admin:add`

`owner:recover` is the only script that is registered, as an `external` entry.

**Related artefact.** `docs/implementation/IsokoHub_Operations_CLI_Classification.xlsx`
(2026-12-09) classifies the registry's commands, with permission scope and authorization gate.
That information is currently held outside the code registry.

#### G.11.2 One command system, two interfaces

- There is exactly one command registry and one execution pipeline: today's `run()`, or its
  successor.
- The interactive menu is a navigator over that registry. Selecting a command invokes the same
  pipeline as direct execution, with the same arguments, checks and output.
- The menu never hides, replaces or re-implements a command. Every command available through direct
  execution is reachable from the menu, and every menu action corresponds to a registry command.
- No operational logic lives in the menu layer.

#### G.11.3 Interactive mode

- **Entry point:** `npm run ops` with no command. The current no-argument behaviour (print help,
  exit 1) is replaced by the menu. It requires an interactive terminal; without one, it prints the
  help text and exits non-zero, as today.
- **Screen layout** (plain text; follows the approved mock-up):

```text
ISOKOHUB OPERATIONS                                            [ ONLINE ]
Environment: PRODUCTION | Database: Neon Production
API: HEALTHY | Database: CONNECTED
------------------------------------------------------------------------
MAIN MENU
  1. Platform Overview
  2. Offline Operations
  ...
 12. System Configuration & Diagnostics
------------------------------------------------------------------------
H. Help   Q. Exit
Select an operation: _
```

- **Header, on every screen:**

| Element | Source | Rule |
|---|---|---|
| Title | — | `ISOKOHUB OPERATIONS` |
| Environment | The same classifier as the API (`classifyDatabaseUrl()`, Correction 3) | `PRODUCTION`, `OFFLINE`, `TESTING`, `DEVELOPMENT`, or `CONNECTED LOCAL`. `CONNECTED LOCAL` has no classification rule yet: open decision **D-14**. Until D-14 is decided, it is not displayed. `UNKNOWN` is never displayed: the CLI refuses to start, as the API does. |
| Database identity | `hostLabel()` and the classifier's `databaseType` / `databaseName` | A readable label such as "Neon Production" or "isokohub_local". Never credentials or a connection string. |
| Database status | A live query on the CLI's own connection | `CONNECTED` / `NOT CONNECTED`. Never assumed. |
| API / platform health | The backend's existing health endpoints (`/api/v1/health`, `/api/v1/health/runtime`), located through the runtime records in `server/.runtime`; plus `assertPreflight()` (migrations, audit triggers) and `assertOwnerReady()` (Owner enrolment) from `provisioning.js` | `HEALTHY` / `DEGRADED` (and why) / `NOT RUNNING` / `UNKNOWN`. A value is shown as `HEALTHY` only after a successful check. |
| Status indicator | The environment and connectivity | A bracketed text badge, such as `[ ONLINE ]` (Production), `[ OFFLINE ]`, `[ TEST ]`, `[ DEV ]`. Colour may emphasise it but is never the only signal. `NO_COLOR` and terminals without colour are respected. |
| Sync summary | Once synchronization exists | Last checkpoint, and outbox counts by state |

- **Main menu, in this order** (labels as approved, using "&"):

| # | Area |
|---|---|
| 1 | Platform Overview |
| 2 | Offline Operations |
| 3 | Synchronization |
| 4 | Marketplace Management |
| 5 | Platform Administration |
| 6 | Support & Recruitment |
| 7 | Monitoring & Investigations |
| 8 | Storage & File Management |
| 9 | Backup & Recovery |
| 10 | Security & Access Control |
| 11 | Audit & Reports |
| 12 | System Configuration & Diagnostics |

- **Navigation (identical on every screen):**
  - Numbered options select a menu entry.
  - **B. Back** returns to the previous menu. It is not shown on the main menu.
  - **H. Help** explains the current menu or operation and lists what is available.
  - **Q. Exit** leaves the CLI. During an operation that has not yet been committed, it asks first,
    then reports "Nothing was changed."
  - Letters are case-insensitive. `/` searches commands, the same as `commands search`.
  - Each submenu is titled `<AREA> MENU` and ends with "All commands in this area".
  - The prompt is `Select an operation:`. An invalid entry re-shows the menu with a one-line
    explanation.
  - *(The approved mock-up shows "1. Back" in the submenu; the approved navigation rule is
    "B. Back", so no number is reused for Back.)*
- **Submenus.** Each area's submenu is generated from the registry. Commands are grouped by a
  `group` field into plain-language entries. Every entry resolves to one or more registry commands.
- **Reference submenu: Synchronization**, from the mock-up. Entries depend on direction:
  "outgoing" and "incoming" are relative to the current environment.

| # | Entry | Offline | Production |
|---|---|---|---|
| 1 | Synchronization status | `sync:status` | `sync:status` |
| 2 | Preview available updates | `sync:incoming:preview` (planned; read-only view of what an incoming package would change) | same |
| 3 | Prepare outgoing package | `sync:package:assemble` → `export` → `transfer` | `sync:full:download`, `sync:incremental:download` |
| 4 | Incoming packages | `sync:full:import`, `sync:incremental:import`, `sync:package:confirm` | `sync:package:receive` → `review` → `apply` |
| 5 | Review conflicts | `sync:conflicts` (planned; `REJECTED` / `FAILED` outbox entries and unresolved `SyncImportError` rows, including `PROTECTED_REMOVAL`), `sync:outbox:requeue` | `sync:conflicts` |
| 6 | Synchronization history | `sync:history` (planned; `SyncPackage` records and results) | same |

  `sync:incoming:preview`, `sync:conflicts` and `sync:history` are read-only commands over tables
  already specified (§D). Their names are provisional and are fixed when Stage 7 registers them.
- **Selection is not confirmation.** A write command reached through the menu still shows its
  preview and requires the typed confirmation, operator name, reason and, where applicable, the
  Owner's code, exactly as in direct mode.
- **Area-specific behaviour.** Commands valid only in other environments (for example
  Production-only sync commands while `OFFLINE`) are listed with their restriction and refused by
  the same environment guard. An area with no commands yet (for example Synchronization before
  Stage 7) shows that state; it does not show placeholder actions.

#### G.11.4 Direct-command mode

- **Every registry command runs directly:** `npm run ops -- <command> [--flags]`.
- **Existing aliases.** The `npm run <command>` aliases remain supported. They must be generated
  from, or checked against, the registry, so that no alias exists without a registry entry and the
  reverse.
- **Intended discovery interface.** *None of these exists yet (G.11.1).*

```powershell
npm run ops -- help                       # overview: areas and how to navigate
npm run ops -- help --all                 # every command, grouped by the 12 areas
npm run ops -- help <area>                # one area (today's behaviour, kept)
npm run ops -- help <command>             # full help for one command (see example below)
npm run ops -- commands list [--area <n|name>]
npm run ops -- commands search <text>     # matches name, description, area and related terms
```

- **Help argument resolution.** `help <words>` resolves in this order:
  1. an exact command name, written either `sync package transfer` or `sync:package:transfer`
  2. an area name or number
  3. otherwise, an error with the closest matches

  This keeps today's `help <area>` working.
- **Per-command help example** (corrected 2026-12-14; the earlier example used the superseded
  name `sync package submit`, see refinement I-6):

```powershell
npm run ops -- help sync:package:transfer
```

- **Same guidance in both modes.** `help <command>` prints the full operation guidance from G.11.9.
  Direct execution of a write command shows the same preview, confirmation steps and result screen
  as the menu (G.11.10), and uses the same error format (G.11.11).
- **Automation boundary.** Writes still require an interactive terminal; unattended automation
  stays read-only (G.11.6).

#### G.11.5 Complete command registry

Every supported operational command, existing or future, is discoverable through the one registry.
This includes:
- all 99 current `def()` commands
- the operational scripts listed in G.11.1 under "outside the registry". Each is registered either
  as an `external` entry (the existing `owner:recover` pattern) or by moving it into the pipeline.
- every Stage 7 synchronization command, in area 3
- every future supported command for offline operations, storage, backup and recovery,
  monitoring, security, audit and diagnostics. Each is registered in its area **before** it
  ships; no operational command exists only as a standalone script.

A command that is documented but not implemented may be listed with status `planned`. It is never
executable. Developer-only tooling (`db:new`, `db:generate`, `db:studio`, `db:seed*`,
`db:baseline`, test scripts) may be registered under area 12, marked as developer tooling. Their
exact classification is settled when the registry is built.

**Required metadata per command:**

| Field | Content |
|---|---|
| `name` and `syntax` | Exact command name and full invocation |
| `area` | Exactly one of the 12 areas (G.11.3) |
| `summary` and `description` | Purpose |
| `arguments` | Required and optional arguments, with types, formats and defaults |
| `examples` | At least one practical example |
| `kind` | `read` / `remove` / `grant` / `external` (existing semantics) |
| `permissions` | Admin Portal permission key(s) enforced by the service. Owner-only flag. |
| `authorizedActors` | Owner, Admin holding the permission, terminal operator. As enforced by `authorize()` (`actors.js`), and subject to the open decisions D-4 and D-10. |
| `environments` | Allowed values among `OFFLINE` / `PRODUCTION` / `DEVELOPMENT` / `TESTING`, enforced by the same guards as the service (for example `assertOfflineOnly()`) |
| `confirmation` | Preview, typed confirmation, operator name, reason requirement |
| `stepUp` | Owner TOTP requirement and any key requirement (`needKeys`) |
| `secrets` | One-time-secret output flag (`oneTimeSecret`) |
| `related` | Related commands and the recommended execution order |
| `status` | `available` or `planned` |
| `group` | Plain-language submenu entry the command belongs to (G.11.3) |
| `guidance` | The operation guidance of G.11.9: what it does, why use it, where it runs, who may run it, what to provide, expected result, risks and restrictions, next steps |
| `inputs` | For each input: plain-language prompt, expected format, example, validation rule, correction message (G.11.9) |
| `previewSpec` | For writes: what the preview must show, namely affected items, current → proposed values, count, reversibility and the reversing command, dependencies (G.11.10) |
| `terms` | Glossary terms used by the command, each with a one-line plain explanation |

**Single source.** Help output, the menu, `commands list` and `commands search`, and the npm
aliases are all generated from this metadata. The classification workbook becomes a derived report,
not a separate source.

**Completeness tests:**
- Every registry entry has complete metadata, including non-empty `guidance` and `inputs`, and a
  valid area.
- Every npm alias routed to the ops CLI matches a registry entry.
- Every operational script in `server/scripts` is either registered or explicitly listed as
  developer tooling.

#### G.11.6 Shared security, services and audit

**Both interfaces use the same:**
- application services (the `svc` modules)
- authorization (`authorize()` in `actors.js`; terminal Owner verification through
  `ownerTerminalActor()`)
- environment restrictions
- validation and error handling
- audit infrastructure (`audit.record()` inside the services)

There are no terminal-specific or menu-specific security rules, and no rules that differ from the
Owner Control Room.

**Safety steps kept unchanged in both modes:**
- read-only connection for read commands
- interactive terminal required for writes
- preview and typed confirmation
- operator name and reason
- the Owner's current code for `grant` and Owner-authorized commands
- personal-data masking, with audited reveal
- permanent redaction of secrets

**Audit.** Security-sensitive executions are audited by the services. Audit records, logs, menu
history and help output never contain passwords, OTPs, recovery codes, tokens, signing keys or
other secrets. Hidden input stays masked (`hidden-input.js`). The interactive mode keeps no
persistent input history.

**Automation boundary.** Direct execution keeps today's rule: write commands need an interactive
terminal. Non-interactive automation is therefore limited to read commands. Changing that would be
a new owner decision and is **not** part of this approval.

**Permissions.** The registry describes the permission model; it does not change it. In particular,
terminal actors carry no Admin permissions (`actors.js:28`). How Admins exercise sync permissions
remains open decision **D-4**.

#### G.11.7 Owner Control Room alignment

**Roles.** The Owner Control Room (`/owner`, `client/src/lib/platformNav.js`) remains the graphical
interface. The CLI remains essential for diagnostics, recovery, automation within the boundary in
G.11.6, and situations where the web interface is unavailable. Neither has backend services or
operational scripts of its own; both call the shared services.

**Terminology.** The same concept carries the same name in both, and the registry holds the shared
names. A divergence verified today: the CLI area "Vendors and businesses" corresponds to the
Control Room section "Businesses & vendors". Any renaming of Control Room sections would be a
change to the web UI and is outside this documentation task.

**Provisional placement.** This table maps today's CLI areas and the Control Room's 13 sections
(verified 2026-12-14) onto the 12 areas. It is **proposed**; the final per-command `area` is set in
the registry during implementation.

| Area | Current CLI areas and scripts | Control Room sections |
|---|---|---|
| 1 Platform Overview | Platform (`platform:overview`) | Overview |
| 2 Offline Operations | `dev:offline`, `db:offline:*` | — (offline only) |
| 3 Synchronization | none yet (Stage 7, §E) | — |
| 4 Marketplace Management | Vendors and businesses; Business staff; category commands | Businesses & vendors; Marketplace; Collections; Website; Orders & payments |
| 5 Platform Administration | Customers; Platform administrators; Platform owner (account management) | People; Customers; Administrators |
| 6 Support & Recruitment | Support; Recruitment | Support & disputes; Recruitment |
| 7 Monitoring & Investigations | `*:audit` investigation commands; future monitoring stages (§C) | Security & audit log (investigation views) |
| 8 Storage & File Management | none yet | — |
| 9 Backup & Recovery | `db:backup`; `owner:recover` | — |
| 10 Security & Access Control | `platform:security-status`; `owner:*` and `admin:*` 2FA, session and permission commands | Security & audit log |
| 11 Audit & Reports | `platform:audit:list`; reports | Analytics & reports; Security & audit log |
| 12 System Configuration & Diagnostics | Moderation and settings (`settings:*`); `db:status`, `db:check`, `db:which` | Platform settings |

#### G.11.8 Roadmap placement

**Scheduled (2026-12-14) as §E Stage C — Unified Operations CLI.**
- **Depends on:** Stage 1, for the fail-safe environment classification the header displays.
- **Runs in parallel with:** Stages 2–6. It needs no schema change.
- **Must be complete before:** Stage 7. Sync commands are then built directly into the extended
  registry and menu.

The earlier "not scheduled" statement is superseded.

**Interim rule.** Any command added before Stage C completes is added to the existing registry,
with as much of the G.11.5 metadata as the registry then supports. Stage C then completes the
metadata. This avoids a second migration later.

#### G.11.9 Operation guidance in plain language

**Purpose.** The CLI guides users who may not know the technical terms. Every operation, in both
modes, can present this **operation card**. It appears in the menu before any input is requested,
and is printed by `help <command>`.

| Card section | Content |
|---|---|
| What this does | One or two plain sentences |
| Why you would use it | The situation it is for |
| Where it runs | Allowed environments. Whether it can run in the **current** environment; if not, why not. |
| Who may run it | The required permission or Owner authority. Whether the Owner's authenticator code will be asked for. |
| What you will need | Each input, with its format and an example |
| What will happen | The expected result |
| Risks and restrictions | Consequences, irreversibility, effects on other users, environment restrictions |
| What to do next | The usual follow-up operation, if any (from `related`) |

**Plain language:**
- Technical terms are avoided, or explained briefly on first use, from the command's `terms`.
  Examples: "outbox: the list of local changes waiting to be sent to Production"; "authenticator
  code: the 6-digit code from the Owner's authenticator app".
- Codes and internal names (for example `REJECTED_FINAL`) are always shown together with a plain
  explanation.

**Input collection:**
- Every prompt states the expected format and an example, for example
  `Vendor ID (a number, e.g. 42):`.
- Input is checked at the prompt. A wrong value gets a message that says what was wrong and how to
  write it correctly, then the prompt repeats.
- **B** cancels the operation and returns to the menu; nothing is changed.
- The service still validates every value. Prompt checks only help the user and never replace
  service validation.
- Hidden prompts (authenticator code, passwords) stay masked (`hidden-input.js`).

#### G.11.10 Safe change workflow and truthful results

**Before any write, a preview** is shown. It is built only from read-only queries; nothing is
changed. Where it applies, the preview shows:
- what will change, in plain words
- the affected records, files or settings, with personal data masked as today
- current value → proposed value
- the number of affected items
- whether the change can be undone, and by which command, or that it **cannot** be undone
- dependencies and restrictions, for example "this vendor has 3 pending outbox entries"
- in `PRODUCTION`, a line stating that live data will change

**Confirmation.** The existing pipeline is kept unchanged for every write:
- typed confirmation word
- operator name
- reason
- the Owner's current authenticator code for `grant` and Owner-authorized commands
- authorization by the service
- the audit record

Destructive and security-sensitive actions keep all of these. The menu never shortens them.

**Truthful progress and results:**
- While work is running, the CLI says what it is doing ("Applying change…").
- It reports success **only after** the service has returned and the change is committed.
- If the outcome cannot be known (for example the connection was lost after the request was
  sent), it says so. It then names the read command or audit query to check, and never reports
  success or failure it has not established.

**Result screen:**
- the outcome
- counts of affected items, where available
- identifiers of changed records
- that an audit record was written
- any remaining steps

For multi-step workflows, the result screen shows "step N of M" and the next step, for example
assemble → export → transfer.

#### G.11.11 Navigation consistency, cancellation and errors

**Labels.** The same labels are used on every screen: numbered options, **B. Back**, **H. Help**,
**Q. Exit**.

**Cancellation:**
- At any prompt before the commit step, **B** (or an empty answer to a confirmation) cancels and
  reports "Nothing was changed."
- **Q** asks first, then exits with the same statement.
- Once the commit step has started, cancellation is no longer offered, and the screen says so.

**Error messages** always state, in plain language:
1. **What failed.**
2. **Why**, when known: the service's message, or a plain explanation of the error code.
3. **Whether anything was changed:** "Nothing was changed", or exactly what was changed, or "It is
   not known whether the change was applied", with how to check.
4. **How to recover or retry safely.**

Today's messages ("… Nothing was changed.") already follow part of this pattern. Stage C extends it
to all errors. The generic "Unexpected error" text must also state the change status truthfully.

**Never shown in output, errors, previews or help:**
- secrets: passwords, OTPs, recovery codes, tokens, signing keys
- connection strings
- stack traces
- unmasked personal data, outside the audited Owner reveal

The existing masking and redaction (`masked()`, `ALWAYS_REDACT`) apply to every new screen.

---

## H. Change Record

### H.1 Refinements applied on 2026-12-14

Pre-refinement copies of all five documents are in
`ISOKOHUB/_backups/stage0-docs-20261214-192729/`.

| Document | Refinements |
|---|---|
| Part 1 | Header note; I-1 (`SyncPackage` placement and schema); I-2 (public-key variable); I-3 (rotation order); I-4 (overlay references); I-9 (`sync_ref` vs `production_id`); I-13 (Prisma default; `config.databaseTarget.environment`); I-14 (backfill comment); I-15 (Prisma defaults; test wording); M-1 note; M-2 note; M-3 / D-9 note; D-8 confidentiality note; non-blocking lock wording; validation report Correction 3 `nodeEnv` note |
| Part 2 | Header note; I-11 (Category A inbound key); relationship mappings from validation report Correction 5; I-5 and M-10 (24-hour reset withdrawn; state table; retry classes; tests); I-6 (command names); I-7 / D-10; D-4; I-10 (`sync_source` attribution only); M-6; M-7 / D-12; validation report Correction 8 (`sync.package` independence) |
| Part 3 | Header note; Correction 9 image condition; M-2 (`files[]` signed); Correction 10 check order; M-4 (credentials requirement); M-5 / D-6; M-1 / D-5; I-11 (upsert keys); Correction 11 resume rule; I-6 / M-10 (command sequence); I-15 (`SyncCheckpoint` model); M-6 / M-7 (cursor, deletions); D-7; M-9; I-4 test; migration plan marked superseded (I-1, I-11, I-12); environment variables (I-2, I-15); authorization list points to §F |
| This report | Header note; Correction 1 item 5 (M-1); Correction 4 overlay sentence; Correction 7 `ABANDONED`; Correction 8 D-4; §B.1 conflict keys; §B.3 D-5, D-6, M-6, M-7, M-8, I-10; §B.4 state table, receipt, abandon limits; §B.5 D-10, D-4 / D-7, M-9; §C (intake commands, canonical JSON, D-8, M-1, permission count, M-4, M-9, monitoring wording, M-8); §D (D-11, I-12, `SyncPackage` / `SyncDeletion` / `SyncImportError` columns, Prisma corrections); §E (Stage 2 dependency, Stage 5 variables, Stage 6 capture points, Stage 7 table); §F rewritten; §G and §H added |
| Task-01 | Status reconciled with the verified PostgreSQL isolation evidence |

### H.2 Original §F text (superseded; retained verbatim except heading levels and the "original" label on its verdict)

#### Outstanding decisions required before Stage 1

**Decision 1 (Correction 4 refinement):**
Inline overlay columns on `Vendor` vs. dedicated `VendorLocalOverlay` table.
Recommendation: dedicated table. This document assumes the dedicated table.
**Requires explicit confirmation.**

**Decision 2 (`.env.offline` credential audit):**
Remove `GOOGLE_CLIENT_ID/SECRET`, `BREVO_API_KEY/SENDER_EMAIL`, `IMAGEKIT_*` from
`.env.offline.example` (they are unused offline and create confusion).
**Requires explicit authorization.**

**Decision 3 (`updated_at` trigger approach for `Vendor`, `MenuItem`, `Category`):**
These models currently have no `updated_at` column (confirmed by reading `schema.prisma`).
The migration must add the column and a DB trigger. Prisma `@updatedAt` is not used because
raw SQL sync imports must also advance `updated_at`.
**Requires explicit confirmation that adding `updated_at` to these three models is authorized.**

#### Remaining gaps (non-blocking, must be addressed in Stage 6)

- `CollectionItem.menu_item_id` relationship mapping in package payloads must use
  `MenuItem.sync_ref`, not local integer ID. Implementation detail for `packageAssembler.js`.
- `OrderItem.menu_item_id` relationship mapping during import must use `MenuItem.production_id`.
  Implementation detail for `importEngine.js`.
- Key rotation operational runbook (assemble/submit pending packages before rotating, or
  use `sync:package:resign`). Documentation task, not a code blocker.

#### Verdict (original — superseded by §F.6)

**NOT READY FOR STAGE 1.**

Three decisions must be confirmed before Stage 1 begins:

1. `VendorLocalOverlay` dedicated table vs. inline columns on `Vendor`.
2. Authorization to remove unused credentials from `.env.offline.example`.
3. Authorization to add `updated_at` column and DB trigger to `Vendor`, `MenuItem`,
   `Category`.

Once these three decisions are confirmed in writing, the architecture is complete,
internally consistent, and technically defensible. Stage 1 may begin immediately after
confirmation.

All 13 corrections are either verified sound or accepted with documented refinements.
All five remaining requirements from Section 3 are resolved. All 14 previously confirmed
decisions are preserved without weakening.

### H.3 Approved decisions recorded on 2026-12-14 (D-1 and the unified CLI)

Pre-change copies of the four affected files are in
`ISOKOHUB/_backups/stage0-docs-20261214-195211-d1-cli/`.

**This report:**
- **Header:** D-1 approved.
- **Correction 4 (§A):** decision recorded.
- **§B.2:** D-1 approval, the three kinds of vendor data, the canonical overlay columns
  (attribution and timestamps), and the audit, no-overwrite and protection rules.
- **§D:** `VendorLocalOverlay` SQL aligned with §B.2.
- **§E Stage 7:** cross-reference to §G.11.
- **§F.1:** item 10 updated; item 19 (unified CLI) added.
- **§F.2:** CLI-1 added.
- **§F.3:** status line added; D-1 marked APPROVED, with its decision, rationale and implications.
- **§F.6:** open-decision count is now twelve; the verdict is unchanged.
- **§G.11:** added; the single canonical CLI specification.

**Other files:**

| File | Change |
|---|---|
| Part 1 | Correction 4, refinement I-4: D-1 status updated; pointer to §B.2 for the approved columns |
| Part 3 | Superseded migration-plan table: "pending D-1" → approved |
| `docs/PLATFORM_SECURITY.md` §12 | One cross-reference paragraph to §G.11. It describes current behaviour only, so the approved, not yet implemented, CLI is referenced and not restated. |

No other owner decision changed status.

### H.4 CLI-1 terminal navigation and user guidance, recorded 2026-12-14

A pre-change copy of this report is in `ISOKOHUB/_backups/stage0-docs-20261214-200550-cli1-ux/`.
Only this report changed. `PLATFORM_SECURITY.md` already points to §G.11, so it needed no change.

| Section | Change |
|---|---|
| Header | Decision range is now D-1 to D-14 |
| §E intro | Stage C noted |
| §E Stage C | **New** stage: Unified Operations CLI. Objective, scope in order, files, dependencies, security, tests, acceptance, rollback. |
| §E Stage 7 | Depends on Stage C; planned read commands `sync:incoming:preview`, `sync:conflicts`, `sync:history` added (names provisional) |
| §F.2 | CLI-1 row records the extension and Stage C |
| §F.3 | Status line; **D-14** added (meaning of `CONNECTED LOCAL`; options only, nothing decided) |
| §F.6 | Open decisions: thirteen (D-2 to D-14); verdict unchanged |
| §G.11 intro | Extension and visual reference recorded; scheduling pointer |
| §G.11.3 | Text screen layout; header table (environment, database identity and status, API and platform health, status badge, all from live checks); 12 area labels in the approved "&" form; **B. Back / H. Help / Q. Exit** navigation (replacing `b` / `h` / `q`); reference Synchronization submenu |
| §G.11.4 | Help example corrected to `npm run ops -- help sync:package:transfer`; the note about the old `submit` example removed; guidance parity in both modes |
| §G.11.5 | Future command families named; metadata fields `group`, `guidance`, `inputs`, `previewSpec`, `terms`; completeness test extended |
| §G.11.7 | Placement-table labels aligned to the "&" names |
| §G.11.8 | Scheduled as Stage C; the "not scheduled" text replaced; interim rule kept |
| §G.11.9 – G.11.11 | **New:** plain-language operation guidance; safe change workflow and truthful results; navigation consistency, cancellation and error format |

No code, schema, migration, configuration, environment file or database changed. D-1 stays
approved; D-2 to D-13 are unchanged.

### H.5 D-2 implementation (Option A), recorded 2026-12-14

A pre-change copy of this report, `stage0-final-corrections-part3.md` and
`docs/architecture/infrastructure.md` is in
`ISOKOHUB/_backups/stage0-docs-20261214-202143-d2-impl/`.

| Section | Change |
|---|---|
| Header | D-2 recorded as approved and implemented; D-3 to D-14 open; §H.5 listed |
| §F.3 | Status line; D-2 entry: decision, rationale (original wording kept), implementation, verification, limitations |
| §F.6 | Open decisions: twelve (D-3 to D-14); verdict unchanged (NOT READY) |
| §H.2 | Unchanged (historical); Decision 2 is resolved by §F.3 D-2 |

Code and configuration changed under the D-2 authorization:
- `server/.env.offline.example`
- `server/src/config/offlineProviders.js` (new)
- `server/src/config/env.js`
- `server/src/services/imageKit.js`
- `server/src/services/email/emailService.js`
- `server/src/index.js` (startup log lines only)
- `server/src/platform/recruitment/service.js`
- `client/src/views/vendor/TeamView.vue`
- `server/package.json` (unit-test list)
- `server/tests/platform/offline-providers.unit.test.js` (new)

No Prisma schema, migration, database record, Production configuration or actual `.env` file
changed. D-1 stays approved; D-3 to D-14 are unchanged.
