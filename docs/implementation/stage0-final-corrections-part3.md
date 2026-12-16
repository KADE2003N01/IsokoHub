# Stage 0 — Final Technical Correction Report (Part 3 of 3)

> **Stage 0 recovery refinements (2026-12-14).** Passages marked **Refinement [ID]** were
> corrected during the Stage 0 documentation recovery. IDs refer to the validation report,
> §F (decision register) and §G (technical specifications). The original intent of
> Corrections 9–13 is unchanged.
>
> The migration plan and environment-variable table in this part are superseded by validation
> report §D wherever they differ. The original text is retained below for traceability.
>
> A pre-refinement copy is kept in `ISOKOHUB/_backups/stage0-docs-20261214-192729/`.

---

## Correction 9 — Files Eligible for Production-Bound Packages

### Problem with the previous design
The previous blueprint did not define which files may accompany records in a Production-bound
package. Without this definition, there is a risk that recruitment documents (CVs,
ApplicationDocuments stored in `server/storage/private/`) could be inadvertently included in
a package destined for Production.

### File eligibility rules

**Files that MAY accompany Production-bound packages:**

| File type | Source | Condition |
|---|---|---|
| Vendor logo image | `server/uploads/` | Vendor is `is_local_only = true` and `approval_status = APPROVED` locally |
| Vendor cover image | `server/uploads/` | Same as above |
| MenuItem image | `server/uploads/` | MenuItem is `is_local_only = true` |
| Category image | `server/uploads/` | Category is `is_local_only = true` |
| Collection cover image | `server/uploads/` | Collection is `is_local_only = true` |

> **Refinement [Validation report Correction 9]:** The vendor-image condition reads: "Vendor is
> `is_local_only = true` **and is included in this submission package**".
>
> The local approval status decides whether the vendor is *eligible for submission*, not which
> files accompany an eligible vendor.

**Files that MUST NOT accompany Production-bound packages:**

| File type | Reason |
|---|---|
| `ApplicationDocument` files | Recruitment documents are private, candidate-owned, and have no Production workflow defined. Including them requires an explicitly authorized recruitment sync workflow (not yet designed). |
| `VacancyAttachment` files | Vacancy attachments are local administrative documents. Vacancies are not submitted to Production. |
| `server/storage/private/*` (all) | The entire private storage directory is off-limits for packages. |
| Any file not directly associated with a submitted entity | No implicit inclusion. |

**Explicit authorization requirement for recruitment documents:**

If a future requirement arises to submit recruitment outcomes (e.g. an appointed admin's
record) to Production, that workflow must be designed and authorized separately. It must
include: candidate consent, data minimization (only the appointment decision, not the CV),
and a dedicated permission key (`recruitment.sync` or similar). This is not part of the
current sync design.

**Package file manifest:**

Each file included in a package is listed in the manifest with:
- `stored_name`: the random hex filename in `server/uploads/`.
- `original_name`: the original upload name (for Production to store).
- `mime_type`: validated against the allowed list.
- `size_bytes`: for integrity checking.
- `sha256`: hash of the file content, verified by Production before import.
- `entity_ref`: the `sync_ref` of the entity this file belongs to.
- `field`: which field this file populates (e.g. `image_url`, `cover_url`).

> **Refinement [M-2]:** The original manifest schema (Correction 1) had no file list, so these
> per-file hashes were not covered by the signature. The list is now the `files[]` field **of the
> signed manifest** (validation report §G.1). Removing, adding or replacing a file therefore
> invalidates the signature.

**Production-side file handling:**

Production receives files in the package, verifies each file's SHA-256 against the manifest,
stores them using its configured storage provider (ImageKit or local disk), and updates the
entity record with the new URL. The offline-environment URL is never used in Production.

**Tests required:**
- Assemble a package for a locally-created vendor with an image → image included in manifest.
- Assemble a package that references an ApplicationDocument → error: file not eligible.
- Production receives a package with a file whose SHA-256 does not match → file rejected,
  package import fails with clear error.
- Production receives a package with a file from `storage/private/` → rejected at path check.

---

## Correction 10 — Safe Idempotency for Conflicting Manifest Resubmission

