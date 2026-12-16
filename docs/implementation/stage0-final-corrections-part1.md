# Stage 0 — Final Technical Correction Report (Part 1 of 3)

> Read-only design document. Nothing is implemented, migrated, installed, committed or deployed.
> Explicit Stage 1 authorization is required before any file is modified.

> **Stage 0 recovery refinements (2026-12-14).** Passages marked **Refinement [ID]** were
> corrected during the Stage 0 documentation recovery. Each marker states what the original
> text said and why it changed. IDs (I-n, M-n, D-n) refer to the validation report,
> §F (decision register) and §G (technical specifications). The 13 corrections themselves are
> unchanged in intent. A pre-refinement copy of this file is kept outside the repository in
> `ISOKOHUB/_backups/stage0-docs-20261214-192729/`.

---

## Correction 1 — Asymmetric Package-Signing Architecture

### Problem with the previous design
The previous blueprint proposed HMAC-SHA256 signing with a key derived via HKDF from
`PLATFORM_SECRET_KEY`. HMAC is symmetric: the same key that creates a signature also verifies
it. Any party that can verify a package can also forge one. Production would need to hold the
same secret as Offline, which defeats the purpose of environment isolation.

### Selected design: Ed25519 asymmetric signing

**Key type:** Ed25519 (RFC 8032). 32-byte private key, 32-byte public key, 64-byte signature.
Chosen over RSA/ECDSA because: constant-time signing, no padding oracle, no nonce, small keys,
fast, available in Node.js `node:crypto` since v15 without any npm package.

**Key provisioning:**

1. The Offline environment generates a signing keypair once, at first sync setup:
   ```
   crypto.generateKeyPairSync('ed25519')
   ```
2. The private key is stored in `.env.offline` as `PACKAGE_SIGNING_PRIVATE_KEY` (base64url,
   never leaves the offline machine).
3. The public key is **derived from the private key at runtime** (it is not stored as a
   separate variable). It is displayed together with its SHA-256 fingerprint, manually copied
   to Production's environment as `OFFLINE_PACKAGE_VERIFY_KEY`, and the fingerprint is
   compared out of band before the key is trusted.
4. Production holds only the public key. It can verify but never sign **with this key**.

> **Refinement [I-2]:** The original step 3 also stored the public key in `.env.offline` as
> `PACKAGE_SIGNING_PUBLIC_KEY`. That contradicted this document's own rotation step and the
> validation report (Correction 1, refinement 4): a stored copy can diverge from the private
> key. The variable is removed; the public key is always derived.
>
> **Refinement [M-1]:** This key pair authenticates **Offline → Production** packages only.
> Correction 11 also requires Production → Offline packages (full and incremental downloads)
> and the Production result receipt to be signed, but no Production signing key is defined.
> This is an open owner decision (**D-5**, validation report §F.3); alternatives are in §G.10.
> No design is chosen here.

**No new npm packages required.** `node:crypto` `sign`/`verify` with `'ed25519'` algorithm
covers everything.

**What is signed:**

The package manifest is a JSON object:
```json
{
  "manifest_id": "<uuid-v4>",
  "created_at": "<ISO-8601>",
  "environment_id": "OFFLINE",
  "payload_hash": "<sha256-hex of the canonical payload bytes>",
  "entity_count": 12,
  "schema_version": 1
}
```
The signature covers `SHA-256(canonical JSON of manifest)`. The signature and manifest travel
together. The payload is verified separately via `payload_hash`.

> **Refinement [M-2]:** "Canonical JSON" and the signed bytes are now fully specified in
> validation report §G.1:
> - Canonical form is RFC 8785 (JSON Canonicalization Scheme).
> - Ed25519 signs the canonical manifest **bytes** directly (pure Ed25519, `crypto.sign(null, bytes, key)`),
>   not a separately computed SHA-256 of them. Ed25519 hashes internally; pre-hashing adds nothing.
> - The manifest gains `package_type`, `direction`, `signing_key_fingerprint`, `submitted_by`,
>   `snapshot_at` (Production → Offline only) and `files[]`, so file hashes are covered by the
>   signature.
>
> The six fields above are retained unchanged.

**Package confidentiality:**

