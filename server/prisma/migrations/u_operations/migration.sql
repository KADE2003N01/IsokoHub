-- Operations: offline image availability, key retention, and indexes for monitoring queries.
-- Applied only through `prisma migrate deploy` (never `migrate dev`). Additive; rollback =
-- DROP TABLE "MirroredFile"; DROP TRIGGER sync_key_no_delete ON "SyncKey"; DROP the indexes.

-- Production images copied into the offline workspace (P -> O). The mirror row points at the
-- local copy; this table keeps the ORIGINAL Production reference and the file's identity.
CREATE TABLE "MirroredFile" (
  "id"           SERIAL PRIMARY KEY,
  "original_url" TEXT NOT NULL,
  "stored_name"  TEXT NOT NULL,
  "sha256"       TEXT NOT NULL CHECK ("sha256" ~ '^[a-f0-9]{64}$'),
  "size_bytes"   INTEGER NOT NULL CHECK ("size_bytes" > 0),
  "mime_type"    TEXT NOT NULL CHECK ("mime_type" IN ('image/jpeg', 'image/png', 'image/webp')),
  "entity_type"  TEXT NOT NULL CHECK ("entity_type" IN ('Vendor', 'MenuItem', 'Collection')),
  "entity_ref"   UUID NOT NULL,
  "field"        TEXT NOT NULL CHECK ("field" IN ('image_url', 'cover_url')),
  "manifest_id"  TEXT,
  "imported_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "MirroredFile_original_url_key" ON "MirroredFile" ("original_url");
CREATE UNIQUE INDEX "MirroredFile_stored_name_key" ON "MirroredFile" ("stored_name");
CREATE INDEX "MirroredFile_entity_ref_idx" ON "MirroredFile" ("entity_ref");

-- Sync keys are history: a key is revoked or retired, never deleted (packages and audit rows
-- name it by fingerprint).
CREATE OR REPLACE FUNCTION isokohub_sync_key_no_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ISOKOHUB_SYNC_KEY_RETAINED: synchronization keys are revoked, never deleted';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER sync_key_no_delete BEFORE DELETE ON "SyncKey" FOR EACH ROW EXECUTE FUNCTION isokohub_sync_key_no_delete();
CREATE TRIGGER sync_key_no_truncate BEFORE TRUNCATE ON "SyncKey" FOR EACH STATEMENT EXECUTE FUNCTION isokohub_sync_key_no_delete();

-- Monitoring and investigation lookups (bounded by time window and subject).
CREATE INDEX "AuditLog_action_created_at_idx" ON "AuditLog" ("action", "created_at");
CREATE INDEX "AuditLog_target_type_target_id_idx" ON "AuditLog" ("target_type", "target_id");
CREATE INDEX "Review_created_at_idx" ON "Review" ("created_at");
