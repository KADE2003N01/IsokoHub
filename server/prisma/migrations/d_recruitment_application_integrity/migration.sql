-- Add stable vacancy-document requirements, structured availability configuration,
-- and actor/status metadata for candidate-visible timeline events.
-- Existing applications and document rows are retained without inferred associations.

ALTER TABLE "Vacancy"
    ADD COLUMN "allow_immediate_availability" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "VacancyDocumentRequirement" (
    "id" SERIAL NOT NULL,
    "vacancy_id" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VacancyDocumentRequirement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "VacancyDocumentRequirement_vacancy_id_fkey"
        FOREIGN KEY ("vacancy_id") REFERENCES "Vacancy"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "VacancyDocumentRequirement_vacancy_id_label_key"
    ON "VacancyDocumentRequirement"("vacancy_id", "label");
CREATE INDEX "VacancyDocumentRequirement_vacancy_id_position_idx"
    ON "VacancyDocumentRequirement"("vacancy_id", "position");

INSERT INTO "VacancyDocumentRequirement" ("vacancy_id", "label", "position")
SELECT v."id", BTRIM(doc.label), (doc.ordinality - 1)::INTEGER
FROM "Vacancy" v
CROSS JOIN LATERAL UNNEST(v."required_documents") WITH ORDINALITY AS doc(label, ordinality)
WHERE BTRIM(doc.label) <> ''
ON CONFLICT ("vacancy_id", "label") DO NOTHING;

ALTER TABLE "ApplicationDocument"
    ADD COLUMN "requirement_id" INTEGER,
    ADD COLUMN "requirement_label" TEXT,
    ADD COLUMN "category" TEXT,
    ADD CONSTRAINT "ApplicationDocument_requirement_id_fkey"
        FOREIGN KEY ("requirement_id") REFERENCES "VacancyDocumentRequirement"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "ApplicationDocument_application_id_requirement_id_key"
    ON "ApplicationDocument"("application_id", "requirement_id");
CREATE INDEX "ApplicationDocument_requirement_id_idx"
    ON "ApplicationDocument"("requirement_id");

ALTER TABLE "ApplicationEvent"
    ADD COLUMN "actor_id" INTEGER,
    ADD COLUMN "from_status" "ApplicationStatus",
    ADD COLUMN "to_status" "ApplicationStatus",
    ADD CONSTRAINT "ApplicationEvent_actor_id_fkey"
        FOREIGN KEY ("actor_id") REFERENCES "User"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "ApplicationEvent_actor_id_idx" ON "ApplicationEvent"("actor_id");
