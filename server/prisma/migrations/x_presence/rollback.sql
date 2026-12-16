-- Rollback for x_presence. NOT applied by Prisma (it reads only migration.sql).
-- Run by hand, only with explicit approval, then revert the Prisma models and presence code.
-- Nothing else refers to these tables; last-seen history is lost.
BEGIN;
DROP TABLE IF EXISTS "PresenceDevice";
DROP TABLE IF EXISTS "UserPresence";
DROP TYPE IF EXISTS "PresenceChannel";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = 'x_presence';
COMMIT;
