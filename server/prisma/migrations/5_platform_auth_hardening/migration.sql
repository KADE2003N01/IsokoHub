-- Stage A.1: Admin Portal security hardening.
-- Only ADDS things: one column (backfilled), two tables, one index, one foreign key,
-- two trigger functions and two triggers (row-level UPDATE/DELETE guard, statement-level
-- TRUNCATE guard) on "AuditLog". No existing column, row or constraint is changed or removed.

-- 1. Who acted, as text, so audit records keep their meaning after an account is deleted.
ALTER TABLE "AuditLog" ADD COLUMN "actor_label" TEXT;

-- Backfill existing rows from their (still existing) actor accounts. Must run before the
-- protection trigger below is created, because that trigger refuses later edits.
UPDATE "AuditLog" a SET "actor_label" = u."email" FROM "User" u WHERE a."actor_id" = u."id" AND a."actor_label" IS NULL;

-- 2. Two-factor state per platform account (replay, lockout, one-time enrolment PIN).
CREATE TABLE "PlatformAuthState" (
    "user_id" INTEGER NOT NULL,
    "last_totp_step" INTEGER,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "failed_window_started_at" TIMESTAMP(3),
    "locked_until" TIMESTAMP(3),
    "enrollment_pin_hash" TEXT,
    "enrollment_pin_expires_at" TIMESTAMP(3),
    "enrollment_pin_failures" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformAuthState_pkey" PRIMARY KEY ("user_id")
);

ALTER TABLE "PlatformAuthState" ADD CONSTRAINT "PlatformAuthState_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 3. Sign-in rate-limit counters shared by every API process (keys are SHA-256 hashes).
CREATE TABLE "AuthRateLimit" (
    "key" TEXT NOT NULL,
    "hits" INTEGER NOT NULL,
    "reset_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthRateLimit_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "AuthRateLimit_reset_at_idx" ON "AuthRateLimit"("reset_at");

-- 4. Audit records are append-only.
-- Refuses DELETE and TRUNCATE, and any UPDATE except the one PostgreSQL itself makes when
-- an actor's account is deleted (actor_id -> NULL, from the ON DELETE SET NULL foreign key).
-- Limits: a superuser, or the table owner (which is also the application's database user
-- on Neon), can still disable or drop these triggers, or restore from a branch/backup. They
-- stop mistakes and tampering through the application; they are not protection against
-- someone holding the database owner's credentials.
CREATE FUNCTION "audit_log_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'AuditLog is append-only: rows cannot be deleted';
  END IF;
  IF NEW."actor_id" IS NOT NULL
     OR (NEW."id", NEW."actor_label", NEW."actor_role", NEW."action", NEW."target_type", NEW."target_id",
         NEW."reason", NEW."details"::text, NEW."ip", NEW."created_at")
        IS DISTINCT FROM
        (OLD."id", OLD."actor_label", OLD."actor_role", OLD."action", OLD."target_type", OLD."target_id",
         OLD."reason", OLD."details"::text, OLD."ip", OLD."created_at") THEN
    RAISE EXCEPTION 'AuditLog is append-only: rows cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "AuditLog_append_only"
BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW EXECUTE FUNCTION "audit_log_append_only"();

CREATE FUNCTION "audit_log_no_truncate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only: it cannot be truncated';
END;
$$;

CREATE TRIGGER "AuditLog_no_truncate"
BEFORE TRUNCATE ON "AuditLog"
FOR EACH STATEMENT EXECUTE FUNCTION "audit_log_no_truncate"();
