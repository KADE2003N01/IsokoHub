-- Recruitment assistants can suspend or reinstate candidate accounts from the review queue.
-- Other responsibilities and individual grants are left unchanged.
UPDATE "Responsibility"
SET "permissions" = array_append("permissions", 'candidates.suspend')
WHERE "key" = 'recruitment_assistant'
  AND NOT ('candidates.suspend' = ANY("permissions"));
