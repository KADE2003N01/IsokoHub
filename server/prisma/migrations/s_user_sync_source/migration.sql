-- s_user_sync_source — 2026-12-14. Marks users created offline by the sync import
-- ('PRODUCTION_MIRROR'), so offline services can refuse local changes to mirrored accounts
-- (decision D-7 b). NULL for every account created in its own environment. Additive.
-- Rollback: ALTER TABLE "User" DROP COLUMN "sync_source";
ALTER TABLE "User" ADD COLUMN "sync_source" TEXT;
