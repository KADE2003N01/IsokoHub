-- p_sync_engine — Stage 0 §D, with the §D refinements (M-2, M-6, M-7, M-8, M-10), implemented
-- 2026-12-14. Depends on o_sync_foundations. New tables and new triggers only.
--
-- Additions beyond §D, recorded in validation report §F.3 / §H.6:
--   * SyncPackage.result_receipt (JSONB): Production keeps the receipt it returned, so an exact
--     re-submission returns the original result (Correction 10) — the package row is the inbox.
--   * SyncPackage.package_path, sealed: where the package directory is and whether it is sealed.
--   * SyncRun: synchronization history (one row per extract/import/apply/confirm run).
--   * SyncKey: this environment's own key pairs (private keys encrypted with
--     PLATFORM_SECRET_KEY) and the peer environment's trusted public keys (D-5, D-8, D-9).
--
-- Rollback: drop the triggers and functions created here, then the tables. Nothing existing changes.

CREATE TABLE "SyncOutbox" (
  "id"                SERIAL PRIMARY KEY,
  "entity_type"       TEXT NOT NULL CHECK ("entity_type" IN ('Vendor', 'MenuItem', 'Category', 'Collection')),
  "entity_id"         INTEGER NOT NULL,
  "sync_ref"          UUID NOT NULL,
  "operation"         TEXT NOT NULL CHECK ("operation" IN ('INSERT', 'UPDATE', 'DELETE')),
  "payload"           JSONB,
  "actor_id"          INTEGER REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "actor_role"        TEXT NOT NULL,
  "actor_label"       TEXT,
  "captured_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "entity_updated_at" TIMESTAMP(3),
  "manifest_id"       TEXT,
  "submitted_at"      TIMESTAMP(3),
  "status"            TEXT NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING', 'PACKAGED', 'SUBMITTED', 'ACCEPTED', 'REJECTED', 'FAILED')),
  "retry_count"       INTEGER NOT NULL DEFAULT 0,
  "last_error"        TEXT,
  "outcome_reason"    TEXT,
  "production_id"     INTEGER,
  "resolved_at"       TIMESTAMP(3)
);
CREATE INDEX "SyncOutbox_status_captured_at_idx" ON "SyncOutbox"("status", "captured_at");
CREATE INDEX "SyncOutbox_sync_ref_idx" ON "SyncOutbox"("sync_ref");
CREATE INDEX "SyncOutbox_manifest_id_idx" ON "SyncOutbox"("manifest_id");

