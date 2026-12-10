-- Add restricted candidate registration and structured recruitment application data.
-- Existing accounts remain CUSTOMER/VENDOR; existing application documents remain
-- request responses. This migration must be tested on an isolated database first.

ALTER TYPE "Role" ADD VALUE 'CANDIDATE';

ALTER TABLE "Vacancy"
    ADD COLUMN "department" TEXT,
    ADD COLUMN "responsibilities" TEXT,
    ADD COLUMN "preferred_qualifications" TEXT,
    ADD COLUMN "experience_requirements" TEXT,
    ADD COLUMN "skills" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "required_documents" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "Application"
    ADD COLUMN "application_data" JSONB;

CREATE TYPE "ApplicationDocumentKind" AS ENUM ('CV', 'SUPPORTING', 'REQUEST_RESPONSE');

ALTER TABLE "ApplicationDocument"
    ADD COLUMN "kind" "ApplicationDocumentKind" NOT NULL DEFAULT 'REQUEST_RESPONSE';