### Problem with the previous design
The previous blueprint defined idempotency as: same `manifest_id` → reject as duplicate.
This is correct for exact retries but does not define what happens when the same `manifest_id`
is submitted with a different payload (e.g. the package was modified after assembly but the
manifest ID was not regenerated).

### Design

**Idempotency key:** `manifest_id` (UUID v4, generated at package assembly time).

**Case 1 — Exact retry (same manifest_id, same payload_hash):**
Production returns the original acceptance/rejection result. No re-processing. This is the
normal retry path after a network interruption or operator error.

**Case 2 — Same manifest_id, different payload_hash:**
This indicates the package was tampered with or incorrectly reassembled. Production rejects
it with a specific error: `MANIFEST_PAYLOAD_MISMATCH`. The error response includes the
original `payload_hash` that was accepted/rejected, so the operator can diagnose the
discrepancy.

**Case 3 — New package with new manifest_id:**
If the operator needs to resubmit with a different payload (e.g. correcting an error in the
original submission), they must assemble a new package. The CLI command `sync:package:assemble`
always generates a new UUID v4 `manifest_id`. There is no command to reuse an existing
`manifest_id` with new content.

**Implementation:**

In the `SyncPackage` table (introduced in Correction 1):
```sql
UNIQUE (manifest_id)
```

On Production's import endpoint:

> **Refinement [Validation report Correction 10 / I-15]:**
> - "Import endpoint" means the Production intake command `sync:package:receive`. It is not an
>   HTTP route.
> - The idempotency lookup below runs **after** the checks below; a failure at either check stops
>   the import before the lookup:
>   1. Ed25519 signature verification. Failure: `INVALID_SIGNATURE`.
>   2. `payload_hash` verification. Failure: `PAYLOAD_HASH_MISMATCH`.
> - Running the checks in this order means a known `manifest_id` cannot be used to probe the
>   lookup without a valid signature.

```js
const existing = await prisma.syncPackage.findUnique({ where: { manifest_id } });
if (existing) {
  if (existing.payload_hash === incomingPayloadHash) {
    // Exact retry: return original result.
    return { status: existing.status, accepted_at: existing.accepted_at };
  } else {
    // Tampered package: reject.
    throw new AppError(
      'This manifest ID was already submitted with a different payload. ' +
      'Assemble a new package with a new manifest ID.',
      409,
      'MANIFEST_PAYLOAD_MISMATCH'
    );
  }
}
```

**Tests required:**
- Submit a package, receive acceptance, submit the same package again → returns original result.
- Submit a package, modify one byte of the payload, resubmit with same manifest_id →
  `MANIFEST_PAYLOAD_MISMATCH` error.
- Assemble a new package after a rejection → new manifest_id generated, accepted independently.

---

## Correction 11 — Initial Full Sync vs. Incremental Sync

### Problem with the previous design
The previous blueprint described synchronization without distinguishing the initial full sync
(first-time setup of the offline environment) from subsequent incremental syncs (ongoing
updates). These have different scope, performance characteristics, and safety requirements.

### Initial full synchronization

**Trigger:** Performed once, when the offline environment is first set up, or after a full
database reset.

**Direction:** Production → Offline only. No data flows from Offline to Production during
initial sync (the offline environment has no local-only data yet).

**Scope:** All entities in the sync matrix, within configured limits:
- All Categories (no limit).
- All active Vendors (approval_status = APPROVED, suspended_at IS NULL).
- All MenuItems for synced Vendors.
- All Collections (status = PUBLISHED).
- All CollectionItems for synced Collections.
- Users: only those referenced by synced Vendors (vendor owners) and by Orders in the
  lookback window. Not all users.
- Orders: within the lookback window (default: last 90 days).
- Reviews: for synced Vendors, within the lookback window.
- Promos: for synced Vendors, active only.
- Favorites: for synced Vendors, within the lookback window.

