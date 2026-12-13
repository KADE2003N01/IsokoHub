-- Keep two-factor mandatory at sign-in while allowing each platform account to
-- control repeated two-factor prompts for sensitive actions. Existing accounts
-- retain the secure default.
ALTER TABLE "User"
  ADD COLUMN "action_2fa_required" BOOLEAN NOT NULL DEFAULT TRUE;