CREATE TABLE "SyncPackage" (
  "id"                      SERIAL PRIMARY KEY,
  "manifest_id"             TEXT NOT NULL UNIQUE,
  "environment_id"          TEXT NOT NULL CHECK ("environment_id" IN ('PRODUCTION', 'OFFLINE', 'TESTING', 'DEVELOPMENT')),
  "package_type"            TEXT NOT NULL CHECK ("package_type" IN ('SUBMISSION', 'FULL', 'INCREMENTAL')),
  "direction"               TEXT NOT NULL CHECK ("direction" IN ('OFFLINE_TO_PRODUCTION', 'PRODUCTION_TO_OFFLINE')),
  "status"                  TEXT NOT NULL DEFAULT 'ASSEMBLED' CHECK ("status" IN ('ASSEMBLED', 'EXPORTED', 'TRANSFERRED', 'RECEIVED', 'VALIDATED', 'ACCEPTED', 'REJECTED', 'PARTIAL', 'ABANDONED', 'IMPORTED', 'CONFIRMED')),
  "payload_hash"            TEXT NOT NULL,
  "entity_count"            INTEGER NOT NULL,
  "schema_version"          INTEGER NOT NULL DEFAULT 1,
  "signing_key_fingerprint" TEXT NOT NULL,
  "origin_actor_label"      TEXT,
  "snapshot_at"             TIMESTAMP(3),
  "assembled_at"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "exported_at"             TIMESTAMP(3),
  "transferred_at"          TIMESTAMP(3),
  "received_at"             TIMESTAMP(3),
  "validated_at"            TIMESTAMP(3),
  "accepted_at"             TIMESTAMP(3),
  "rejected_at"             TIMESTAMP(3),
  "abandoned_at"            TIMESTAMP(3),
  "imported_at"             TIMESTAMP(3),
  "confirmed_at"            TIMESTAMP(3),
  "submitted_by_id"         INTEGER REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "rejection_reason"        TEXT,
  "result_receipt"          JSONB,
  "result_receipt_hash"     TEXT,
  "package_path"            TEXT,
  "sealed"                  BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX "SyncPackage_status_idx" ON "SyncPackage"("status");
CREATE INDEX "SyncPackage_assembled_at_idx" ON "SyncPackage"("assembled_at");

CREATE TABLE "SyncCheckpoint" (
  "entity_type"    TEXT NOT NULL,
  "direction"      TEXT NOT NULL CHECK ("direction" IN ('INBOUND', 'OUTBOUND')),
  "last_synced_at" TIMESTAMP(3) NOT NULL,
  "last_synced_id" INTEGER NOT NULL DEFAULT 0,
  "manifest_id"    TEXT,
  "updated_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SyncCheckpoint_pkey" PRIMARY KEY ("entity_type", "direction")
);

CREATE TABLE "SyncDeletion" (
  "id"            SERIAL PRIMARY KEY,
  "entity_type"   TEXT NOT NULL,
  "production_id" INTEGER,
  "sync_ref"      TEXT,
  "entity_key"    JSONB,
  "deleted_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "SyncDeletion_deleted_at_id_idx" ON "SyncDeletion"("deleted_at", "id");
CREATE INDEX "SyncDeletion_entity_type_deleted_at_idx" ON "SyncDeletion"("entity_type", "deleted_at");

CREATE TABLE "SyncImportError" (
  "id"                SERIAL PRIMARY KEY,
  "kind"              TEXT NOT NULL CHECK ("kind" IN ('DEFERRED', 'IMPORT_FAILED', 'PROTECTED_REMOVAL')),
  "entity_type"       TEXT NOT NULL,
  "production_id"     INTEGER,
  "sync_ref"          TEXT,
  "entity_key"        JSONB,
  "record"            JSONB,
  "error_message"     TEXT NOT NULL,
  "attempt_count"     INTEGER NOT NULL DEFAULT 1,
  "import_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolved_at"       TIMESTAMP(3),
  "resolution"        TEXT,
  "manifest_id"       TEXT
);
CREATE INDEX "SyncImportError_entity_type_resolved_at_idx" ON "SyncImportError"("entity_type", "resolved_at");

CREATE TABLE "SyncRun" (
  "id"           SERIAL PRIMARY KEY,
  "kind"         TEXT NOT NULL,
  "direction"    TEXT,
  "manifest_id"  TEXT,
  "status"       TEXT NOT NULL DEFAULT 'RUNNING' CHECK ("status" IN ('RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED')),
  "started_at"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at"  TIMESTAMP(3),
  "actor_label"  TEXT,
  "counts"       JSONB,
  "error"        TEXT
);
CREATE INDEX "SyncRun_started_at_idx" ON "SyncRun"("started_at");

CREATE TABLE "SyncKey" (
  "id"              SERIAL PRIMARY KEY,
  "ownership"       TEXT NOT NULL CHECK ("ownership" IN ('SELF', 'PEER')),
  "environment"     TEXT NOT NULL CHECK ("environment" IN ('PRODUCTION', 'OFFLINE')),
  "purpose"         TEXT NOT NULL CHECK ("purpose" IN ('SIGNING', 'SEALING')),
  "algorithm"       TEXT NOT NULL CHECK ("algorithm" IN ('ed25519', 'x25519')),
  "public_key"      TEXT NOT NULL,
  "private_key_enc" TEXT,
  "fingerprint"     TEXT NOT NULL UNIQUE,
  "status"          TEXT NOT NULL DEFAULT 'ACTIVE' CHECK ("status" IN ('ACTIVE', 'RETIRED', 'REVOKED')),
  "label"           TEXT,
  "created_at"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "retired_at"      TIMESTAMP(3),
  "revoked_at"      TIMESTAMP(3),
  "revoked_reason"  TEXT,
  CONSTRAINT "SyncKey_private_only_for_self" CHECK (("ownership" = 'SELF') = ("private_key_enc" IS NOT NULL))
);
CREATE UNIQUE INDEX "SyncKey_one_active" ON "SyncKey"("ownership", "environment", "purpose") WHERE "status" = 'ACTIVE';

-- ── Hard-delete capture (§G.5): AFTER DELETE triggers write SyncDeletion rows. ──
-- They run in every environment (migrations are identical); offline rows are never exported.
CREATE OR REPLACE FUNCTION isokohub_record_deletion() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME IN ('Vendor', 'MenuItem', 'Category', 'Collection') THEN
    INSERT INTO "SyncDeletion" ("entity_type", "production_id", "sync_ref")
    VALUES (TG_TABLE_NAME, OLD."id", OLD."sync_ref"::text);
  ELSE
    INSERT INTO "SyncDeletion" ("entity_type", "production_id") VALUES (TG_TABLE_NAME, OLD."id");
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER "Vendor_record_deletion" AFTER DELETE ON "Vendor" FOR EACH ROW EXECUTE FUNCTION isokohub_record_deletion();
CREATE TRIGGER "MenuItem_record_deletion" AFTER DELETE ON "MenuItem" FOR EACH ROW EXECUTE FUNCTION isokohub_record_deletion();
CREATE TRIGGER "Category_record_deletion" AFTER DELETE ON "Category" FOR EACH ROW EXECUTE FUNCTION isokohub_record_deletion();
CREATE TRIGGER "Collection_record_deletion" AFTER DELETE ON "Collection" FOR EACH ROW EXECUTE FUNCTION isokohub_record_deletion();
CREATE TRIGGER "Order_record_deletion" AFTER DELETE ON "Order" FOR EACH ROW EXECUTE FUNCTION isokohub_record_deletion();
CREATE TRIGGER "Review_record_deletion" AFTER DELETE ON "Review" FOR EACH ROW EXECUTE FUNCTION isokohub_record_deletion();
CREATE TRIGGER "Promo_record_deletion" AFTER DELETE ON "Promo" FOR EACH ROW EXECUTE FUNCTION isokohub_record_deletion();
-- Favorite and User are captured BEFORE delete: the user/vendor rows must still be readable.
-- (A favorite removed by cascade from a deleted user is covered by that user's row.)
CREATE OR REPLACE FUNCTION isokohub_record_deletion_row(tbl TEXT, old_row JSONB) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF tbl = 'Favorite' THEN
    INSERT INTO "SyncDeletion" ("entity_type", "entity_key")
    SELECT 'Favorite', jsonb_build_object('user_ref', u."user_ref", 'vendor_sync_ref', v."sync_ref")
    FROM "User" u, "Vendor" v WHERE u."id" = (old_row->>'user_id')::int AND v."id" = (old_row->>'vendor_id')::int;
  ELSIF tbl = 'User' AND old_row->>'role' IN ('CUSTOMER', 'VENDOR') THEN
    INSERT INTO "SyncDeletion" ("entity_type", "entity_key") VALUES ('User', jsonb_build_object('user_ref', old_row->>'user_ref'));
  END IF;
END;
$$;
CREATE OR REPLACE FUNCTION isokohub_record_deletion_before() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  PERFORM isokohub_record_deletion_row(TG_TABLE_NAME, to_jsonb(OLD));
  RETURN OLD;
END;
$$;
CREATE TRIGGER "Favorite_record_deletion" BEFORE DELETE ON "Favorite" FOR EACH ROW EXECUTE FUNCTION isokohub_record_deletion_before();
CREATE TRIGGER "User_record_deletion" BEFORE DELETE ON "User" FOR EACH ROW EXECUTE FUNCTION isokohub_record_deletion_before();
