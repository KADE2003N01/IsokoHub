-- Shop showcase: the business chooses which of its listings appear in the slideshow at the top
-- of its shop page (with its cover and logo). NULL = not in the slideshow; 1, 2, 3… = order.
-- Presentation only: not synchronized, never affects orders, prices or availability.
-- Applied only through `prisma migrate deploy`. Additive; rollback =
-- ALTER TABLE "MenuItem" DROP COLUMN "showcase_position";
ALTER TABLE "MenuItem" ADD COLUMN "showcase_position" INTEGER;
ALTER TABLE "MenuItem" ADD CONSTRAINT "MenuItem_showcase_position_check"
  CHECK ("showcase_position" IS NULL OR "showcase_position" BETWEEN 1 AND 8);
