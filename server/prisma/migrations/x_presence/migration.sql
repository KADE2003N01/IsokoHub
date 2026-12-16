-- Presence: online status and last seen for every role.
-- Applied only through `prisma migrate deploy` (never `migrate dev`). Additive: no existing table
-- or column changes. Rollback: x_presence/rollback.sql (run by hand, only with approval).
--
-- UserPresence   one row per account: last time it was seen online. Presence cleanup never
--                deletes it; it goes only with the User row (cascade) or is cleared by erasure.
-- PresenceDevice one row per signed-in device and channel; ended rows are deleted after 24 h.
-- Neither table is captured for offline synchronization. Times are UTC, written by the app with
-- the database clock.

CREATE TYPE "PresenceChannel" AS ENUM ('MARKETPLACE', 'PLATFORM');

CREATE TABLE "UserPresence" (
  "user_id"      INTEGER NOT NULL,
  "last_seen_at" TIMESTAMP(3) NOT NULL,
  "updated_at"   TIMESTAMP(3) NOT NULL,
  CONSTRAINT "UserPresence_pkey" PRIMARY KEY ("user_id"),
  CONSTRAINT "UserPresence_user_id_fkey" FOREIGN KEY ("user_id")
    REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
) WITH (fillfactor = 80);

CREATE TABLE "PresenceDevice" (
  "id"                 SERIAL NOT NULL,
  "user_id"            INTEGER NOT NULL,
  "device_hash"        CHAR(64) NOT NULL,
  "channel"            "PresenceChannel" NOT NULL,
  "token_version"      INTEGER NOT NULL,
  "session_expires_at" TIMESTAMP(3) NOT NULL,
  "first_beat_at"      TIMESTAMP(3) NOT NULL,
  "last_beat_at"       TIMESTAMP(3) NOT NULL,
  "ended_at"           TIMESTAMP(3),
  "end_reason"         TEXT,
  CONSTRAINT "PresenceDevice_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PresenceDevice_user_id_fkey" FOREIGN KEY ("user_id")
    REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PresenceDevice_device_hash_format" CHECK ("device_hash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "PresenceDevice_token_version_range" CHECK ("token_version" >= 0),
  CONSTRAINT "PresenceDevice_beat_order" CHECK ("last_beat_at" >= "first_beat_at"),
  CONSTRAINT "PresenceDevice_end_pair" CHECK (("ended_at" IS NULL) = ("end_reason" IS NULL)),
  CONSTRAINT "PresenceDevice_end_reason" CHECK ("end_reason" IS NULL OR "end_reason" IN
    ('LOGOUT', 'TIMEOUT', 'REVOKED', 'EXPIRED', 'SUSPENDED', 'REPLACED'))
) WITH (fillfactor = 70);

-- One row per account and device. Deliberately no index on last_beat_at: heartbeat updates stay
-- HOT (in-page, no index churn); the cleanup job scans a small table.
CREATE UNIQUE INDEX "PresenceDevice_user_id_device_hash_key" ON "PresenceDevice" ("user_id", "device_hash");
