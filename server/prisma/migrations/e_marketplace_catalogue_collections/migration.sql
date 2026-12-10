-- Marketplace catalogue and collections. Additive only.
-- MenuItem.kind: optional PRODUCT/SERVICE. Existing rows stay NULL ("not stated"); nothing is guessed.
-- MenuItem.removed_at/removed_reason: platform moderation removal (hidden publicly, row kept for orders).
-- Collection/CollectionItem: Owner-curated lists that only reference items; deleting a collection or
-- one of its entries never deletes an item, business or order.

-- CreateEnum
CREATE TYPE "ItemKind" AS ENUM ('PRODUCT', 'SERVICE');

-- CreateEnum
CREATE TYPE "CollectionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- AlterTable
ALTER TABLE "MenuItem" ADD COLUMN     "kind" "ItemKind",
ADD COLUMN     "removed_at" TIMESTAMP(3),
ADD COLUMN     "removed_reason" TEXT;

-- CreateTable
CREATE TABLE "Collection" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "cover_url" TEXT,
    "status" "CollectionStatus" NOT NULL DEFAULT 'DRAFT',
    "show_on_home" BOOLEAN NOT NULL DEFAULT false,
    "home_position" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" INTEGER,
    "published_at" TIMESTAMP(3),
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Collection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CollectionItem" (
    "id" SERIAL NOT NULL,
    "collection_id" INTEGER NOT NULL,
    "menu_item_id" INTEGER NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "added_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CollectionItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Collection_slug_key" ON "Collection"("slug");

-- CreateIndex
CREATE INDEX "Collection_status_show_on_home_home_position_idx" ON "Collection"("status", "show_on_home", "home_position");

-- CreateIndex
CREATE INDEX "CollectionItem_collection_id_position_idx" ON "CollectionItem"("collection_id", "position");

-- CreateIndex
CREATE INDEX "CollectionItem_menu_item_id_idx" ON "CollectionItem"("menu_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "CollectionItem_collection_id_menu_item_id_key" ON "CollectionItem"("collection_id", "menu_item_id");

-- CreateIndex
CREATE INDEX "MenuItem_created_at_idx" ON "MenuItem"("created_at");

-- AddForeignKey
ALTER TABLE "Collection" ADD CONSTRAINT "Collection_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectionItem" ADD CONSTRAINT "CollectionItem_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "Collection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectionItem" ADD CONSTRAINT "CollectionItem_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "MenuItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
