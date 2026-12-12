-- Platform administrators may be appointed without a work email of their own.
--
--  * User.email becomes optional, but ONLY for PLATFORM_ADMIN accounts (CHECK below): every
--    customer, vendor, candidate and the owner still must have an email. Uniqueness is kept
--    (PostgreSQL allows many NULLs in a unique index). Such an administrator signs in with
--    their Account ID (user_ref, already unique and permanent) + password + two-factor.
--  * StaffRecord.work_email: an optional contact address. Not unique, so several
--    administrators can share one team mailbox. It is never used to sign in.
--
-- Additive: no existing value changes; nothing is backfilled or dropped.

-- AlterTable
ALTER TABLE "User" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "User" ADD CONSTRAINT "User_email_required_unless_platform_admin" CHECK ("email" IS NOT NULL OR "role" = 'PLATFORM_ADMIN');

-- AlterTable
ALTER TABLE "StaffRecord" ADD COLUMN "work_email" TEXT;
