-- t_offline_capture — outbox capture and mirror protection in the database (validation report
-- §G.9, Correction 7, decisions D-7 b, D-12 b), implemented 2026-12-14.
--
-- Why triggers: every write path (services, routes, raw SQL) is covered in the SAME transaction,
-- so no path can change a submitted entity without an outbox entry (§G.9 rule 1).
--
-- Session settings (all transaction- or connection-local, never stored):
--   isokohub.workspace   = 'OFFLINE'   set on every connection by the offline API/CLI
--                                      (src/config/env.js); absent on Production
--   isokohub.sync_import = 'on'        set by the import engine inside its transactions only
--   isokohub.actor_role / actor_label / actor_id   who is acting (src/sync/actorContext.js)
--
-- Rules:
--   1. Offline, a new Vendor / MenuItem / Category / Collection is local-only.
--   2. Any change to a local-only row writes a SyncOutbox entry (INSERT / UPDATE / DELETE) with
--      the submission projection (same fields as SUBMIT_FIELDS in src/sync/entities.js).
--      CollectionItem changes are captured as an UPDATE of the parent Collection.
--      Mirrors (is_local_only = false) are never captured: the importer cannot loop.
--   3. Offline, mirrored rows are read-only outside the importer (D-7 b): Vendor, MenuItem,
--      Category, Collection (+items) written by the importer (sync_source = 'PRODUCTION'),
--      mirrored Review (+photos) and Promo, accounts with sync_source = 'PRODUCTION_MIRROR',
--      and every Order (+items): offline orders are never created or modified. Local decisions on mirrored vendors use the
--      VendorLocalOverlay table instead.
--   4. A local-only vendor whose submission reached Production cannot be deleted (D-12 b).
-- Rollback: drop the triggers and functions created here.

CREATE OR REPLACE FUNCTION isokohub_is_offline_workspace() RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('isokohub.workspace', true), '') = 'OFFLINE'
$$;
CREATE OR REPLACE FUNCTION isokohub_is_sync_import() RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('isokohub.sync_import', true), '') = 'on'
$$;
CREATE OR REPLACE FUNCTION isokohub_iso(ts TIMESTAMP) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN ts IS NULL THEN NULL ELSE to_char(ts, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END
$$;

-- ── Rule 1: offline creations are local-only ──
CREATE OR REPLACE FUNCTION isokohub_offline_new_is_local() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF isokohub_is_offline_workspace() AND NOT isokohub_is_sync_import() THEN
    NEW."is_local_only" := true;
    NEW."sync_source" := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "Vendor_offline_new_is_local" BEFORE INSERT ON "Vendor" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_new_is_local();
CREATE TRIGGER "MenuItem_offline_new_is_local" BEFORE INSERT ON "MenuItem" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_new_is_local();
CREATE TRIGGER "Category_offline_new_is_local" BEFORE INSERT ON "Category" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_new_is_local();
CREATE TRIGGER "Collection_offline_new_is_local" BEFORE INSERT ON "Collection" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_new_is_local();

-- ── Rule 2: capture ──
CREATE OR REPLACE FUNCTION isokohub_submission_payload(entity TEXT, row_id INTEGER) RETURNS JSONB LANGUAGE plpgsql STABLE AS $$
DECLARE result JSONB;
BEGIN
  IF entity = 'Vendor' THEN
    SELECT jsonb_build_object('sync_ref', v."sync_ref"::text, 'owner_user_ref', u."user_ref", 'shop_name', v."shop_name", 'description', v."description", 'cuisine', v."cuisine", 'location', v."location", 'phone', v."phone", 'opens_at', v."opens_at", 'closes_at', v."closes_at", 'prep_minutes', v."prep_minutes", 'slot_capacity', v."slot_capacity", 'image_url', v."image_url", 'cover_url', v."cover_url", 'updated_at', isokohub_iso(v."updated_at"))
      INTO result FROM "Vendor" v JOIN "User" u ON u."id" = v."user_id" WHERE v."id" = row_id;
  ELSIF entity = 'MenuItem' THEN
    SELECT jsonb_build_object('sync_ref', m."sync_ref"::text, 'vendor_sync_ref', v."sync_ref"::text, 'name', m."name", 'description', m."description", 'price', m."price", 'category', m."category", 'kind', m."kind"::text, 'image_url', m."image_url", 'is_available', m."is_available", 'is_archived', m."is_archived", 'removed_at', isokohub_iso(m."removed_at"), 'removed_reason', m."removed_reason", 'updated_at', isokohub_iso(m."updated_at"))
      INTO result FROM "MenuItem" m JOIN "Vendor" v ON v."id" = m."vendor_id" WHERE m."id" = row_id;
  ELSIF entity = 'Category' THEN
    SELECT jsonb_build_object('sync_ref', c."sync_ref"::text, 'name', c."name", 'slug', c."slug", 'description', c."description", 'is_active', c."is_active", 'sort_order', c."sort_order", 'updated_at', isokohub_iso(c."updated_at"))
      INTO result FROM "Category" c WHERE c."id" = row_id;
  ELSIF entity = 'Collection' THEN
    SELECT jsonb_build_object('sync_ref', c."sync_ref"::text, 'title', c."title", 'slug', c."slug", 'description', c."description", 'cover_url', c."cover_url", 'show_on_home', c."show_on_home", 'home_position', c."home_position", 'updated_at', isokohub_iso(c."updated_at"),
        'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('menu_item_sync_ref', m."sync_ref"::text, 'position', ci."position") ORDER BY ci."position", ci."id")
                           FROM "CollectionItem" ci JOIN "MenuItem" m ON m."id" = ci."menu_item_id" WHERE ci."collection_id" = c."id"), '[]'::jsonb))
      INTO result FROM "Collection" c WHERE c."id" = row_id;
  END IF;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION isokohub_outbox_write(entity TEXT, row_id INTEGER, ref UUID, op TEXT, payload JSONB, row_updated_at TIMESTAMP) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  existing_id INTEGER;
  actor_id_text TEXT := NULLIF(current_setting('isokohub.actor_id', true), '');