Packages are transferred as files (USB, secure copy). They are not transmitted over a network
channel that IsokoHub controls. Confidentiality is therefore the operator's responsibility at
the transport layer (encrypted USB, encrypted archive). The package format itself does not add
encryption because: (a) the signing key is already environment-specific, (b) adding symmetric
encryption would require Production to hold a decryption key, reintroducing a shared secret.
If a future requirement mandates encryption, an X25519 key-agreement layer can be added without
changing the signing design.

> **Refinement [D-8]:** **The Ed25519 signature provides integrity and origin authentication
> only. It provides no confidentiality.** Anyone holding a package file can read it.
>
> Reasons (a) and (b) above are corrected:
> - (a) Environment-specific signing keys are unrelated to confidentiality.
> - (b) Encryption does not require a shared secret. Sealing a package to the recipient's
>   X25519 public key needs only that public key on the sender. The recipient keeps the only
>   private key.
>
> Production → Offline packages carry customer personal data (users, orders, favorites; see
> §G.2). Whether package-level encryption is **mandatory** or remains a transport-layer
> responsibility is an open owner decision (**D-8**). Until it is decided, the current text
> stands: confidentiality is the operator's transport-layer responsibility.

**Key rotation (planned, key not compromised):**

1. Settle in-flight packages. Submit every package in `ASSEMBLED` or `EXPORTED` state and wait
   for its result, or abandon it (`sync:package:abandon`). Packages already received by
   Production are unaffected by rotation.
2. Generate a new Ed25519 keypair on the offline machine.
3. If an unsubmitted package must be kept, re-sign it with the new key using
   `sync:package:resign` (Owner TOTP). The manifest, `manifest_id` and `payload_hash` are
   unchanged; only the signature and `signing_key_fingerprint` change. `resign` is permitted only
   for packages in `ASSEMBLED` or `EXPORTED` state.
4. Update `PACKAGE_SIGNING_PRIVATE_KEY` in `.env.offline`. The public key is derived at runtime.
5. Manually deliver the new public key to Production, compare the fingerprint out of band and
   update `OFFLINE_PACKAGE_VERIFY_KEY`.
6. Production rejects any package signed with the old key from the moment the key is replaced.

> **Refinement [I-3]:** The original order re-signed pending packages "with the new key" in
> step 1, before the key was generated in step 2.
>
> The steps are reordered, and `resign` is restricted to packages not yet received. Re-signing
> a received package would be pointless: Correction 10 treats an identical `payload_hash` as an
> exact retry.

**Key revocation:**

Revocation is immediate: remove `OFFLINE_PACKAGE_VERIFY_KEY` from Production. Production then
rejects all packages until a new key is installed. There is no revocation list because there is
exactly one active offline signing key at any time.

> **Refinement [M-3 / D-9]:** These procedures are **not yet specified**:
> - replacement after loss of the offline machine, as distinct from planned rotation
> - response to a **compromised** private key, including review of packages already accepted
>   under it
> - backup location of the private key (for example, KeePass)
> - the key-generation command
>
> Alternatives are documented in validation report §G.10. The choice is an open owner decision
> (**D-9**).

**Replay protection:**

`manifest_id` (UUID v4) is stored in Production's `SyncPackage` table after first acceptance.
A second submission of the same `manifest_id` is rejected regardless of payload. See
Correction 10 for the distinct case of same `manifest_id` with a different payload.

**Schema changes required:**
- New table `SyncPackage` in migration **`p_sync_engine`**. The authoritative column list is in
  validation report §D (`p_sync_engine`).
- New env vars: `PACKAGE_SIGNING_PRIVATE_KEY` (offline only; public key derived at runtime),
  `OFFLINE_PACKAGE_VERIFY_KEY` (production only).
- Canonical JSON definition: RFC 8785 (JCS). See validation report §G.1.

> **Refinement [I-1]:** The original first bullet placed `SyncPackage` in `o_sync_foundations`
> with the columns `submitted_at`, `accepted_at`, `submitted_by_id` and `payload_hash`. A later
> bullet in the same list moved it to `p_sync_engine`, leaving both statements in place.
>
> The contradiction is removed:
> - The table lives in `p_sync_engine` only.
> - Its schema is defined once, in validation report §D.
>
> The canonical-JSON bullet originally read "keys sorted alphabetically, no insignificant
> whitespace, UTF-8". RFC 8785 satisfies all three and also fixes key ordering, number
> formatting and string escaping (M-2).

