# Stage 0 — Final Technical Correction Report (Part 2 of 3)

> **Stage 0 recovery refinements (2026-12-14).** Passages marked **Refinement [ID]** were
> corrected during the Stage 0 documentation recovery. IDs refer to the validation report,
> §F (decision register) and §G (technical specifications). The original intent of
> Corrections 5–8 is unchanged. A pre-refinement copy is kept in
> `ISOKOHUB/_backups/stage0-docs-20261214-192729/`.

---

## Correction 5 — Complete Origin-Identity and Relationship-Mapping Strategy

### Problem with the previous design
The previous blueprint assigned `sync_ref` only to entities that need a stable cross-environment
identity for submission purposes (Vendor, MenuItem, Category, Collection). It did not address
entities that are mirrored from Production but never submitted — specifically Promo and Favorite
— which also need a stable source identity to prevent duplicate imports on incremental sync.

### Principle
Every entity that is downloaded from Production needs a stable source identity so that:
- Incremental sync can detect "this row already exists locally" and update rather than insert.
- Deletion sync can identify which local row to remove when Production deletes the source.
- Audit records can reference the Production-side identity even after local IDs diverge.

This does not require a `sync_ref` column on every table. The strategy depends on the entity's
role:

### Entity classification

**Category A — Submitted entities (need `sync_ref` for cross-environment submission):**
These are created locally and submitted to Production. They need a UUID `sync_ref` that is
stable across both environments.

| Entity | sync_ref needed | is_local_only needed |
|---|---|---|
| Vendor | yes | yes |
| MenuItem | yes | yes |
| Category | yes | yes |
| Collection | yes | yes |

> **Refinement [I-11]:** Category A entities are also *mirrored* from Production (Correction 11).
> Inbound sync therefore matches them by `sync_ref`, which Production holds for every row after
> migration `o_sync_foundations`. It does not match them by `production_id`.
>
> `Vendor` and `MenuItem` additionally carry `production_id` (validation report §D). It is used to
> resolve `OrderItem.menu_item_id` and to record the Production key after acceptance.
>
> The single authoritative identity matrix for all synchronized entities is validation report
> §G.3.

**Category B — Mirrored-only entities (need stable source identity, not sync_ref):**
These are downloaded from Production and never submitted back. They need a
`production_id` column (the Production integer PK) to anchor incremental updates.

| Entity | production_id column | Notes |
|---|---|---|
| Promo | `production_id INT UNIQUE` | Vendor's promo codes; read-only mirror |
| Favorite | `production_id` not applicable | See below |
| Order | `production_id INT UNIQUE` | Read-only mirror; see Correction 6 |
| Review | `production_id INT UNIQUE` | Read-only mirror |
| CollectionItem | covered by Collection sync_ref | Junction table; no separate identity needed |

**Favorite — special case:**
`Favorite` has a composite PK `(user_id, vendor_id)`. Both `user_id` and `vendor_id` are
local integer IDs. After sync, local IDs may differ from Production IDs. The stable identity
is therefore the pair `(user.user_ref, vendor.sync_ref)`. No new column is needed: the sync
engine resolves the local IDs from these stable references during import. Favorites are
mirrored read-only; they are never submitted.

**Promo — stable identity:**
Add `production_id INT UNIQUE` to `Promo`. During sync import, look up by `production_id`
to update existing rows rather than inserting duplicates.

**User — already handled:**
`User.user_ref` is the stable cross-environment identity (8-digit, DB-generated, immutable).
No additional column needed.

**Order, Review — stable identity:**
Add `production_id INT UNIQUE` to `Order` and `Review`. These are read-only mirrors.

**OrderItem, ReviewPhoto — covered by parent:**
These are cascade-deleted with their parent. The parent's `production_id` is sufficient.

**ApplicationDocument — local-only:**
Recruitment documents are local-only (see Correction 9). No production_id needed.

### Schema additions (migration `o_sync_foundations`)

