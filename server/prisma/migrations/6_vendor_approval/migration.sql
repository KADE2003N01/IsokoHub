-- Stage B3: marketplace approval of businesses, and business-level suspension.
-- Additive only: one column set on "Vendor" and two enums. No existing column, row or
-- constraint is removed.
--
-- Data impact: every shop that exists when this runs is set to APPROVED with basis LEGACY, so
-- it keeps operating exactly as before. Their identity/ownership verification dates stay NULL:
-- a legacy shop is "operating, not verified". Shops created afterwards start PENDING.
-- Rollback: drop the added columns and the two enums (no existing data depends on them).

-- CreateEnum
CREATE TYPE "VendorApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "VendorApprovalBasis" AS ENUM ('LEGACY', 'REVIEWED');

-- AlterTable
ALTER TABLE "Vendor" ADD COLUMN     "approval_basis" "VendorApprovalBasis",
ADD COLUMN     "approval_status" "VendorApprovalStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "identity_verified_at" TIMESTAMP(3),
ADD COLUMN     "ownership_verified_at" TIMESTAMP(3),
ADD COLUMN     "rejection_reason" TEXT,
ADD COLUMN     "reviewed_at" TIMESTAMP(3),
ADD COLUMN     "reviewed_by_id" INTEGER,
ADD COLUMN     "submitted_at" TIMESTAMP(3),
ADD COLUMN     "suspended_at" TIMESTAMP(3),
ADD COLUMN     "suspended_reason" TEXT;

-- AddForeignKey
ALTER TABLE "Vendor" ADD CONSTRAINT "Vendor_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Existing shops: legacy-approved (operational continuity), not verified.
UPDATE "Vendor" SET "approval_status" = 'APPROVED', "approval_basis" = 'LEGACY' WHERE "approval_basis" IS NULL;