**Tests required:**
- Sign a manifest, verify with the public key → passes.
- Tamper with one byte of the manifest, verify → fails.
- Tamper with payload, recompute manifest hash → payload_hash mismatch detected.
- Submit a package, accept it, submit the same `manifest_id` again → rejected as duplicate.
- Production with no `OFFLINE_PACKAGE_VERIFY_KEY` set → the Production import command
  refuses with a clear configuration error and imports nothing.
- Canonical form of the same manifest built with different key insertion orders → identical
  bytes (RFC 8785 test vectors).

> **Refinement [I-15]:** The original test said "import endpoint returns 503". Production intake
> is a terminal command (`sync:package:receive` / `review` / `apply`, validation report §E
> Stage 7), not an HTTP endpoint.

---

## Correction 2 — Safe AuditLog Migration Strategy

### Problem with the previous design
The previous blueprint proposed adding an `environment` column to `AuditLog` and backfilling
existing rows. The existing `audit_log_append_only` trigger (migration
`5_platform_auth_hardening`) refuses any UPDATE where `actor_id IS NOT NULL` or where any
audited column changes. A plain `UPDATE "AuditLog" SET environment = ...` would fire that
trigger on every row and raise an exception, aborting the migration.

### Exact trigger behaviour (from the existing migration SQL)

```sql
IF NEW."actor_id" IS NOT NULL
   OR (NEW."id", NEW."actor_label", ..., NEW."created_at")
      IS DISTINCT FROM
      (OLD."id", OLD."actor_label", ..., OLD."created_at") THEN
  RAISE EXCEPTION 'AuditLog is append-only: rows cannot be changed';
END IF;
```

The trigger fires BEFORE UPDATE OR DELETE FOR EACH ROW. It checks whether any of the listed
columns changed. `environment` is not in that list — but the trigger also fires when
`actor_id IS NOT NULL`, which is true for most rows. So a direct UPDATE fails for any row
where `actor_id` is set.

### Safe transactional migration strategy

The migration must:
1. Disable the trigger for the duration of the backfill (within the same transaction).
2. Add the column.
3. Backfill using `current_database()` to determine the correct value.
4. Re-enable the trigger.
5. Update the trigger function to include `environment` in its column check.

All steps run inside one transaction so the trigger is never permanently disabled.

```sql
BEGIN;

-- Step 1: disable the row-level trigger for this session only.
-- ALTER TABLE ... DISABLE TRIGGER requires the table owner or superuser.
-- On Neon the application user IS the table owner, so this is permitted.
ALTER TABLE "AuditLog" DISABLE TRIGGER "AuditLog_append_only";

-- Step 2: add the column (nullable first, so existing rows are not rejected).
ALTER TABLE "AuditLog" ADD COLUMN "environment" TEXT;

-- Step 3: backfill using current_database().
-- isokohub_local  -> 'OFFLINE'
-- anything else   -> 'PRODUCTION'
-- Unknown databases are NOT defaulted to PRODUCTION; they get 'UNKNOWN' so the
-- discrepancy is visible and auditable. See Correction 3 for the full classification.
-- REFINEMENT [I-14]: the CASE below does NOT implement the comment above. Its ELSE branch
-- assigns 'PRODUCTION' to every unrecognised database, and the %test% / %dev% branches are
-- name heuristics. How unrecognised databases are backfilled is open owner decision D-11.
UPDATE "AuditLog"
SET "environment" = CASE
  WHEN current_database() = 'isokohub_local' THEN 'OFFLINE'
  WHEN current_database() LIKE '%test%'       THEN 'TESTING'
  WHEN current_database() LIKE '%dev%'        THEN 'DEVELOPMENT'
  ELSE 'PRODUCTION'
END;

-- Step 4: make the column NOT NULL now that every row has a value.
-- REFINEMENT [I-14]: the DEFAULT below has the same ELSE 'PRODUCTION' fallback; it is part of
-- decision D-11. The application always passes the value explicitly (Refinement [I-13]).
ALTER TABLE "AuditLog" ALTER COLUMN "environment" SET NOT NULL;
ALTER TABLE "AuditLog" ALTER COLUMN "environment" SET DEFAULT (
  CASE
    WHEN current_database() = 'isokohub_local' THEN 'OFFLINE'
    ELSE 'PRODUCTION'
  END
);

-- Step 5: replace the trigger function to include 'environment' in the immutability check.
CREATE OR REPLACE FUNCTION "audit_log_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'AuditLog is append-only: rows cannot be deleted';
  END IF;
  IF NEW."actor_id" IS NOT NULL
     OR (NEW."id", NEW."actor_label", NEW."actor_role", NEW."action",
         NEW."target_type", NEW."target_id", NEW."reason",
         NEW."details"::text, NEW."ip", NEW."created_at", NEW."environment")
        IS DISTINCT FROM
        (OLD."id", OLD."actor_label", OLD."actor_role", OLD."action",
         OLD."target_type", OLD."target_id", OLD."reason",
         OLD."details"::text, OLD."ip", OLD."created_at", OLD."environment") THEN
    RAISE EXCEPTION 'AuditLog is append-only: rows cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

-- Step 6: re-enable the trigger.
ALTER TABLE "AuditLog" ENABLE TRIGGER "AuditLog_append_only";

COMMIT;
```

