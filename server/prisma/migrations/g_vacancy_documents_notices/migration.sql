-- Vacancy documents and public vacancy notices. Additive only.
-- applications_open_at: published-but-upcoming vacancies; archived_at: off the public Careers page;
-- announced_at: when the public notice was (re)issued. Existing vacancies keep NULLs (no notice is
-- fabricated for them). VacancyAttachment rows point at files in private storage.

-- AlterTable
ALTER TABLE "Vacancy" ADD COLUMN     "announced_at" TIMESTAMP(3),
ADD COLUMN     "applications_open_at" TIMESTAMP(3),
ADD COLUMN     "archived_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "VacancyAttachment" (
    "id" SERIAL NOT NULL,
    "vacancy_id" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "stored_name" TEXT NOT NULL,
    "original_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "uploaded_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "removed_at" TIMESTAMP(3),

    CONSTRAINT "VacancyAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VacancyNoticeDismissal" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "vacancy_id" INTEGER NOT NULL,
    "announced_at" TIMESTAMP(3) NOT NULL,
    "dismissed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VacancyNoticeDismissal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VacancyAttachment_stored_name_key" ON "VacancyAttachment"("stored_name");

-- CreateIndex
CREATE INDEX "VacancyAttachment_vacancy_id_position_idx" ON "VacancyAttachment"("vacancy_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "VacancyNoticeDismissal_user_id_vacancy_id_key" ON "VacancyNoticeDismissal"("user_id", "vacancy_id");

-- AddForeignKey
ALTER TABLE "VacancyAttachment" ADD CONSTRAINT "VacancyAttachment_vacancy_id_fkey" FOREIGN KEY ("vacancy_id") REFERENCES "Vacancy"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VacancyNoticeDismissal" ADD CONSTRAINT "VacancyNoticeDismissal_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VacancyNoticeDismissal" ADD CONSTRAINT "VacancyNoticeDismissal_vacancy_id_fkey" FOREIGN KEY ("vacancy_id") REFERENCES "Vacancy"("id") ON DELETE CASCADE ON UPDATE CASCADE;
