# Proposal: structured interview and assessment results

Status: **Proposed, not applied.** Needs the Owner's approval before a migration file is added.

## What exists today

Interviews and assessments share one table, `Interview` (`kind` = `INTERVIEW` or `ASSESSMENT`):

| Field | Holds |
|---|---|
| `status` | `SCHEDULED`, `COMPLETED`, `CANCELLED`: whether it happened, not how it went |
| `submission`, `submitted_at` | the candidate's assessment answer and when it was sent |
| `scheduled_at`, `duration_minutes`, `location`, `instructions` | the arrangements |

There is **no** outcome, score, recommendation, assessor or assessment date. Judgements live only
in free-text Owner notes (`ApplicationNote`), which can't be filtered, compared or shown as a
pipeline column. `admin:journey` therefore reports an interview as DONE (it happened) with
"Result not recorded".

## Proposed change (minimal, additive)

The same table serves both kinds, so one set of columns covers both, and nothing is duplicated:

```sql
CREATE TYPE "InterviewOutcome" AS ENUM ('PASS', 'FAIL', 'HOLD');

ALTER TABLE "Interview"
  ADD COLUMN "outcome"        "InterviewOutcome",
  ADD COLUMN "score"          INTEGER,
  ADD COLUMN "recommendation" TEXT,
  ADD COLUMN "assessed_by_id" INTEGER REFERENCES "User"("id") ON DELETE SET NULL,
  ADD COLUMN "assessed_at"    TIMESTAMP(3),
  ADD CONSTRAINT "Interview_score_range" CHECK ("score" IS NULL OR "score" BETWEEN 1 AND 5),
  -- A result always says who gave it and when.
  ADD CONSTRAINT "Interview_outcome_complete"
    CHECK ("outcome" IS NULL OR ("assessed_by_id" IS NOT NULL AND "assessed_at" IS NOT NULL));
```

Every column is nullable, so existing rows stay valid and nothing is backfilled or guessed.

## How it would be used

- **Recording a result:** a new action on a COMPLETED interview or a submitted assessment, for the
  Owner and the recruitment assistant. Audit action `recruitment.interview_assessed`, recording the
  outcome and score; the recommendation text is stored, not copied into the audit details.
- **Who can see it:** the Owner, plus administrators with `recruitment.view`. The candidate never
  sees it, like Owner-private notes today.
- **Journey (steps 5 and 6):** PASS → DONE with the score; FAIL → FAILED; HOLD → WAITING (Owner
  decision). With no result recorded, the step stays as it is today: "Result not recorded".
- **Pipeline:** the Interview and Assessment columns show `✓ PASS 4/5`, `✗ FAIL` or `… HOLD`.

## Rollout (after approval)

1. Add the migration to `server/prisma/migrations`, and add `outcome`/`score`/`recommendation`/
   `assessed_by`/`assessed_at` to `schema.prisma`.
2. Apply it to a disposable `platform_test_*` database on the Neon **test** branch; run the
   recruitment and migration tests there.
3. Only with the Owner's explicit approval: back up, then `npm run db:deploy` on the shared database.

Why the migration file isn't in the repository yet: the terminal's preflight refuses every command
on a database that lacks a local migration. Adding the file before deciding would stop the
Operations CLI on every database that hasn't applied it.
