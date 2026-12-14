-- o_sync_foundations — Stage 0 §D (validation report), implemented 2026-12-14.
-- Stable cross-environment identity, change tracking, the approved VendorLocalOverlay (D-1),
-- and environment attribution on AuditLog. Additive only: no column, row or constraint that
-- exists today is removed or renamed.
--
-- Decisions applied (recorded in validation report §F.3):
--   D-3  (a)+(b)+(c)+(d): updated_at + trigger on Vendor, MenuItem, Review, Promo, User;
--        a trigger alongside Prisma's @updatedAt on Category, Order, Collection;
--        parent-touch triggers for OrderItem -> Order and ReviewPhoto -> Review.
--   D-11 (c): existing AuditLog rows are marked 'UNKNOWN' (an honest marker for history).
--        New rows are written by the application with the classified environment.
--
-- Rollback (manual, reverse order): drop the triggers and functions created here, drop
-- "VendorLocalOverlay", drop the added columns and indexes, and restore
-- "audit_log_append_only" from migration 5_platform_auth_hardening. Existing data is untouched.

-- ── Shared trigger functions ──
CREATE OR REPLACE FUNCTION isokohub_set_updated_at() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW."updated_at" = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION isokohub_sync_ref_immutable() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."sync_ref" IS DISTINCT FROM OLD."sync_ref" THEN
    RAISE EXCEPTION '%.sync_ref is immutable', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

-- ── Category A (submitted) entities: sync_ref, is_local_only, sync_source ──
-- gen_random_uuid() as a volatile default gives every existing row its own value.
ALTER TABLE "Vendor"
  ADD COLUMN "sync_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN "is_local_only" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "production_id" INTEGER,
  ADD COLUMN "sync_source" TEXT,
  ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "Vendor" SET "updated_at" = "created_at";

ALTER TABLE "MenuItem"
  ADD COLUMN "sync_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN "is_local_only" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "production_id" INTEGER,
  ADD COLUMN "sync_source" TEXT,
  ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "MenuItem" SET "updated_at" = "created_at";

ALTER TABLE "Category"
  ADD COLUMN "sync_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN "is_local_only" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "sync_source" TEXT;

ALTER TABLE "Collection"
  ADD COLUMN "sync_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN "is_local_only" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "sync_source" TEXT;

CREATE UNIQUE INDEX "Vendor_sync_ref_key" ON "Vendor"("sync_ref");
CREATE UNIQUE INDEX "Vendor_production_id_key" ON "Vendor"("production_id");
CREATE UNIQUE INDEX "MenuItem_sync_ref_key" ON "MenuItem"("sync_ref");
CREATE UNIQUE INDEX "MenuItem_production_id_key" ON "MenuItem"("production_id");
CREATE UNIQUE INDEX "Category_sync_ref_key" ON "Category"("sync_ref");
CREATE UNIQUE INDEX "Collection_sync_ref_key" ON "Collection"("sync_ref");

CREATE TRIGGER "Vendor_sync_ref_immutable" BEFORE UPDATE OF "sync_ref" ON "Vendor" FOR EACH ROW EXECUTE FUNCTION isokohub_sync_ref_immutable();
CREATE TRIGGER "MenuItem_sync_ref_immutable" BEFORE UPDATE OF "sync_ref" ON "MenuItem" FOR EACH ROW EXECUTE FUNCTION isokohub_sync_ref_immutable();
CREATE TRIGGER "Category_sync_ref_immutable" BEFORE UPDATE OF "sync_ref" ON "Category" FOR EACH ROW EXECUTE FUNCTION isokohub_sync_ref_immutable();
CREATE TRIGGER "Collection_sync_ref_immutable" BEFORE UPDATE OF "sync_ref" ON "Collection" FOR EACH ROW EXECUTE FUNCTION isokohub_sync_ref_immutable();

-- ── Category B (mirrored-only) entities: production_id, sync_source ──
ALTER TABLE "Order" ADD COLUMN "production_id" INTEGER, ADD COLUMN "sync_source" TEXT;
ALTER TABLE "Review"
  ADD COLUMN "production_id" INTEGER,
  ADD COLUMN "sync_source" TEXT,
  ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "Review" SET "updated_at" = "created_at";
ALTER TABLE "Promo"
  ADD COLUMN "production_id" INTEGER,
  ADD COLUMN "sync_source" TEXT,
  ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "Promo" SET "updated_at" = "created_at";
CREATE UNIQUE INDEX "Order_production_id_key" ON "Order"("production_id");
CREATE UNIQUE INDEX "Review_production_id_key" ON "Review"("production_id");
CREATE UNIQUE INDEX "Promo_production_id_key" ON "Promo"("production_id");

-- ── User change tracking (identity stays user_ref) ──
ALTER TABLE "User" ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "User" SET "updated_at" = "created_at";

