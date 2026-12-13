-- Admin Portal sign-in email is a separately approved alias. The person's existing
-- marketplace email and account remain unchanged.
ALTER TABLE "PlatformAdmin"
  ADD COLUMN "signin_email" TEXT,
  ADD COLUMN "pending_signin_email" TEXT,
  ADD COLUMN "pending_signin_email_verified_at" TIMESTAMP(3),
  ADD COLUMN "signin_email_approved_at" TIMESTAMP(3),
  ADD COLUMN "signin_email_approved_by_id" INTEGER;

CREATE UNIQUE INDEX "PlatformAdmin_signin_email_key" ON "PlatformAdmin"("signin_email");
CREATE UNIQUE INDEX "PlatformAdmin_pending_signin_email_key" ON "PlatformAdmin"("pending_signin_email");
