-- Temporary, auditable exception to platform-account second-factor enforcement.
-- TOTP secrets and recovery codes are deliberately preserved.
ALTER TABLE "PlatformAuthState"
    ADD COLUMN "two_factor_suspended_at" TIMESTAMP(3),
    ADD COLUMN "two_factor_suspended_until" TIMESTAMP(3),
    ADD COLUMN "two_factor_suspension_reason" TEXT,
    ADD COLUMN "two_factor_restored_at" TIMESTAMP(3),
    ADD COLUMN "two_factor_suspend_notification_sent_at" TIMESTAMP(3),
    ADD COLUMN "two_factor_restore_notification_sent_at" TIMESTAMP(3);

ALTER TABLE "PlatformAuthState"
    ADD CONSTRAINT "PlatformAuthState_two_factor_suspension_check"
    CHECK (
      ("two_factor_suspended_at" IS NULL AND "two_factor_suspended_until" IS NULL)
      OR
      ("two_factor_suspended_at" IS NOT NULL AND "two_factor_suspended_until" IS NOT NULL
       AND "two_factor_suspended_until" > "two_factor_suspended_at")
    );