**Why this is safe:**
- The trigger is disabled only within this transaction. If the transaction rolls back for any
  reason, the trigger is automatically re-enabled (DDL inside a transaction is rolled back too).
- No other session can write to `AuditLog` during the migration because `ALTER TABLE` acquires
  an `ACCESS EXCLUSIVE` lock on the table for the duration of the transaction.
  *(Refinement [non-blocking]: `DISABLE TRIGGER` itself takes a `SHARE ROW EXCLUSIVE` lock, which
  already blocks concurrent writes; the following `ADD COLUMN` escalates to `ACCESS EXCLUSIVE`.
  Either lock is held until `COMMIT`. The conclusion is unchanged.)*
- After `COMMIT`, the trigger is active again and now guards `environment` as well.
- The `provisioning.js` preflight check already verifies that both triggers are enabled
  (`audit_triggers !== 2`). After this migration it will still find exactly 2 enabled triggers.

**Prisma schema change:**
```prisma
model AuditLog {
  // ... existing fields ...
  environment String @default("PRODUCTION")
}
```
The `@default` in Prisma is overridden at the DB level by the column default set in the
migration. The application's `audit.record()` function must pass `environment` explicitly
(derived from `config.environment`) so the value is always set by the application, not the
DB default. The DB default is a last-resort fallback only.

> **Refinement [I-13]:**
> - **Prisma default.** `@default("PRODUCTION")` disagrees with the migration's expression
>   default. The Prisma field must be `environment String @default(dbgenerated("<the migration's default expression>"))`, matching
>   validation report §D.
> - **Source of the value.** `config.environment` holds `"offline"` / `"production"` /
>   `"development"` / `"test"` (lower case; `server/src/config/env.js:77`). That is not the
>   `OFFLINE` / `PRODUCTION` / `DEVELOPMENT` / `TESTING` domain this column uses. The value must be
>   derived from `config.databaseTarget.environment`, which Correction 3 makes fail-safe.
> - **Unchanged.** The rule that the application always passes the value explicitly stays.

**Tests required:**
- Run migration on `isokohub_local` → all existing rows have `environment = 'OFFLINE'`.
- Run migration on a production-named DB → all existing rows have `environment = 'PRODUCTION'`.
- After migration, attempt `UPDATE "AuditLog" SET environment = 'X' WHERE id = 1` → trigger
  raises exception.
- After migration, `INSERT` a new audit row → succeeds with correct environment value.
- Verify both triggers remain enabled after migration completes.

---

## Correction 3 — Explicit Environment Classification

### Problem with the previous design
The previous blueprint classified databases as `isokohub_local` → OFFLINE, everything else →
PRODUCTION. This silently promotes unknown or misconfigured databases to PRODUCTION status,
which could allow a development or test database to be treated as authoritative.

### Corrected classification

The existing `classifyDatabaseUrl()` in `server/src/config/databaseTarget.js` already has
`UNKNOWN` as a possible return value. The correction extends this to cover all four named
environments explicitly and makes `UNKNOWN` a hard failure in production contexts.

**Classification rules (in priority order):**