> **Refinement [M-4] — confirmed requirement.** Authentication credentials and secrets are
> **never** synchronized, in either direction or in any package type.
>
> - Mirrored `User` rows are limited to the field allowlist in validation report §G.2.
> - Only `CUSTOMER` and `VENDOR` users are in scope. `PLATFORM_OWNER`, `PLATFORM_ADMIN` and
>   `CANDIDATE` accounts are never synchronized.
> - Mirrored users therefore cannot sign in offline.
>
> **Refinement [M-5 / D-6] — precondition, not yet decided.** The statement "the offline
> environment has no local-only data yet" is an assumption. The current `isokohub_local`
> database already contains rows.
>
> **Why this matters.** Migration `o_sync_foundations` backfills `sync_ref` independently on
> each database and defaults `is_local_only` to `false`. Existing offline rows would be:
> - classified as mirrors
> - given UUIDs that do not match Production's
> - possibly holding `user_ref` values that collide with unrelated Production users
>
> Whether the initial full sync requires an empty or reset offline database, or how existing
> rows are classified, is open owner decision **D-6**.

**Process:**
1. Owner runs `sync:full:download` on Production. Production assembles a full-sync package
   (signed, with manifest).
2. Package is physically transferred to the offline machine.
3. Owner runs `sync:full:import` on the offline machine. The sync engine:
   a. Verifies the package signature.
   b. Verifies all file SHA-256 hashes.
   c. Imports all entities in dependency order (Users → Vendors → MenuItems → etc.).
   d. Sets `SyncCheckpoint` for each entity type to the timestamp of the newest record
      imported.
   e. Writes an audit entry: `sync.full_import.completed` with entity counts.
4. If any entity fails to import (e.g. a missing dependency), it is logged and the import
   continues. Failed entities are listed in the import report.

> **Refinement [M-1 / D-5]:** Steps 1 and 3a require a **Production** signature, verified
> **offline**. Correction 1 defines only an offline signing key, and Production "can verify but
> never sign" with it. No key exists for this direction yet.
>
> This is open owner decision **D-5**; alternatives are in validation report §G.10. Until it is
> decided, the authenticity of Production → Offline packages is **unspecified**.

**Safety:** The full sync import is idempotent. Running it twice imports the same data
without creating duplicates (uses `production_id` for upsert on all mirrored entities).

> **Refinement [I-11]:** Upsert keys by entity group:
>
> | Entities | Upsert key |
> |---|---|
> | Category B mirrors (`Order`, `Review`, `Promo`) | `production_id` |
> | Category A entities (`Vendor`, `MenuItem`, `Category`, `Collection`) | `sync_ref` |
> | `User` | `user_ref` |
> | `Favorite` | `(user_ref, vendor sync_ref)` |
>
> See validation report §G.3.
>
> **Refinement [Validation report Correction 11]:** An interrupted full import is resumed by
> re-running the full import from the beginning. Idempotency makes this safe, so no partial-resume
> mechanism is needed.

### Incremental synchronization

**Trigger:** Performed regularly (e.g. weekly, or before assembling a submission package).

**Direction:** Bidirectional, but in two separate steps:
1. Production → Offline: download changes since `last_sync_checkpoint`.
2. Offline → Production: submit the outbox package (if any pending entries).

**Scope:** Only records where `updated_at > last_sync_checkpoint` for each entity type.
Deletions are captured via a `SyncDeletion` log on Production (a table that records
`entity_type`, `production_id`, `deleted_at` for soft-deleted records).

> **Refinement [Validation report Correction 11 / M-6 / M-7]:**
> - **Cursor.** The cursor is the composite `(updated_at, id)` (validation report §B.3). The
>   change-tracking source for each entity is in §G.4.
> - **Soft deletes.** A soft delete is an ordinary state change (`removed_at`, `is_active`,
>   `status`). It reaches Offline through the update cursor.
> - **Hard deletes.** `SyncDeletion` records **hard** deletes only. They are captured by
>   `AFTER DELETE` triggers on Production (§G.5).
> - **Composite keys.** `Favorite` is identified by an `entity_key` instead of `production_id`.
> - **Protected data.** Inbound removal obeys the protected-data rule (§G.6).

**Process (Production → Offline):**
1. Owner runs `sync:incremental:download` on Production, passing the checkpoint timestamps.
2. Production assembles an incremental package containing only changed records.
3. Package is physically transferred to the offline machine.
4. Owner runs `sync:incremental:import` on the offline machine.
5. Sync engine applies changes: upsert by `production_id`, resolve relationships by
   `user_ref`/`sync_ref`, apply deletions from `SyncDeletion` log.
