-- Flexible scheduling: shops without fixed opening hours, pickup/delivery by arrangement, and a
-- customer-agreed collection/delivery appointment kept apart from the production period.
--
-- Backward compatible (additive):
--   * every existing shop keeps fixed hours and pickup slots (defaults true/true/false/false);
--   * every existing order is a PICKUP_SLOT order and keeps its pickup_time; no existing order
--     receives a schedule, estimate or appointment (all new columns stay NULL);
--   * Order.pickup_time becomes NULLable, but a CHECK keeps it required for PICKUP_SLOT orders.
-- Applied only through `prisma migrate deploy`. Rollback (only while no arranged order exists):
--   DROP TABLE "OrderScheduleEvent"; ALTER TABLE "Order" DROP CONSTRAINT "Order_schedule_shape";
--   ALTER TABLE "Order" DROP COLUMN "fulfilment", ... (the columns below);
--   ALTER TABLE "Order" ALTER COLUMN "pickup_time" SET NOT NULL;
--   ALTER TABLE "Vendor" DROP CONSTRAINT "Vendor_fulfilment_choice", DROP CONSTRAINT "Vendor_lead_days_range";
--   ALTER TABLE "Vendor" DROP COLUMN ... (including "lead_days");
--   DROP TYPE "ScheduleEventKind", "ScheduleStatus", "FulfilmentMethod";
--   and restore isokohub_offline_mirror_guard() from t_offline_capture.

CREATE TYPE "FulfilmentMethod" AS ENUM ('PICKUP_SLOT', 'PICKUP_ARRANGED', 'DELIVERY_ARRANGED');
CREATE TYPE "ScheduleStatus" AS ENUM ('REQUESTED', 'REVIEWING', 'PROPOSED', 'CONFIRMED', 'CANCELLED');
CREATE TYPE "ScheduleEventKind" AS ENUM ('REQUESTED', 'ESTIMATED', 'CONFIRMED', 'PROPOSED', 'CHANGED', 'ACCEPTED', 'DECLINED', 'CANCELLED');

ALTER TABLE "Vendor" ADD COLUMN     "delivery_arranged" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "fixed_hours" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "pickup_arranged" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "pickup_slots" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "lead_days" INTEGER;

-- Usual production time for arranged orders, in whole days (NULL = not set).
ALTER TABLE "Vendor" ADD CONSTRAINT "Vendor_lead_days_range"
  CHECK ("lead_days" IS NULL OR ("lead_days" >= 0 AND "lead_days" <= 365)) NOT VALID;
ALTER TABLE "Vendor" VALIDATE CONSTRAINT "Vendor_lead_days_range";

-- A shop always offers at least one way to receive an order.
ALTER TABLE "Vendor" ADD CONSTRAINT "Vendor_fulfilment_choice"
  CHECK ("pickup_slots" OR "pickup_arranged" OR "delivery_arranged") NOT VALID;
ALTER TABLE "Vendor" VALIDATE CONSTRAINT "Vendor_fulfilment_choice";

ALTER TABLE "Order" ADD COLUMN     "appointment_for" TIMESTAMP(3),
ADD COLUMN     "delivery_address" TEXT,
ADD COLUMN     "fulfilment" "FulfilmentMethod" NOT NULL DEFAULT 'PICKUP_SLOT',
ADD COLUMN     "production_from" TIMESTAMP(3),
ADD COLUMN     "production_to" TIMESTAMP(3),
ADD COLUMN     "proposal_by" "Role",
ADD COLUMN     "proposal_for" TIMESTAMP(3),
ADD COLUMN     "ready_by" TIMESTAMP(3),
ADD COLUMN     "requested_for" TIMESTAMP(3),
ADD COLUMN     "schedule_note" TEXT,
ADD COLUMN     "schedule_status" "ScheduleStatus",
ADD COLUMN     "schedule_version" INTEGER NOT NULL DEFAULT 0,
ALTER COLUMN "pickup_time" DROP NOT NULL;