| Condition | Environment |
|---|---|
| `ISOKOHUB_ENV=offline` AND loopback host AND db name = `isokohub_local` | `OFFLINE` |
| `PRODUCTION_DB_ENDPOINT` matches the URL's endpoint | `PRODUCTION` |
| URL matches any entry in `testingUrls` | `TESTING` |
| `NODE_ENV=development` AND loopback host | `DEVELOPMENT` |
| None of the above | `UNKNOWN` |

**Fail-safe rules:**

- `UNKNOWN` environment is never silently accepted. `env.js` adds it to `problems[]` and
  calls `process.exit(1)` at startup.
- `NODE_ENV=production` with environment `UNKNOWN` → startup failure (already partially
  covered; this makes it explicit).
- `NODE_ENV=production` with environment `OFFLINE`, `TESTING`, or `DEVELOPMENT` → startup
  failure (existing guard for OFFLINE; extend to cover TESTING and DEVELOPMENT).
- `ISOKOHUB_ENV=offline` with environment anything other than `OFFLINE` → startup failure.

**Changes to `databaseTarget.js`:**

The `DEVELOPMENT` branch is added:
```js
else if (!offline && LOOPBACK.has(host) && (process.env.NODE_ENV || 'development') === 'development') {
  environment = 'DEVELOPMENT';
}
```

**Changes to `env.js`:**

```js
if (config.databaseTarget.environment === 'UNKNOWN') {
  problems.push(
    'DATABASE_URL does not match any known environment. ' +
    'Set PRODUCTION_DB_ENDPOINT, use a loopback URL for local work, ' +
    'or set TESTING_DATABASE_URL for test runs.'
  );
}
if (isProduction && ['OFFLINE','TESTING','DEVELOPMENT'].includes(config.databaseTarget.environment)) {
  problems.push('NODE_ENV=production is not allowed with a non-production database.');
}
if (offline && config.databaseTarget.environment !== 'OFFLINE') {
  problems.push('ISOKOHUB_ENV=offline requires DATABASE_URL to target isokohub_local on loopback.');
}
```

**AuditLog.environment values:** `'OFFLINE'`, `'PRODUCTION'`, `'DEVELOPMENT'`, `'TESTING'`.
The DB-level default expression in the migration (Correction 2) uses `current_database()` as
a heuristic for backfill only. Going forward, the application always passes the value
explicitly from `config.databaseTarget.environment`.

> **Refinement [I-13]:** The original said "from `config.environment`". That property uses a
> different, lower-case value set (see Correction 2 refinement).
>
> `UNKNOWN` never reaches `AuditLog` at runtime because it stops startup. Whether historic rows
> on an unrecognised database may be backfilled with a marker value is decision **D-11**.

> **Refinement [Validation report Correction 3]:** `classifyDatabaseUrl()` must receive `nodeEnv`
> through its options object instead of reading `process.env` inside the classifier. This keeps
> it pure and testable. The `DEVELOPMENT` branch below is to be read as using that option.

**Tests required:**
- Loopback + `isokohub_local` + `ISOKOHUB_ENV=offline` → `OFFLINE`.
- Known production endpoint → `PRODUCTION`.
- URL in `testingUrls` → `TESTING`.
- Loopback + `NODE_ENV=development` → `DEVELOPMENT`.
- Unrecognised remote URL with no `PRODUCTION_DB_ENDPOINT` → `UNKNOWN` → process exits.
- `NODE_ENV=production` + `TESTING` database → process exits.

---

## Correction 4 — Vendor Dual Role: Mirror vs. Locally Created

### Problem with the previous design
The previous blueprint treated Vendor as a single entity type. In the offline environment,
Vendor plays two distinct roles:
1. A **mirrored Production record** — downloaded from Production, authoritative data owned
   by Production, must not be locally modified.
2. A **locally created record** — created in the offline environment, not yet known to
   Production, subject to local moderation before submission.

Mixing these two roles in the same table without clear separation risks accidentally modifying
authoritative Production data through local operations.

### Design: dedicated overlay table

**Core principle:** Mirrored Production data is never modified. Local operational state is
stored in a dedicated `VendorLocalOverlay` table. The `is_local_only` flag on `Vendor`
distinguishes locally-created records from mirrored ones.