6. Updates `SyncCheckpoint` to the newest `updated_at` in the imported batch.

**Process (Offline → Production):**
1. Owner runs `sync:package:assemble` to build a submission package from `PENDING` outbox entries.
2. Package is physically transferred to Production.
3. Owner runs `sync:package:import` on Production (requires Owner TOTP).
4. Production validates, applies, and records the result.
5. Owner runs `sync:package:confirm` on the offline machine to mark outbox entries as ACCEPTED.

> **Refinement [I-6 / M-10]:** The canonical command sequence is set out in validation report
> §B.4 and §E (Stage 7):
>
> | Environment | Commands, in order |
> |---|---|
> | Offline | `assemble` → `export` → `transfer` |
> | Production | `receive` → `review` → `apply` |
> | Offline | `confirm` |
>
> - Step 3's `sync:package:import` corresponds to Production's `receive` / `review` / `apply`.
> - In step 5, `confirm` consumes Production's **result receipt** (§G.8) and sets each entry to
>   `ACCEPTED`, `REJECTED` or `PENDING` (retryable). It does not mark everything `ACCEPTED`.

**Checkpoint storage:**

```prisma
model SyncCheckpoint {
  entity_type    String   @id  // 'Vendor' | 'MenuItem' | etc.
  direction      String        // 'INBOUND' | 'OUTBOUND'
  last_synced_at DateTime
  updated_at     DateTime @updatedAt

  @@id([entity_type, direction])
}
```

> **Refinement [I-15 / Validation report Correction 11]:** The model above is invalid Prisma: it
> declares both a field-level `@id` and a composite `@@id`.
>
> Corrected model:
> - The composite `@@id([entity_type, direction])` alone.
> - Add `last_synced_id Int @default(0)` for the `(updated_at, id)` cursor.
>
> The authoritative definition is validation report §D (`p_sync_engine`).

**Tests required:**
- Full sync import on empty DB → all entities imported, checkpoints set.
- Full sync import on DB with existing data → upsert, no duplicates.
- Incremental sync with no changes since checkpoint → empty package, no errors.
- Incremental sync with one updated vendor → only that vendor in the package.
- Incremental sync applies a deletion → local mirror removed.

---

## Correction 12 — KeePass/TOTP Workflow Preservation

### How TOTP currently works (from reading the code)

**`totp.js`:** RFC 6238, HMAC-SHA1, 6 digits, 30-second steps. Secrets stored as
`"v1.<iv>.<tag>.<ciphertext>"` (AES-256-GCM), encrypted with a key derived from
`PLATFORM_SECRET_KEY` via `SHA-256("isokohub:totp:<PLATFORM_SECRET_KEY>")`.

**`authService.js`:** `startSetup()` generates a new secret, stores it encrypted, returns
an `otpauth://` URI and QR code. `confirmSetup()` verifies the first code and enables 2FA.
`checkTotp()` is used for sign-in, step-up, terminal owner approval, and password reset.

**`provisioning.js`:** `ownerTerminalActor()` calls `checkTotp()` with the owner's loaded
user row. The owner's TOTP secret is decrypted using the local `PLATFORM_SECRET_KEY`.

**Current KeePass arrangement (confirmed in previous sessions):**
- The Owner has two KeePass TOTP entries: one for the offline environment, one for Production.
- Each entry uses the TOTP secret enrolled in that environment.
- Each environment has its own `PLATFORM_SECRET_KEY`, so the encrypted secrets are
  environment-specific and cannot be decrypted by the other environment.
- The Owner opens the correct KeePass entry depending on which environment they are operating.

### What the sync design requires from TOTP

The sync design requires Owner TOTP for:
- `sync:package:submit` (offline terminal) — uses the offline `PLATFORM_SECRET_KEY`.
  *(Refinement [I-6]: canonical name `sync:package:transfer`.)*
- `sync:package:review` and `sync:package:apply` (Production terminal) — uses the Production
  `PLATFORM_SECRET_KEY`.

Both of these already work with the existing `ownerTerminalActor()` pattern. The Owner
provides the code from the correct KeePass entry for the environment they are operating in.

### No second enrollment required

