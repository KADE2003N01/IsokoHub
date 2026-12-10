-- Account profile fields and a verified email-change flow. Additive only.
-- avatar_url/address are optional profile data; pending_email holds a requested new sign-in email
-- until the code sent to that address (AuthToken purpose CHANGE_EMAIL) is confirmed.

-- AlterEnum
ALTER TYPE "AuthTokenPurpose" ADD VALUE 'CHANGE_EMAIL';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "address" TEXT,
ADD COLUMN     "avatar_url" TEXT,
ADD COLUMN     "pending_email" TEXT;