> **Refinement [I-4]:** The *principle* is confirmed: local decisions use overlays and never
> overwrite Production-authoritative data. The choice between the **dedicated overlay table**
> shown here and inline overlay columns on `Vendor` was owner decision **D-1**. Every reference to
> inline columns (`local_suspended_at`, `local_suspended_reason`, `local_note`) has been aligned to
> the overlay table.
>
> **Update (2026-12-14): D-1 is APPROVED.** The dedicated `VendorLocalOverlay` table is the
> decided design. The model below is the original proposal. The approved column set adds actor
> attribution (`suspended_by_*`, `note_updated_by_*`) and timestamps (`created_at`,
> `note_updated_at`), and every overlay change is audited. The canonical specification is
> validation report §B.2. No model or migration has been created yet.

**Schema additions (migration `o_sync_foundations`):**

```prisma
model Vendor {
  // ... all existing columns unchanged ...
  sync_ref       String?            @unique  // UUID; immutable once set
  is_local_only  Boolean            @default(false)
  production_id  Int?               @unique  // Production integer PK; null for local-only
  sync_source    String?            // 'OFFLINE_IMPORT' when set by Production import
  updated_at     DateTime           // trigger-maintained
  local_overlay  VendorLocalOverlay?
}
// Refinement [I-15]:
// - sync_ref must be declared @default(dbgenerated("gen_random_uuid()")) @db.Uuid, so that rows
//   created by the application receive a value; the migration makes it NOT NULL after backfill.
// - updated_at needs @default(now()) so application creates succeed; the DB trigger maintains it
//   on update (decision D-3).

model VendorLocalOverlay {
  vendor_id        Int      @id
  vendor           Vendor   @relation(fields: [vendor_id], references: [id], onDelete: Cascade)
  suspended_at     DateTime?
  suspended_reason String?
  note             String?
  updated_at       DateTime @updatedAt
}
```

**Rules enforced in service layer (`vendors/service.js`):**

- `suspendBusiness()` / `reinstateBusiness()`: when `is_local_only = false`, writes to
  `VendorLocalOverlay.suspended_at` / `suspended_reason` only. Never touches `Vendor.suspended_at`.
- `review()` (approve/reject): only permitted on records where `is_local_only = true`.
  Attempting to approve/reject a mirrored vendor locally raises a `CONFLICT` error:
  `"This vendor is mirrored from Production. Approval decisions must be made in Production."`
- `markVerified()`: same restriction — only on `is_local_only = true` records.
- `list()` and `get()`: return both `approvalStatus` (Production's authoritative value) and
  `localSuspended` (from `VendorLocalOverlay`) as separate fields.

**Visibility logic for local operations:**

A vendor is visible locally if:
- Production says it is visible (`approval_status = APPROVED`, `suspended_at IS NULL`), AND
- The local overlay does not suspend it (`VendorLocalOverlay.suspended_at IS NULL` or no overlay row).

For locally-created vendors, only `approval_status` and `suspended_at` apply (no overlay row).

**Sync behaviour:**
- When a locally-created vendor is submitted to Production and accepted, Production stores
  the vendor under the **same `sync_ref`** that was generated offline (the reference is
  immutable) and assigns its own integer primary key. On the next incremental sync, the local
  record's `is_local_only` is set to `false` and its `production_id` is set to Production's
  primary key. From that point it is treated as a mirror.
- Local overlay data (`VendorLocalOverlay.suspended_at`, `suspended_reason`, `note`) is never
  submitted to Production. It is local operational state only.

> **Refinement [I-9]:** The original said "Production assigns a `sync_ref`". That contradicts
> the immutability trigger on `sync_ref` and validation report §B.2. Production keeps the
> offline-generated `sync_ref`; the value Production assigns is `production_id`.
>
> The overlay column names were aligned to the overlay table (I-4).

**Tests required:**
- Attempt to approve a mirrored vendor locally → `CONFLICT` error.
- Suspend a mirrored vendor locally → writes `VendorLocalOverlay.suspended_at`, not `Vendor.suspended_at`.
- Reinstate a locally-suspended mirrored vendor → clears `VendorLocalOverlay.suspended_at`.
- Create a local-only vendor → `is_local_only = true`, `sync_ref` generated locally.
- After Production acceptance and re-sync → `is_local_only = false`, `sync_ref` unchanged,
  `production_id` set.