The existing enrollment workflow is:
1. Owner signs in at `/admin/login`.
2. On first sign-in, `startSetup()` generates a secret and returns a QR code.
3. Owner scans the QR code with their authenticator app (or enters the manual key into KeePass).
4. Owner confirms with the first code.

This workflow runs independently in each environment. The offline environment has its own
enrollment; Production has its own enrollment. They are already separate. No change is needed.

**The only new requirement:** The Owner must complete enrollment in the offline environment
before any sync operations that require Owner TOTP can be performed. This is already enforced
by `assertOwnerReady()` in `provisioning.js`, which checks `totp_enabled_at` and the
existence of unused recovery codes before allowing any terminal grant operation.

**No new authenticator app, no new KeePass entry format, no new enrollment workflow.**
The Owner adds a new KeePass TOTP entry for the offline environment during the offline
environment setup, exactly as they did for Production. The entry label should be
`"IsokoHub: Platform Owner (Offline)"` to distinguish it from the Production entry
`"IsokoHub: Platform Owner"`. The `otpauthUrl()` function in `totp.js` uses `accountLabel`
as the account part of the URI; the offline setup script should pass `"Platform Owner (Offline)"`
as the label so the KeePass entry is clearly identified.

**Tests required:**
- Offline enrollment: `startSetup()` returns `otpauth://` URI with label containing "Offline".
- `ownerTerminalActor()` in offline environment uses offline `PLATFORM_SECRET_KEY` to decrypt.
- `ownerTerminalActor()` in Production uses Production `PLATFORM_SECRET_KEY` to decrypt.
- Providing the Production TOTP code in the offline environment → fails (different secret).
- Providing the offline TOTP code in Production → fails (different secret).

---

## Correction 13 — Local Admin Operations Remain Usable Offline

### Problem with the previous design
The previous blueprint did not explicitly confirm that all existing local Admin operations
(customer management, vendor management, support, recruitment, etc.) remain fully usable in
the offline environment within the Admin's assigned permissions, without requiring Production
connectivity.

### Confirmed design

**All existing Admin Portal operations work offline without modification**, subject to the
following conditions:

1. The operation acts on data that exists in the local database (mirrored or locally created).
2. The Admin holds the required permission (same permission model as Production).
3. The operation does not require live external services (email via Brevo, ImageKit, Google).

**Operations that work offline without change:**

| Domain | Operations |
|---|---|
| Customers | view, suspend, reinstate, end sessions |
| Vendors | view, local-suspend (overlay), end sessions |
| Orders | view (mirrored data) |
| Reviews | view, hide, restore |
| Support | view, reply, assign, escalate, resolve |
| Recruitment | view applications, shortlist, add notes, schedule interviews |
| Marketplace | view categories, manage categories |
| Audit | view (within permission scope) |
| Settings | view, change (local settings only) |
| Analytics | view (from local data) |

> **Refinement [D-7] — open owner decision.** Three rows in the table above act on
> **Production-authoritative mirrored** records, not on local-only data:
>
> | Operation | Field it changes on the mirror |
> |---|---|
> | Customers: suspend, reinstate | `User.suspended_at` |
> | Reviews: hide, restore | `Review.hidden_at` |
> | Marketplace: manage categories | mirrored `Category` rows |
>
> Under Corrections 4 and 5:
> - The next incremental sync would overwrite these local changes.
> - The changes conflict with the agreed rule that local operational decisions must not
>   overwrite Production-authoritative data.
>
> **Options:**
> - Extend the overlay principle (Correction 4) to these record types.
> - Restrict these operations offline to local-only records.
> - Accept them as transient local state.
>
> This is open owner decision **D-7**. The table is retained as originally written until it is
> decided.
>
> **Note on support.** Support cases are not part of the sync scope and are local records, so
> they are unaffected.

**Operations that are restricted offline:**

| Operation | Restriction | Reason |
|---|---|---|
| Vendor approval (approve/reject) | Only for `is_local_only = true` vendors | Mirrored vendor approval belongs to Production |
| Password reset email | Disabled (Brevo not configured offline) | No email service |
| Google sign-in | Disabled | No Google credentials offline |
| ImageKit uploads | Falls back to local disk | Already handled by `imageKit.js` |
| Order placement | Blocked | See Correction 6 |
| Sync operations | Permission-gated | See Correction 8 |