```prisma
model Promo {
  // ... existing columns ...
  production_id Int? @unique  // null for locally-created promos (if any)
}

model Order {
  // ... existing columns ...
  production_id Int? @unique  // null for locally-placed orders (if any)
}

model Review {
  // ... existing columns ...
  production_id Int? @unique  // null for locally-written reviews (if any)
}
```

`Favorite` requires no new column. The sync engine uses `(user.user_ref, vendor.sync_ref)`
as the composite stable key during import.

### Relationship mapping during sync import

When importing a Production record that references another entity by Production integer ID,
the sync engine must resolve the local ID:

- `MenuItem.vendor_id` → look up `Vendor` by `sync_ref` (which equals Production's sync_ref).
- `Order.vendor_id` → look up `Vendor` by `sync_ref`.
- `Order.customer_id` → look up `User` by `user_ref`.
- `Review.vendor_id` → look up `Vendor` by `sync_ref`.
- `Review.user_id` → look up `User` by `user_ref`.
- `Favorite.vendor_id` → look up `Vendor` by `sync_ref`.
- `Favorite.user_id` → look up `User` by `user_ref`.
- `CollectionItem.menu_item_id` → look up `MenuItem` by `sync_ref`.
- `Promo.vendor_id` → look up `Vendor` by `sync_ref`.
- *(Refinement [Validation report Correction 5])* `OrderItem.menu_item_id` → look up `MenuItem`
  by `production_id`.
- *(Refinement [Validation report Correction 5])* `Review.order_id` → look up `Order` by
  `production_id`.
- *(Refinement [Validation report Correction 5])* **Outbound** Collection packages identify each
  `CollectionItem` by the referenced `MenuItem.sync_ref`, never by the local `menu_item_id`.

If a referenced entity is not found locally (e.g. a vendor not yet synced), the import of
the dependent record is deferred and logged. It is retried on the next sync cycle.

**Tests required:**
- Import a Promo with a known `production_id` twice → second import updates, does not insert.
- Import a Favorite using `(user_ref, vendor_sync_ref)` → resolves to correct local IDs.
- Import an Order referencing a vendor not yet locally present → deferred, logged.
- After the vendor is synced, retry deferred Order import → succeeds.

---

## Correction 6 — Order Synchronization Policy

### Problem with the previous design
The previous blueprint was contradictory: it stated Orders are read-only mirrors (downloaded
from Production for reporting) but also implied that locally-placed orders could be submitted
to Production. These are incompatible policies.

### Resolution

**Orders are read-only mirrors in the offline environment. No orders are placed locally.**

Rationale:
- An order requires a live vendor (open, accepting orders), a live customer session, and
  real-time payment processing. None of these exist in an air-gapped offline environment.
- Allowing locally-placed orders would require synchronizing payment state, order status
  transitions, and customer notifications — all of which depend on live infrastructure.
- The offline environment's purpose is administration and content management, not order
  fulfilment.

**What is synced:**

Production → Offline (read-only mirror, for reporting and support):
- Orders and their items, within a configurable lookback window (default: last 90 days).
- Order status, payment status, amounts.
- Associated customer `user_ref` and vendor `sync_ref` for relationship resolution.

Offline → Production:
- Nothing. Orders are never submitted from offline to Production.

**`production_id` column on `Order`:**
As specified in Correction 5, `Order` gets `production_id INT UNIQUE` to anchor incremental
updates. The local integer `id` is a local autoincrement and has no meaning in Production.

**CLI commands affected:**
- `order:list`, `order:get`, `order:stats` — read from local mirror, clearly labelled
  "mirrored from Production as of [last sync timestamp]".
- Any command that would place, cancel, or modify an order is not implemented in the offline
  CLI. If such a command exists today, it must be guarded with an `isOffline` check that
  raises a clear error: `"Orders cannot be placed or modified in the offline environment."`

**Tests required:**
- Sync imports an order from Production → stored with correct `production_id`.
- Attempt to create an order via CLI in offline mode → rejected with clear error.
- Incremental sync updates an existing order's status → updates by `production_id`, not insert.

---

## Correction 7 — Complete Outbox Design

### Problem with the previous design
The previous blueprint described an outbox table but left several operational details
unspecified: who the actor is on outbox entries, how transactional consistency is maintained,
how updates and deletes are captured, how import loops are prevented, how `updated_at` ordering
works, and how reliable retry is implemented.

### Complete outbox design

**Table: `SyncOutbox` (migration `p_sync_engine`)**

```prisma
model SyncOutbox {
  id              Int      @id @default(autoincrement())
  entity_type     String   // 'Vendor' | 'MenuItem' | 'Category' | 'Collection'
  entity_id       Int      // local integer PK
  sync_ref        String   // UUID; stable cross-environment identity
  operation       String   // 'INSERT' | 'UPDATE' | 'DELETE'
  payload         Json?    // snapshot of the entity at capture time; null for DELETE
  actor_id        Int?     // local User.id of the person whose action caused this entry
  actor_role      String   // 'PLATFORM_OWNER' | 'PLATFORM_ADMIN' | 'SYSTEM'
  actor_label     String?  // email or user_ref at capture time
  captured_at     DateTime @default(now())
  entity_updated_at DateTime? // copy of the entity's updated_at at capture time
  manifest_id     String?  // set when this entry is included in a package
  submitted_at    DateTime?
  status          String   @default("PENDING") // see refinement [I-5] below for the full state set
  retry_count     Int      @default(0)
  last_error      String?

  @@index([status, captured_at])
  @@index([sync_ref])
  @@index([manifest_id])
}
```

**Actor attribution:**

Every outbox entry records who caused it. The actor comes from the same `auditActor()` call
that writes the audit log entry for the same operation. Both the audit log write and the
outbox write happen in the same database transaction, so they are always consistent.

```js
// Inside a service function, within prisma.$transaction(tx => { ... }):
await audit.record({ actor: who, action: 'vendor.created', ... }, tx);
await tx.syncOutbox.create({
  data: {
    entity_type: 'Vendor',
    entity_id: vendor.id,
    sync_ref: vendor.sync_ref,
    operation: 'INSERT',
    payload: captureVendorPayload(vendor),
    actor_id: who.id ?? null,
    actor_role: who.role,
    actor_label: who.label ?? null,
    entity_updated_at: vendor.updated_at,
  }
});
```

**Transactional consistency:**

The outbox entry is always written in the same transaction as the entity change. If the
entity write rolls back, the outbox entry rolls back with it. There is no window where an
entity change exists without a corresponding outbox entry.

**UPDATE capture:**

When an entity is updated, a new outbox entry with `operation = 'UPDATE'` is appended. The
`payload` is a full snapshot of the entity at the time of the update (not a diff). This
simplifies Production-side import: it applies the full snapshot rather than replaying a diff.

The `entity_updated_at` field records the entity's `updated_at` timestamp at capture time.
When Production imports an UPDATE, it checks: if the local `updated_at` of the Production
record is newer than `entity_updated_at`, the update is skipped (Production has a newer
version). This prevents stale offline edits from overwriting newer Production data.

**DELETE capture:**

When a locally-created entity is deleted, a new outbox entry with `operation = 'DELETE'` is
appended. `payload` is null. `sync_ref` identifies the entity. Production soft-deletes the
corresponding record (sets `removed_at` or equivalent) rather than hard-deleting, to preserve
referential integrity for orders and reviews that reference it.

Mirrored entities (where `is_local_only = false`) are never deleted locally. If Production
deletes them, the sync engine removes the local mirror on the next incremental sync.

> **Refinement [M-7 / D-12]:**
>
> **Mapping an offline DELETE onto Production.** "Sets `removed_at` or equivalent" maps onto
> existing columns as follows:
>
> | Entity | Production action on an offline DELETE |
> |---|---|
> | `MenuItem` | Set `removed_at` |
> | `Category` | Set `is_active = false` |
> | `Collection` | Set `status = ARCHIVED` |
> | `Vendor` | **No soft-delete column exists.** The Production behaviour is open owner decision **D-12** |
>
> **Inbound removal of a mirror.** This is subject to the protected-data rule in validation
> report §G.6. A mirror is **not** removed while any of these exist:
> - local-only dependants
> - an overlay row
> - unsynchronized outbox entries
>
> The removal is instead recorded as unresolved in `SyncImportError` for the operator. The
> deletion mechanism on Production is specified in §G.5.

**Import-loop prevention:**

When Production imports a package and applies changes, those changes must not be re-exported
back to Offline as if they were new Production changes. Prevention mechanism:

- Production's sync import writes a `sync_source` marker on each imported row:
  `sync_source = 'OFFLINE_IMPORT'`.
- Production's outbox (if it has one) excludes rows where `sync_source = 'OFFLINE_IMPORT'`.
- On the Offline side, when incremental sync downloads Production changes, rows with
  `sync_source = 'OFFLINE_IMPORT'` are recognised as echoes of the offline submission and
  are used only to confirm acceptance (update the outbox entry status to `ACCEPTED`), not
  to overwrite local data.

> **Refinement [I-10]:** The two last bullets are superseded.
>
> **Why the original mechanism fails:**
> - Production has no outbox. Production → Offline changes are selected by the
>   `(updated_at, id)` cursor (Correction 11 and validation report §B.3).
> - `sync_source` is never cleared. Treating `OFFLINE_IMPORT` rows as echoes that "do not
>   overwrite local data" would permanently block later **Production** edits of those rows from
>   reaching Offline. That contradicts the rule that Production is authoritative (validation
>   report §B.2 step 4).
>
> **Corrected rules:**
> - `sync_source = 'OFFLINE_IMPORT'` is an **attribution marker only**. It records that the row
>   originated from an offline submission. It is never used to filter or skip inbound changes.
> - Outbox entries become `ACCEPTED` **only** through `sync:package:confirm`, which applies
>   Production's result receipt (validation report §B.4 and §G.8).
> - **Loop prevention.** Inbound imports are applied by the import engine, which writes **no**
>   outbox entries (validation report §G.9). Changes received from Production can therefore never
>   be re-submitted to Production.

**`updated_at` ordering:**

`updated_at` on Vendor, MenuItem, Category, and Collection must be trigger-maintained (not
`@updatedAt` in Prisma) so that raw SQL updates (including sync imports) also advance it.
The trigger pattern follows the existing `updated_at` trigger design established for other
models. The `entity_updated_at` field in the outbox captures this value at write time.

During incremental sync, the sync engine requests only records where
`updated_at > last_sync_checkpoint`. The checkpoint is stored in a `SyncCheckpoint` table
(one row per entity type per direction).

> **Refinement [Validation report Correction 11 / M-6]:**
> - The cursor is the composite `(updated_at, id)`, not `updated_at` alone.
> - Change tracking is required on **every mirrored entity type**, not only the four Category A
>   entities. `Review`, `Promo`, `Favorite` and `User` currently have no `updated_at` column.
> - Prisma `@updatedAt` on `Order`, `Category` and `Collection` is not advanced by raw SQL.
>
> The per-entity specification is validation report §G.4. The schema scope belongs to decision
> **D-3**.

**Reliable retry:**

- Outbox entries with `status = 'PENDING'` are eligible for inclusion in the next package.
- After a package is submitted and rejected, entries revert to `status = 'PENDING'` with
  `retry_count` incremented and `last_error` set.
- After `retry_count >= 5`, the entry moves to `status = 'FAILED'` and requires manual
  review. A CLI command `sync:outbox:list --status=FAILED` shows these entries.
- Entries with `status = 'PACKAGED'` but no `submitted_at` after 24 hours are reset to
  `PENDING` (the package was assembled but never submitted — e.g. the operator cancelled).

> **Refinement [I-5] — the 24-hour reset is withdrawn.**
>
> **Why.** A package on a USB drive in transit would have its entries reset and re-packaged,
> producing duplicate submissions (validation report Correction 7, refinement 1).
>
> **Replacement rule:**
> - `PACKAGED` entries return to `PENDING` **only** through `sync:package:abandon`
>   (Owner TOTP).
> - **There are no automatic time-based transitions.**
>
> **Outbox entry states:**
>
> | State | Meaning |
> |---|---|
> | `PENDING` | Captured, not yet in a package |
> | `PACKAGED` | In an assembled package; `manifest_id` set |
> | `SUBMITTED` | Operator recorded the physical transfer |
> | `ACCEPTED` | Production accepted the entry (terminal state) |
> | `REJECTED` | Production rejected the entry as **final**: it failed Production's validation. Needs operator review; **not** re-queued automatically |
> | `FAILED` | Retryable outcomes reached `retry_count >= 5`. Needs operator review |
>
> Abandonment is a **package** state (`SyncPackage.status = ABANDONED`), not an entry state.
> Entries of an abandoned package return directly to `PENDING`. The full transition table is in
> validation report §B.4.
>
> **Refinement [M-10] — retry classification.** The original rule ("after a package is rejected,
> entries revert to `PENDING` with `retry_count` incremented") is narrowed to **retryable**
> per-entry outcomes only:
> - a dependency missing on Production
> - a transient failure
>
> A **final** rejection means the entity failed Production's own validation. Re-submitting the
> same data cannot succeed, so it goes to `REJECTED` for operator review. Per-entry outcomes
> arrive in Production's result receipt (validation report §G.8).

**Tests required:**
- Create a vendor in a transaction → outbox entry created in same transaction.
- Roll back the vendor creation → outbox entry also absent.
- Update a vendor → new UPDATE entry with full payload snapshot and correct `entity_updated_at`.
- Delete a locally-created vendor → DELETE entry with null payload.
- Attempt to delete a mirrored vendor → rejected at service layer.
- Production returns a **retryable** outcome for an entry → entry reverts to PENDING,
  retry_count incremented. *(Refinement [M-10]: originally "Production rejects it".)*
- Production returns a **final** rejection for an entry → entry becomes REJECTED and is not
  re-queued.
- Retryable entry reaches retry_count = 5 → status = FAILED, visible in CLI.
- A PACKAGED entry is never reset by elapsed time; only `sync:package:abandon` returns it to
  PENDING.

---

## Correction 8 — Separation of Local Submission Authority from Production Approval

### Problem with the previous design
The previous blueprint did not clearly separate the permission to submit a package from
Offline to Production from the permission to approve/reject that package on the Production
side. Without this separation, a permission key defined for offline submission could
accidentally be used to approve packages in Production, or vice versa.

### Design

**Two distinct permission domains:**

**Offline-side permissions (new keys, added to `PERMISSIONS` in `permissions.js`):**

| Key | Description |
|---|---|
| `sync.view` | View sync status, outbox, and package history |
| `sync.package` | Assemble a submission package from the outbox |
| `sync.submit` | Mark a package as submitted (after physical transfer) |
| `sync.import` | Import an incremental sync download from Production |

These keys are only meaningful in the offline environment. They are added to the existing
`PERMISSIONS` map and can be assigned to offline Admins via Responsibilities.

**Production-side permissions (new keys):**

| Key | Description |
|---|---|
| `sync.receive` | Accept an incoming package upload from Offline |
| `sync.review` | Review and approve or reject a submitted package |
| `sync.apply` | Apply an accepted package to Production data |

These keys are only meaningful in Production. They are added to the same `PERMISSIONS` map
but are only assignable in Production.

> **Refinement [I-6] — command names.** The documents used different names for the same steps.
> Validation report §E (Stage 7) is the single command set:
>
> | Step | Original name(s) | Canonical command | Permission key |
> |---|---|---|---|
> | Record the physical transfer | `sync:package:submit` | `sync:package:transfer` | `sync.submit` |
> | Production intake | `sync:package:import` (Correction 11) | `sync:package:receive` | `sync.receive` |
> | Production review | — | `sync:package:review` | `sync.review` |
> | Production apply | — | `sync:package:apply` | `sync.apply` |
>
> `sync.package` is used by `assemble` and `export`. `sync.view` is used by `status` and
> `outbox:list`. `sync.import` is used by `full:import` and `incremental:import`.
>
> **Refinement [D-4] — how Admins reach these permissions.** Terminal actors carry **no** Admin
> permissions (`actors.js:28`, `permissions: []`). Every terminal `grant` operation requires the
> Owner's code (`actors.js:38`). An Admin holding `sync.view`, `sync.package` or `sync.import`
> could therefore use those permissions only through an Admin Portal route, and none is specified.
>
> Whether sync is Owner-only at the terminal, or Admin Portal sync routes are added, is open owner
> decision **D-4**.

**Guard: environment check on sync commands**

Every sync-related CLI command and API route checks `config.isOffline` (or
`config.environment`) before executing:

```js
// In the sync service:
function assertOfflineOnly() {
  if (!config.isOffline) {
    throw new AppError(
      'This command is only available in the offline environment.',
      403,
      'OFFLINE_ONLY'
    );
  }
}

function assertProductionOnly() {
  if (config.isOffline) {
    throw new AppError(
      'This command is only available in the Production environment.',
      403,
      'PRODUCTION_ONLY'
    );
  }
}
```

`sync.package` and `sync.submit` call `assertOfflineOnly()`.
`sync.receive`, `sync.review`, and `sync.apply` call `assertProductionOnly()`.

**No shared approval command:**

The CLI command `sync:package:approve` does not exist in the offline environment. The offline
CLI has `sync:package:submit` (marks a package as physically transferred). The Production CLI
has `sync:package:review` (approve or reject). These are separate commands in separate
namespaces, guarded by environment checks, so an operator cannot accidentally run a Production
approval command while connected to the offline database.
*(Refinement [I-6]: the offline command is canonically `sync:package:transfer`. The rule of
separate, environment-guarded namespaces is unchanged.)*

**Owner TOTP requirement:**

- `sync.package` (assembling a package): requires `businesses.review` permission or Owner.
- `sync.submit` (marking as submitted): requires Owner TOTP at the terminal (this is a
  `grant`-kind operation in the `authorize()` model — it authorises data leaving the
  environment).
- `sync.review` on Production (approve/reject): requires Owner TOTP at the terminal.
- `sync.apply` on Production: requires Owner TOTP at the terminal.

This maps cleanly onto the existing `authorize(actor, { kind: 'grant' })` pattern in
`actors.js`, which already requires `ownerVerified` for grant-kind terminal operations.

> **Refinement [Validation report Correction 8]:** `sync.package` is its **own** assignable
> permission. It does **not** inherit from, or require, `businesses.review`. Assembling packages
> and reviewing vendor applications are separate responsibilities.
>
> **Refinement [I-7 / D-10]:** Who may run `sync:full:import` and `sync:incremental:import` is
> documented inconsistently:
> - validation report §B.5: an Admin holding `sync.import`
> - Correction 11 and validation report §E Stage 7: the Owner, with TOTP
>
> This is open owner decision **D-10**. Both readings are retained until it is decided.

**Tests required:**
- Call `sync:package:transfer` (originally `sync:package:submit`) in Production environment → `PRODUCTION_ONLY` error.
- Call `sync:package:review` in offline environment → `OFFLINE_ONLY` error.
- Call `sync:package:transfer` at terminal without Owner TOTP → `OWNER_CODE_REQUIRED` error.
- Admin with `sync.package` permission but not Owner → can assemble but not submit.
  *(Testable only through the Admin Portal route that D-4 would introduce.)*
- Admin with `sync.view` only → can view outbox, cannot assemble or submit.
  *(Same condition as above.)*
