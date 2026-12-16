// Role-wide sign-in two-factor policies (owner decisions D1–D6, 2026-12-16).
//
// Two INDEPENDENT policies, one per platform role, kept in PlatformSetting rows (no migration):
//   security.login_2fa.owner   sign-in of the PLATFORM_OWNER
//   security.login_2fa.admin   sign-in of every PLATFORM_ADMIN
//
//   value { "required": false, "until": "<ISO time>" }   relaxed until that time (database clock)
//         { "required": false, "until": null }           relaxed until the owner restores it
//         anything else, or no row                       ENFORCED (the default)
//
// While a role's policy is relaxed, its accounts may sign in with the password alone and get a
// password-only session (session `mfa` = 0). Such a session:
//   - ends on its next request as soon as the policy is enforced again (guard.js reads it fresh);
//   - never skips step-up: sensitive actions still need an authenticator code or a security key,
//     even when the account turned off repeated prompts (guard.requireStepUp, unlocks.requireUnlock).
// Never relaxed, whatever the policy says:
//   - an account without an enrolled authenticator: enrolment stays mandatory (D3);
//   - an administrator still onboarding (never receives a session at the password step);
//   - the first 24 hours after the account's password was reset (D2).
//
// This module only READS. It never touches authenticator secrets, recovery codes or security keys.
// Reads are never cached (settings.get caches for 5 s per process). Any error or unreadable value
// counts as ENFORCED: this module fails closed.
import { Prisma } from "@prisma/client";
import prisma from "../../utils/prisma.js";

export const POLICY_KEYS = Object.freeze({
  PLATFORM_OWNER: "security.login_2fa.owner",
  PLATFORM_ADMIN: "security.login_2fa.admin",
});
const ROLE_OF_KEY = Object.fromEntries(Object.entries(POLICY_KEYS).map(([role, key]) => [key, role]));

/** Audited password resets of a platform account (each written in the same transaction as the new hash). */
export const PASSWORD_RESET_ACTIONS = Object.freeze([
  "platform.password.reset", // "Forgot password" by email, or by authenticator (reset ticket)
  "owner.password_reset", // terminal: owner password reset
  "platform.owner.recovered", // terminal: owner emergency recovery (may set a new password)
]);
export const RESET_LOCK_HOURS = 24;

/** The only accepted shape of an end time (ISO 8601 with a zone). Anything else reads as enforced. */
export const UNTIL_FORMAT = "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$";

const ENFORCED = Object.freeze({ required: true, until: null, indefinite: false });
const enforcedAll = () => ({ PLATFORM_OWNER: { ...ENFORCED }, PLATFORM_ADMIN: { ...ENFORCED } });

/**
 * Both policies as they apply RIGHT NOW (database clock):
 *   { PLATFORM_OWNER: { required, until, indefinite }, PLATFORM_ADMIN: { ... } }
 * An expired relaxation reads as required. Errors read as required (fail closed).
 */
export async function current(db = prisma) {
  const result = enforcedAll();
  let rows;
  try {
    rows = await db.$queryRaw`
      SELECT "key",
             CASE WHEN jsonb_typeof("value"->'until') = 'string' THEN "value"->>'until' END AS "until",
             (jsonb_typeof("value") = 'object'
               AND "value"->'required' = 'false'::jsonb
               AND (
                 "value"->'until' IS NULL
                 OR "value"->'until' = 'null'::jsonb
                 -- CASE (not AND): the cast must only ever run on a well-formed time, since
                 -- PostgreSQL may evaluate AND operands in any order.
                 OR (CASE WHEN jsonb_typeof("value"->'until') = 'string'
                           AND "value"->>'until' ~ ${UNTIL_FORMAT}
                      THEN ("value"->>'until')::timestamptz > CURRENT_TIMESTAMP
                      ELSE false END)
               )) AS "relaxed"
      FROM "PlatformSetting"
      WHERE "key" IN (${Prisma.join(Object.values(POLICY_KEYS))})`;
  } catch (error) {
    console.error(`[login-2fa-policy] Policy read failed; treating sign-in two-factor as required (${error?.name || "Error"}${error?.code ? `/${error.code}` : ""}).`);
    return result;
  }
  for (const row of rows) {
    const role = ROLE_OF_KEY[row.key];
    if (!role || row.relaxed !== true) continue;
    const until = row.until ? new Date(row.until) : null;
    result[role] = { required: false, until: until ? until.toISOString() : null, indefinite: !until };
  }
  return result;
}

/** Whether sign-in two-factor is relaxed for this role right now (false for any other role). */
export async function isRelaxed(role, db = prisma) {
  if (!Object.prototype.hasOwnProperty.call(POLICY_KEYS, role)) return false;
  return (await current(db))[role].required === false;
}

/** True when the account's password was reset within the last RESET_LOCK_HOURS (fails closed: true on error). */
export async function passwordResetRecently(userId, db = prisma) {
  try {
    // AuditLog.created_at is written in UTC (timestamp without time zone), as in mfaState.js.
    const [row] = await db.$queryRaw`
      SELECT EXISTS (
        SELECT 1 FROM "AuditLog"
        WHERE "target_type" = 'User'
          AND "target_id" = ${String(userId)}
          AND "action" IN (${Prisma.join(PASSWORD_RESET_ACTIONS)})
          AND "created_at" > (now() AT TIME ZONE 'UTC') - (${RESET_LOCK_HOURS} * INTERVAL '1 hour')
      ) AS "recent"`;
    return row?.recent === true;
  } catch (error) {
    console.error(`[login-2fa-policy] Password-reset check failed; requiring two-factor (${error?.name || "Error"}).`);
    return true;
  }
}

/**
 * May this account (already past the password and access checks) sign in WITHOUT a code?
 *   { allowed: true }                                    password-only session
 *   { allowed: false, reason: "enforced" | "not_enrolled" | "onboarding" | "recent_password_reset" }
 */
export async function passwordOnlyDecision(user, { onboarding = false } = {}) {
  if (!user?.totp_enabled_at) return { allowed: false, reason: "not_enrolled" };
  if (onboarding) return { allowed: false, reason: "onboarding" };
  if (!(await isRelaxed(user.role))) return { allowed: false, reason: "enforced" };
  if (await passwordResetRecently(user.id)) return { allowed: false, reason: "recent_password_reset" };
  return { allowed: true };
}