**Production revalidation for Production-bound operations:**

When an offline Admin action results in a submission to Production (e.g. a locally-created
vendor being submitted for Production approval), Production independently revalidates:
- The package signature (Correction 1).
- The submitting environment's identity.
- The entity data against Production's own validation rules.
- That the submitting actor had the required offline permission (recorded in the outbox entry's
  `actor_role` and `actor_label`).

Production does not trust the offline permission assignment. It applies its own permission
check for the import operation (`sync.review`, `sync.apply`) independently.

> **Refinement [M-9] — confirmed requirement.** The fourth bullet above is clarified.
>
> - **Attribution, not authorization.** The offline actor recorded in the outbox entry is carried
>   into Production **for attribution**. Production does **not** use it to authorize anything.
>   Authorization rests solely on Production's own check of its own operator.
> - **What Production's audit record keeps.** Every change Production applies from a package is
>   audited with **both**:
>   - the Production-side actor and application identity
>   - the original offline actor (`actor_role`, `actor_label`), origin environment `OFFLINE` and
>     the `manifest_id`
> - **Offline attribution is never discarded.** See validation report §G.7.

**No permission key changes for existing operations:**

The 21 existing assignable permissions and 5 owner-only powers in `permissions.js` are
unchanged. The new sync-specific permission keys (Correction 8) are additive. Existing
offline Admins retain all their currently assigned permissions without any re-assignment.

**Tests required:**
- Offline Admin with `businesses.view` can list vendors (mirrored and local-only).
- Offline Admin with `businesses.suspend` can set `VendorLocalOverlay.suspended_at` on a mirrored
  vendor. *(Refinement [I-4]: originally `local_suspended_at`.)*
- Offline Admin with `businesses.review` can approve a `is_local_only = true` vendor.
- Offline Admin with `businesses.review` cannot approve a mirrored vendor.
- Offline Admin with `support.manage` can reply to a support case.
- All existing CLI commands that do not touch sync continue to work in offline mode.

---

## Migration Plan Summary

> **Refinement [I-1 / I-11 / I-12] — this section is superseded by validation report §D.**
>
> The original text below is retained for traceability. Where it differs from §D, §D governs.
>
> **Known differences:**
>
> | Topic | This section (original) | §D (governs) |
> |---|---|---|
> | Vendor overlay | Inline columns `local_suspended_at`, `local_suspended_reason`, `local_note` | `VendorLocalOverlay` table (D-1 approved 2026-12-14) |
> | `production_id` on Vendor and MenuItem | Omitted | Present |
> | `sync_source` placement | `q_offline_operations` | `o_sync_foundations` |
> | `q_offline_operations` contents | `OfflineSession` and `sync_source` | `OfflineSession` only |
> | `SyncImportError` table | Omitted | Present, in `p_sync_engine` |
>
> **Correction to the `updated_at` line.** It says Vendor, MenuItem and Category need triggers
> and that Collection "already has `@updatedAt`". `Category`, `Order` and `Collection` **all**
> already have `updated_at @updatedAt`; `Vendor` and `MenuItem` have none (verified in
> `schema.prisma`). The corrected scope is decision **D-3** and validation report §G.4.
>
> **Execution order.** The three migrations apply in lexical order after
> `n_recruitment_candidate_suspension`: `o_` → `p_` → `q_`. Each depends on the one before.

Three migrations are required. No existing migration is modified.

### Migration `o_sync_foundations`

Adds the stable identity and overlay columns needed before any sync logic runs.

**Changes:**
- `Vendor`: add `sync_ref UUID UNIQUE`, `is_local_only BOOLEAN DEFAULT false`,
  `local_suspended_at TIMESTAMPTZ`, `local_suspended_reason TEXT`, `local_note TEXT`.
  Backfill `sync_ref` for existing rows using `gen_random_uuid()`.
  Add immutability trigger on `sync_ref` (pattern from `h_user_reference_numbers`).
- `MenuItem`: add `sync_ref UUID UNIQUE`, `is_local_only BOOLEAN DEFAULT false`.
  Backfill and immutability trigger.
- `Category`: add `sync_ref UUID UNIQUE`, `is_local_only BOOLEAN DEFAULT false`.
  Backfill and immutability trigger.
