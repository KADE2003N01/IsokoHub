-- Stage C: administrator responsibilities, appointment source, link to the person's marketplace
-- account, onboarding state, and the staff (employment) record.
-- Additive only. PlatformAdminStatus gains PENDING_ONBOARDING (existing values unchanged).
--
-- Data impact: existing administrators keep their status and permissions (their permission list
-- becomes their "individual grants"); appointment_source = LEGACY_CLI, activated_at = their
-- appointment time if ACTIVE/SUSPENDED/REVOKED. Six responsibility presets are inserted.
-- Rollback: drop the new tables/columns/enums; ALTER TYPE ... ADD VALUE can't be undone in place
-- (an unused enum value is harmless).

-- CreateEnum
CREATE TYPE "AppointmentSource" AS ENUM ('LEGACY_CLI', 'DIRECT', 'RECRUITMENT');

-- CreateEnum
CREATE TYPE "EmploymentType" AS ENUM ('EMPLOYEE', 'CONTRACTOR', 'VOLUNTEER');

-- CreateEnum
CREATE TYPE "StaffRecordStatus" AS ENUM ('ACTIVE', 'ENDED');

-- AlterEnum
ALTER TYPE "PlatformAdminStatus" ADD VALUE 'PENDING_ONBOARDING';

-- AlterTable
ALTER TABLE "PlatformAdmin" ADD COLUMN     "activated_at" TIMESTAMP(3),
ADD COLUMN     "activated_by_id" INTEGER,
ADD COLUMN     "application_id" INTEGER,
ADD COLUMN     "appointment_reason" TEXT,
ADD COLUMN     "appointment_source" "AppointmentSource" NOT NULL DEFAULT 'LEGACY_CLI',
ADD COLUMN     "invitation_accepted_at" TIMESTAMP(3),
ADD COLUMN     "linked_user_id" INTEGER,
ADD COLUMN     "recovery_codes_acknowledged_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PlatformInvitation" ADD COLUMN     "admin_user_id" INTEGER;

-- CreateTable
CREATE TABLE "Responsibility" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "Responsibility_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "AdminResponsibility" (
    "admin_id" INTEGER NOT NULL,
    "responsibility_key" TEXT NOT NULL,
    "assigned_by_id" INTEGER,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "AdminResponsibility_pkey" PRIMARY KEY ("admin_id","responsibility_key")
);

-- CreateTable
CREATE TABLE "StaffRecord" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "employment_type" "EmploymentType" NOT NULL,
    "title" TEXT NOT NULL,
    "start_date" TIMESTAMP(3),
    "end_date" TIMESTAMP(3),
    "status" "StaffRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

CONSTRAINT "StaffRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StaffRecord_user_id_idx" ON "StaffRecord"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformAdmin_application_id_key" ON "PlatformAdmin"("application_id");

-- CreateIndex
CREATE INDEX "PlatformInvitation_admin_user_id_idx" ON "PlatformInvitation"("admin_user_id");

-- AddForeignKey
ALTER TABLE "PlatformAdmin" ADD CONSTRAINT "PlatformAdmin_linked_user_id_fkey" FOREIGN KEY ("linked_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformAdmin" ADD CONSTRAINT "PlatformAdmin_activated_by_id_fkey" FOREIGN KEY ("activated_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminResponsibility" ADD CONSTRAINT "AdminResponsibility_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "PlatformAdmin"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminResponsibility" ADD CONSTRAINT "AdminResponsibility_responsibility_key_fkey" FOREIGN KEY ("responsibility_key") REFERENCES "Responsibility"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminResponsibility" ADD CONSTRAINT "AdminResponsibility_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffRecord" ADD CONSTRAINT "StaffRecord_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- At most one non-revoked administrator per marketplace account.
CREATE UNIQUE INDEX "PlatformAdmin_one_live_link" ON "PlatformAdmin"("linked_user_id")
  WHERE "linked_user_id" IS NOT NULL AND "status" <> 'REVOKED';

-- Existing administrators were active before onboarding existed.
UPDATE "PlatformAdmin" SET "activated_at" = "created_at" WHERE "activated_at" IS NULL;

-- Responsibility presets (permission keys from src/platform/permissions.js).
INSERT INTO "Responsibility" ("key", "name", "description", "permissions") VALUES
  ('customer_support', 'Customer Support', 'Helps customers with accounts, orders and support cases.',
     ARRAY['customers.view','customers.sessions','customers.password_reset','orders.view','support.view','support.manage']),
  ('business_verification', 'Business Verification', 'Reviews vendor applications and business details.',
     ARRAY['businesses.view','businesses.review','marketplace.view']),
  ('order_operations', 'Order Operations', 'Monitors orders across shops.',
     ARRAY['orders.view','customers.view','businesses.view','support.view']),
  ('finance', 'Finance', 'Sees payment records and financial summaries.',
     ARRAY['payments.view','orders.view','analytics.view']),
  ('marketplace', 'Marketplace Management', 'Manages categories and moderates reviews.',
     ARRAY['marketplace.view','marketplace.manage','reviews.moderate','businesses.view']),
  ('trust_safety', 'Trust and Safety', 'Suspends and reinstates customer accounts and businesses.',
     ARRAY['customers.view','customers.suspend','businesses.view','businesses.suspend','audit.view']),
  ('recruitment_assistant', 'Recruitment Assistant', 'Helps the owner with recruitment (no final decisions).',
     ARRAY['recruitment.view','recruitment.assist']);