BEGIN
  -- Several statements on one row in one transaction collapse into one entry (latest state).
  SELECT "id" INTO existing_id FROM "SyncOutbox"
   WHERE "sync_ref" = ref AND "status" = 'PENDING' AND "captured_at" = CURRENT_TIMESTAMP AND "operation" <> 'DELETE'
   ORDER BY "id" DESC LIMIT 1;
  IF existing_id IS NOT NULL AND op <> 'DELETE' THEN
    UPDATE "SyncOutbox" SET "payload" = payload, "entity_updated_at" = row_updated_at WHERE "id" = existing_id;
    RETURN;
  END IF;
  INSERT INTO "SyncOutbox" ("entity_type", "entity_id", "sync_ref", "operation", "payload", "actor_id", "actor_role", "actor_label", "entity_updated_at")
  VALUES (entity, row_id, ref, op, payload,
          CASE WHEN actor_id_text ~ '^[0-9]+$' AND EXISTS (SELECT 1 FROM "User" WHERE "id" = actor_id_text::int) THEN actor_id_text::int ELSE NULL END,
          COALESCE(NULLIF(current_setting('isokohub.actor_role', true), ''), 'UNATTRIBUTED'),
          NULLIF(current_setting('isokohub.actor_label', true), ''),
          row_updated_at);
END;
$$;

CREATE OR REPLACE FUNCTION isokohub_capture_change() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF isokohub_is_sync_import() THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."is_local_only" THEN
      PERFORM isokohub_outbox_write(TG_TABLE_NAME, OLD."id", OLD."sync_ref", 'DELETE', NULL, NULL);
    END IF;
    RETURN NULL;
  END IF;
  IF NEW."is_local_only" THEN
    PERFORM isokohub_outbox_write(TG_TABLE_NAME, NEW."id", NEW."sync_ref", CASE WHEN TG_OP = 'INSERT' THEN 'INSERT' ELSE 'UPDATE' END,
                                  isokohub_submission_payload(TG_TABLE_NAME, NEW."id"), NEW."updated_at");
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER "Vendor_capture" AFTER INSERT OR UPDATE OR DELETE ON "Vendor" FOR EACH ROW EXECUTE FUNCTION isokohub_capture_change();
CREATE TRIGGER "MenuItem_capture" AFTER INSERT OR UPDATE OR DELETE ON "MenuItem" FOR EACH ROW EXECUTE FUNCTION isokohub_capture_change();
CREATE TRIGGER "Category_capture" AFTER INSERT OR UPDATE OR DELETE ON "Category" FOR EACH ROW EXECUTE FUNCTION isokohub_capture_change();
CREATE TRIGGER "Collection_capture" AFTER INSERT OR UPDATE OR DELETE ON "Collection" FOR EACH ROW EXECUTE FUNCTION isokohub_capture_change();

