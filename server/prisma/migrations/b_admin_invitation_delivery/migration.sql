CREATE TYPE "PlatformInvitationEmailStatus" AS ENUM (
    'UNKNOWN',
    'CREATED',
    'SENDING',
    'ACCEPTED_BY_PROVIDER',
    'NOT_SENT',
    'FAILED'
);

ALTER TABLE "PlatformInvitation"
    ADD COLUMN "email_status" "PlatformInvitationEmailStatus" NOT NULL DEFAULT 'UNKNOWN',
    ADD COLUMN "email_last_attempt_at" TIMESTAMP(3),
    ADD COLUMN "email_accepted_at" TIMESTAMP(3),
    ADD COLUMN "provider_message_id" TEXT,
    ADD COLUMN "email_error_code" TEXT;

ALTER TABLE "PlatformInvitation"
    ALTER COLUMN "email_status" SET DEFAULT 'CREATED';

CREATE INDEX "PlatformInvitation_email_status_idx"
    ON "PlatformInvitation"("email_status");
