// Written reasons for audited actions.
//
// Security-sensitive actions, actions that are hard to undo and actions that affect someone's
// rights always call parseReason() (actors.js): a reason of at least 5 characters is required.
//
// Routine actions call routineReason() instead. While the owner's setting
// "audit.routine_reason_optional" is ON (the default), the reason may be left empty: the action
// is still written to the audit log (who, what, when, before/after), with reason = null. A reason
// that is given is kept (up to 500 characters). While the setting is OFF, routine actions need a
// reason too, exactly like before.
import { AppError } from "../utils/errors.js";
import { parseReason } from "./actors.js";
import * as settings from "./settings.js";

export const ROUTINE_REASON_SETTING = "audit.routine_reason_optional";

export async function routineReasonsOptional() {
  return (await settings.get(ROUTINE_REASON_SETTING)) !== false;
}

/** The reason for a routine action: null when left empty and the owner allows that. */
export async function routineReason(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!(await routineReasonsOptional())) return parseReason(raw);
  if (!text) return null;
  if (text.length > 500) throw new AppError("Keep the reason under 500 characters.", 400, "REASON_TOO_LONG");
  return text;
}