CREATE OR REPLACE FUNCTION isokohub_capture_collection_item() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE c RECORD;
BEGIN
  IF isokohub_is_sync_import() THEN RETURN NULL; END IF;
  SELECT "id", "sync_ref", "is_local_only", "updated_at" INTO c FROM "Collection" WHERE "id" = COALESCE(NEW."collection_id", OLD."collection_id");
  IF FOUND AND c."is_local_only" THEN
    PERFORM isokohub_outbox_write('Collection', c."id", c."sync_ref", 'UPDATE', isokohub_submission_payload('Collection', c."id"), c."updated_at");
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER "CollectionItem_capture" AFTER INSERT OR UPDATE OR DELETE ON "CollectionItem" FOR EACH ROW EXECUTE FUNCTION isokohub_capture_collection_item();

-- ── Rule 3: mirrors are read-only offline outside the importer (D-7 b; orders read-only) ──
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
  ELSIF TG_TABLE_NAME = 'OrderItem' THEN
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
CREATE TRIGGER "Vendor_offline_mirror_guard" BEFORE UPDATE OR DELETE ON "Vendor" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
CREATE TRIGGER "MenuItem_offline_mirror_guard" BEFORE UPDATE OR DELETE ON "MenuItem" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
CREATE TRIGGER "Category_offline_mirror_guard" BEFORE UPDATE OR DELETE ON "Category" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
CREATE TRIGGER "Collection_offline_mirror_guard" BEFORE UPDATE OR DELETE ON "Collection" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
CREATE TRIGGER "CollectionItem_offline_mirror_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CollectionItem" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
CREATE TRIGGER "Order_offline_mirror_guard" BEFORE INSERT OR UPDATE OR DELETE ON "Order" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
CREATE TRIGGER "OrderItem_offline_mirror_guard" BEFORE INSERT OR UPDATE OR DELETE ON "OrderItem" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
CREATE TRIGGER "Review_offline_mirror_guard" BEFORE UPDATE OR DELETE ON "Review" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
CREATE TRIGGER "ReviewPhoto_offline_mirror_guard" BEFORE INSERT OR UPDATE OR DELETE ON "ReviewPhoto" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
CREATE TRIGGER "Promo_offline_mirror_guard" BEFORE UPDATE OR DELETE ON "Promo" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();
CREATE TRIGGER "User_offline_mirror_guard" BEFORE UPDATE OR DELETE ON "User" FOR EACH ROW EXECUTE FUNCTION isokohub_offline_mirror_guard();

-- ── Rule 4: a submitted local vendor is never deleted (D-12 b): suspend it instead ──
CREATE OR REPLACE FUNCTION isokohub_submitted_vendor_guard() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF isokohub_is_sync_import() THEN RETURN OLD; END IF;
  IF OLD."is_local_only" AND EXISTS (SELECT 1 FROM "SyncOutbox" WHERE "sync_ref" = OLD."sync_ref" AND "entity_type" = 'Vendor' AND "status" IN ('SUBMITTED', 'ACCEPTED')) THEN
    RAISE EXCEPTION 'ISOKOHUB_SUBMITTED_VENDOR_DELETE: this business was submitted to Production and cannot be deleted; suspend it instead';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER "Vendor_submitted_delete_guard" BEFORE DELETE ON "Vendor" FOR EACH ROW EXECUTE FUNCTION isokohub_submitted_vendor_guard();
