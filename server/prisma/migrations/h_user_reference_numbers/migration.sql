-- Unique eight-digit User Reference for every account (customers, vendors, candidates, admins
-- and the owner share one scope). Additive: no existing value changes except the new column.
--
--  * isokohub_new_user_ref() draws 48 bits from gen_random_uuid() (the server's strong random
--    source, not a sequence), maps them onto 10000000–99999999, and retries on a clash.
--    An advisory lock per candidate makes two concurrent sign-ups wait for each other before
--    the "is it free?" check; the unique index below is the final guarantee either way.
--  * Existing accounts are backfilled here, one row at a time, while this migration holds the
--    table lock from ADD COLUMN (no sign-up can run in between).
--  * The column then becomes NOT NULL with the function as its default, so every creation path
--    (registration, Google, admin appointment, seeds) gets a reference without app changes.
--  * A trigger refuses any later change: a reference is permanent.

-- CreateFunction
CREATE OR REPLACE FUNCTION isokohub_new_user_ref() RETURNS TEXT
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  candidate TEXT;
  attempt   INT := 0;
BEGIN
  LOOP
    attempt := attempt + 1;
    -- The first 12 hex digits of a v4 UUID are fully random (48 bits).
    candidate := (10000000 + (('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))::bit(48)::bigint % 90000000))::text;
    PERFORM pg_advisory_xact_lock(hashtextextended('isokohub_user_ref:' || candidate, 0));
    IF NOT EXISTS (SELECT 1 FROM "User" WHERE "user_ref" = candidate) THEN
      RETURN candidate;
    END IF;
    IF attempt >= 20 THEN
      RAISE EXCEPTION 'Could not allocate a unique user reference after % attempts', attempt;
    END IF;
  END LOOP;
END
$$;

-- AlterTable
ALTER TABLE "User" ADD COLUMN "user_ref" TEXT;

-- Backfill existing accounts (no advisory locks needed: ADD COLUMN holds an exclusive table lock).
DO $$
DECLARE
  r         RECORD;
  candidate TEXT;
  attempt   INT;
BEGIN
  FOR r IN SELECT id FROM "User" WHERE "user_ref" IS NULL ORDER BY id LOOP
    attempt := 0;
    LOOP
      attempt := attempt + 1;
      candidate := (10000000 + (('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))::bit(48)::bigint % 90000000))::text;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM "User" WHERE "user_ref" = candidate);
      IF attempt >= 20 THEN
        RAISE EXCEPTION 'Could not allocate a unique user reference for user %', r.id;
      END IF;
    END LOOP;
    UPDATE "User" SET "user_ref" = candidate WHERE id = r.id;
  END LOOP;
END
$$;

-- Default, NOT NULL, format check and uniqueness
ALTER TABLE "User" ALTER COLUMN "user_ref" SET DEFAULT isokohub_new_user_ref();
ALTER TABLE "User" ALTER COLUMN "user_ref" SET NOT NULL;
ALTER TABLE "User" ADD CONSTRAINT "User_user_ref_format" CHECK ("user_ref" ~ '^[1-9][0-9]{7}$');

-- CreateIndex
CREATE UNIQUE INDEX "User_user_ref_key" ON "User"("user_ref");

-- Immutability
CREATE OR REPLACE FUNCTION isokohub_user_ref_immutable() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."user_ref" IS DISTINCT FROM OLD."user_ref" THEN
    RAISE EXCEPTION 'A user reference number cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "User_user_ref_immutable"
  BEFORE UPDATE OF "user_ref" ON "User"
  FOR EACH ROW EXECUTE FUNCTION isokohub_user_ref_immutable();