-- ── Cursor indexes (updated_at, id) ──
CREATE INDEX "Vendor_updated_at_id_idx" ON "Vendor"("updated_at", "id");
CREATE INDEX "MenuItem_updated_at_id_idx" ON "MenuItem"("updated_at", "id");
CREATE INDEX "Category_updated_at_id_idx" ON "Category"("updated_at", "id");
CREATE INDEX "Collection_updated_at_id_idx" ON "Collection"("updated_at", "id");
CREATE INDEX "Order_updated_at_id_idx" ON "Order"("updated_at", "id");
CREATE INDEX "Review_updated_at_id_idx" ON "Review"("updated_at", "id");
CREATE INDEX "Promo_updated_at_id_idx" ON "Promo"("updated_at", "id");
CREATE INDEX "User_updated_at_id_idx" ON "User"("updated_at", "id");

-- ── updated_at triggers (D-3) ──
CREATE TRIGGER "Vendor_updated_at" BEFORE UPDATE ON "Vendor" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION isokohub_set_updated_at();
CREATE TRIGGER "MenuItem_updated_at" BEFORE UPDATE ON "MenuItem" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION isokohub_set_updated_at();
CREATE TRIGGER "Category_updated_at" BEFORE UPDATE ON "Category" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION isokohub_set_updated_at();
CREATE TRIGGER "Collection_updated_at" BEFORE UPDATE ON "Collection" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION isokohub_set_updated_at();
CREATE TRIGGER "Order_updated_at" BEFORE UPDATE ON "Order" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION isokohub_set_updated_at();
CREATE TRIGGER "Review_updated_at" BEFORE UPDATE ON "Review" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION isokohub_set_updated_at();
CREATE TRIGGER "Promo_updated_at" BEFORE UPDATE ON "Promo" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION isokohub_set_updated_at();
CREATE TRIGGER "User_updated_at" BEFORE UPDATE ON "User" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION isokohub_set_updated_at();

-- Parent touch: a change to an order line or a review photo advances its parent's cursor.
CREATE OR REPLACE FUNCTION isokohub_touch_parent_order() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Order" SET "updated_at" = CURRENT_TIMESTAMP WHERE "id" = COALESCE(NEW."order_id", OLD."order_id");
  RETURN NULL;
END;
$$;
CREATE OR REPLACE FUNCTION isokohub_touch_parent_review() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Review" SET "updated_at" = CURRENT_TIMESTAMP WHERE "id" = COALESCE(NEW."review_id", OLD."review_id");
  RETURN NULL;
END;
$$;
CREATE TRIGGER "OrderItem_touch_order" AFTER INSERT OR UPDATE OR DELETE ON "OrderItem" FOR EACH ROW EXECUTE FUNCTION isokohub_touch_parent_order();
CREATE TRIGGER "ReviewPhoto_touch_review" AFTER INSERT OR UPDATE OR DELETE ON "ReviewPhoto" FOR EACH ROW EXECUTE FUNCTION isokohub_touch_parent_review();

-- ── VendorLocalOverlay (D-1, approved 2026-12-14; columns per §B.2) ──
-- Never synchronized; protected data (§G.6). Timestamps use TIMESTAMP(3) like every other
-- table in this schema (Prisma DateTime), not TIMESTAMPTZ as sketched in §D.
CREATE TABLE "VendorLocalOverlay" (
  "vendor_id"             INTEGER NOT NULL,
  "suspended_at"          TIMESTAMP(3),
  "suspended_reason"      TEXT,
  "suspended_by_id"       INTEGER,
  "suspended_by_label"    TEXT,
  "note"                  TEXT,
  "note_updated_at"       TIMESTAMP(3),
  "note_updated_by_id"    INTEGER,
  "note_updated_by_label" TEXT,
  "created_at"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VendorLocalOverlay_pkey" PRIMARY KEY ("vendor_id"),
  CONSTRAINT "VendorLocalOverlay_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "VendorLocalOverlay_suspended_by_id_fkey" FOREIGN KEY ("suspended_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "VendorLocalOverlay_note_updated_by_id_fkey" FOREIGN KEY ("note_updated_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE TRIGGER "VendorLocalOverlay_updated_at" BEFORE UPDATE ON "VendorLocalOverlay" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION isokohub_set_updated_at();

-- ── AuditLog environment attribution (D-11 option c) ──
-- A constant default is stored as metadata: existing rows are not rewritten and the
-- append-only trigger does not fire.
ALTER TABLE "AuditLog" ADD COLUMN "environment" TEXT NOT NULL DEFAULT 'UNKNOWN';
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_environment_check"
  CHECK ("environment" IN ('PRODUCTION', 'OFFLINE', 'TESTING', 'DEVELOPMENT', 'UNKNOWN'));
CREATE INDEX "AuditLog_environment_idx" ON "AuditLog"("environment");

-- The append-only rule now also covers "environment".
CREATE OR REPLACE FUNCTION "audit_log_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'AuditLog is append-only: rows cannot be deleted';
  END IF;
  IF NEW."actor_id" IS NOT NULL
     OR (NEW."id", NEW."actor_label", NEW."actor_role", NEW."action", NEW."target_type", NEW."target_id",
         NEW."reason", NEW."details"::text, NEW."ip", NEW."created_at", NEW."environment")
        IS DISTINCT FROM
        (OLD."id", OLD."actor_label", OLD."actor_role", OLD."action", OLD."target_type", OLD."target_id",
         OLD."reason", OLD."details"::text, OLD."ip", OLD."created_at", OLD."environment") THEN
    RAISE EXCEPTION 'AuditLog is append-only: rows cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