-- Slot orders always have a slot; arranged orders always carry a schedule and the original request.
ALTER TABLE "Order" ADD CONSTRAINT "Order_schedule_shape" CHECK (
  ("fulfilment" = 'PICKUP_SLOT' AND "pickup_time" IS NOT NULL AND "schedule_status" IS NULL)
  OR ("fulfilment" <> 'PICKUP_SLOT' AND "schedule_status" IS NOT NULL AND "requested_for" IS NOT NULL)
) NOT VALID;
ALTER TABLE "Order" VALIDATE CONSTRAINT "Order_schedule_shape";

CREATE TABLE "OrderScheduleEvent" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "kind" "ScheduleEventKind" NOT NULL,
    "status_after" "ScheduleStatus" NOT NULL,
    "for_at" TIMESTAMP(3),
    "production_from" TIMESTAMP(3),
    "production_to" TIMESTAMP(3),
    "ready_by" TIMESTAMP(3),
    "reason" TEXT,
    "actor_id" INTEGER,
    "actor_role" "Role",
    "actor_label" TEXT,
    "environment" TEXT NOT NULL,
    "notice_status" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderScheduleEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OrderScheduleEvent_order_id_id_idx" ON "OrderScheduleEvent"("order_id", "id");
ALTER TABLE "OrderScheduleEvent" ADD CONSTRAINT "OrderScheduleEvent_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- History is append-only: once written, only the notification outcome may be filled in.
-- (Rows still go when their order is deleted, and the offline importer re-copies them.)
CREATE OR REPLACE FUNCTION isokohub_schedule_event_immutable() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'notice_status') IS DISTINCT FROM (to_jsonb(OLD) - 'notice_status') THEN
    RAISE EXCEPTION 'ISOKOHUB_SCHEDULE_HISTORY_IMMUTABLE: scheduling history cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "OrderScheduleEvent_immutable" BEFORE UPDATE ON "OrderScheduleEvent" FOR EACH ROW EXECUTE FUNCTION isokohub_schedule_event_immutable();

-- Offline workspace: scheduling history is a Production record, read-only like orders.
-- (Same function as t_offline_capture, plus the OrderScheduleEvent branch.)
CREATE OR REPLACE FUNCTION isokohub_offline_mirror_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  r RECORD;
  mirrored BOOLEAN := false;
BEGIN
  IF NOT isokohub_is_offline_workspace() OR isokohub_is_sync_import() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  r := COALESCE(OLD, NEW);
  IF TG_TABLE_NAME IN ('Vendor', 'MenuItem', 'Category', 'Collection') THEN
    -- A mirror is a row the importer wrote. Rows that existed before the first synchronization
    -- (sync_source NULL, not yet classified by sync:full:prepare) are not mirrors.
    mirrored := TG_OP <> 'INSERT' AND OLD."sync_source" = 'PRODUCTION';
  ELSIF TG_TABLE_NAME = 'Order' THEN
    mirrored := true; -- orders are read-only offline: no creation or modification
  ELSIF TG_TABLE_NAME IN ('Review', 'Promo') THEN
    mirrored := TG_OP <> 'INSERT' AND OLD."production_id" IS NOT NULL;
  ELSIF TG_TABLE_NAME = 'User' THEN
    mirrored := TG_OP <> 'INSERT' AND OLD."sync_source" = 'PRODUCTION_MIRROR';
  ELSIF TG_TABLE_NAME = 'CollectionItem' THEN
    SELECT c."sync_source" = 'PRODUCTION' INTO mirrored FROM "Collection" c WHERE c."id" = r."collection_id";
  ELSIF TG_TABLE_NAME IN ('OrderItem', 'OrderScheduleEvent') THEN
    mirrored := true;
  ELSIF TG_TABLE_NAME = 'ReviewPhoto' THEN
    SELECT rv."production_id" IS NOT NULL INTO mirrored FROM "Review" rv WHERE rv."id" = r."review_id";
  END IF;
  IF COALESCE(mirrored, false) THEN
    RAISE EXCEPTION 'ISOKOHUB_MIRROR_READ_ONLY: % is a Production record; offline it is read-only', TG_TABLE_NAME
      USING HINT = 'Use the local overlay for vendors; other Production records change only through synchronization.';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER "OrderScheduleEvent_offline_mirror_guard" BEFORE INSERT OR UPDATE OR DELETE ON "OrderScheduleEvent" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
