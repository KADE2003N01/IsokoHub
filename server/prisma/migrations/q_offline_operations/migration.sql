-- q_offline_operations — Stage 0 §D, plus storage management and backups (directive §G),
-- implemented 2026-12-14. New tables only. Rollback: drop the tables.

CREATE TABLE "OfflineSession" (
  "id"                  SERIAL PRIMARY KEY,
  "started_at"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ended_at"            TIMESTAMP(3),
  "operator_id"         INTEGER REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "operator_label"      TEXT,
  "sync_state_at_start" JSONB,
  "sync_state_at_end"   JSONB,
  "notes"               TEXT
);
CREATE INDEX "OfflineSession_started_at_idx" ON "OfflineSession"("started_at");

-- Storage quotas per managed area (bytes). Absent row = no quota configured.
CREATE TABLE "StorageQuota" (
  "area"            TEXT PRIMARY KEY CHECK ("area" IN ('PUBLIC_UPLOADS', 'PRIVATE_DOCUMENTS', 'SYNC_PACKAGES', 'BACKUPS', 'RUNTIME')),
  "limit_bytes"     BIGINT NOT NULL CHECK ("limit_bytes" > 0),
  "warn_percent"    INTEGER NOT NULL DEFAULT 80 CHECK ("warn_percent" BETWEEN 1 AND 100),
  "retention_days"  INTEGER CHECK ("retention_days" IS NULL OR "retention_days" >= 1),
  "updated_at"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_by_label" TEXT
);

-- Every backup the platform knows about. Files live under server/storage/backups.
CREATE TABLE "BackupRecord" (
  "id"               SERIAL PRIMARY KEY,
  "file_name"        TEXT NOT NULL UNIQUE,
  "kind"             TEXT NOT NULL CHECK ("kind" IN ('MANUAL', 'SAFETY', 'SCHEDULED')),
  "reason"           TEXT,
  "environment"      TEXT NOT NULL,
  "database_name"    TEXT NOT NULL,
  "server_version"   TEXT,
  "latest_migration" TEXT,
  "size_bytes"       BIGINT NOT NULL,
  "sha256"           TEXT NOT NULL,
  "status"           TEXT NOT NULL DEFAULT 'CREATED' CHECK ("status" IN ('CREATED', 'VERIFIED', 'FAILED_VERIFICATION', 'MISSING', 'DELETED')),
  "protected"        BOOLEAN NOT NULL DEFAULT false,
  "created_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "verified_at"      TIMESTAMP(3),
  "deleted_at"       TIMESTAMP(3),
  "created_by_label" TEXT
);
CREATE INDEX "BackupRecord_created_at_idx" ON "BackupRecord"("created_at");
