-- Pending appointment decisions (Owner decided to appoint, no IsokoHub work email yet).
-- Additive only: four nullable/defaulted columns, one foreign key, one index. No existing row
-- changes value; no data is backfilled, rewritten or dropped.
--
-- While Application.status = 'ACCEPTED' and appointment_decided_at IS NOT NULL the decision is
-- pending. No platform User, PlatformAdmin, invitation or ApplicationEvent exists for it. When
-- the Owner adds a work email, the existing appointment path runs and moves the application on.

-- AlterTable
ALTER TABLE "Application"
  ADD COLUMN "appointment_decided_at" TIMESTAMP(3),
  ADD COLUMN "appointment_decided_by_id" INTEGER,
  ADD COLUMN "appointment_reason" TEXT,
  ADD COLUMN "appointment_responsibility_keys" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateIndex
CREATE INDEX "Application_appointment_decided_by_id_idx" ON "Application"("appointment_decided_by_id");

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_appointment_decided_by_id_fkey" FOREIGN KEY ("appointment_decided_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