- `Collection`: add `sync_ref UUID UNIQUE`, `is_local_only BOOLEAN DEFAULT false`.
  Backfill and immutability trigger.
- `Promo`: add `production_id INT UNIQUE` (nullable).
- `Order`: add `production_id INT UNIQUE` (nullable).
- `Review`: add `production_id INT UNIQUE` (nullable).
- `AuditLog`: add `environment TEXT NOT NULL` with safe backfill strategy (Correction 2).
  Update append-only trigger to include `environment`.
- `updated_at` trigger-maintenance: add DB triggers for `Vendor`, `MenuItem`, `Category`
  (Collection already has `@updatedAt` which Prisma manages; replace with trigger for
  consistency with raw SQL updates).

### Migration `p_sync_engine`

Adds the sync infrastructure tables.

**Changes:**
- Create `SyncOutbox` table (full schema in Correction 7).
- Create `SyncCheckpoint` table (full schema in Correction 11).
- Create `SyncPackage` table (full schema in Correction 1).
- Create `SyncDeletion` table: `id`, `entity_type`, `production_id`, `sync_ref`, `deleted_at`.

### Migration `q_offline_operations`

Adds offline-specific operational tables.

**Changes:**
- Create `OfflineSession` table: records each offline working session (start, end, operator,
  sync state at start/end). Used for audit and for the `sync:status` command.
- Add `sync_source TEXT` column to `Vendor`, `MenuItem`, `Category`, `Collection`, `Order`,
  `Review`, `Promo` (nullable; set to `'OFFLINE_IMPORT'` on Production when importing from
  offline package — import-loop prevention, Correction 7).

---

## New Environment Variables Required

| Variable | Environment | Purpose |
|---|---|---|
| `PACKAGE_SIGNING_PRIVATE_KEY` | Offline only | Ed25519 private key for package signing |
| `PACKAGE_SIGNING_PUBLIC_KEY` | Offline only | Corresponding public key (for reference) |
| `OFFLINE_PACKAGE_VERIFY_KEY` | Production only | Ed25519 public key to verify offline packages |
| `PRODUCTION_SYNC_ENDPOINT` | Offline only | URL of Production's package import endpoint (for future network-assisted transfer) |

No new npm packages are required. All cryptographic operations use `node:crypto`.

> **Refinement [I-2 / I-15] — corrected variable set.** Only two variables are defined:
>
> | Variable | Environment | Purpose |
> |---|---|---|
> | `PACKAGE_SIGNING_PRIVATE_KEY` | Offline only | Ed25519 private key for Offline → Production packages. The public key is derived from it at runtime. |
> | `OFFLINE_PACKAGE_VERIFY_KEY` | Production only | The offline public key, used to verify offline packages |
>
> **Removed variables:**
> - `PACKAGE_SIGNING_PUBLIC_KEY` was redundant and a divergence risk (Correction 1 refinement).
> - `PRODUCTION_SYNC_ENDPOINT` implied a network transfer path. That is outside the agreed
>   file-based exchange and was not carried into the validation report. Any network-assisted
>   transfer would be a new architectural decision.
>
> **Pending decision.** If decision **D-5** introduces a Production signing key pair, its
> variables will be added here at that time.

---

## Authorization: Stage 1

This document constitutes the complete final corrected blueprint for Stage 0.

The following is required before Stage 1 implementation begins:

1. Explicit written authorization from the user to begin Stage 1.
2. Confirmation that the `.env.offline` credential audit (Google/Brevo/ImageKit removal)
   is authorized or deferred.

   > **Refinement [D-2]:** Resolved. D-2 was approved (Option A, fully independent offline
   > configuration) and implemented on 2026-12-14; see validation report §F.3 D-2.
3. Confirmation of the `updated_at` trigger approach for Vendor, MenuItem, Category
   (replace Prisma `@updatedAt` with DB trigger, or add trigger alongside it).

> **Refinement [Decision register]:** The three items above are no longer the complete list.
>
> The authoritative register of open owner decisions (D-1 to D-13) and the readiness verdict is
> validation report §F. Every decision there must be resolved before Stage 1 begins.

No files will be modified, no migrations executed, no packages installed, and no commits
made until Stage 1 authorization is received.
