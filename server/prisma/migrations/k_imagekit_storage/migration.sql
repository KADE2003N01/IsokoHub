-- Additive ImageKit metadata. Existing URL fields and all existing image references stay intact.
ALTER TABLE "User"
  ADD COLUMN "avatar_file_id" TEXT,
  ADD COLUMN "avatar_storage_provider" TEXT;

ALTER TABLE "Vendor"
  ADD COLUMN "image_file_id" TEXT,
  ADD COLUMN "image_storage_provider" TEXT,
  ADD COLUMN "cover_file_id" TEXT,
  ADD COLUMN "cover_storage_provider" TEXT;

ALTER TABLE "MenuItem"
  ADD COLUMN "image_file_id" TEXT,
  ADD COLUMN "image_storage_provider" TEXT;

ALTER TABLE "Collection"
  ADD COLUMN "cover_file_id" TEXT,
  ADD COLUMN "cover_storage_provider" TEXT;

ALTER TABLE "ReviewPhoto"
  ADD COLUMN "image_file_id" TEXT,
  ADD COLUMN "image_storage_provider" TEXT;
