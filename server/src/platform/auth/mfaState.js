// Persistent two-factor protections (PlatformAuthState), safe across restarts and across
// several API processes because every change is ONE atomic SQL statement:
//
//   Replay:  a TOTP code is accepted only if its 30-second step is NEWER than the last step
//            accepted for that account (RFC 6238 §5.2). Two processes can't both accept a code.
//   Lockout: 5 wrong codes (authenticator, recovery code or enrolment PIN) within 15 minutes
//            lock that account's codes for 15 minutes. Reaching the code step already needs the
//            correct password, so an outsider can't lock an account this way.
//
// Times come from the database clock (UTC), so processes with drifting clocks agree.
import { Prisma } from "@prisma/client";
import prisma from "../../utils/prisma.js";
import { AppError } from "../../utils/errors.js";

export const MAX_FAILURES = 5;
export const LOCK_MINUTES = 15;

const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const WINDOW = Prisma.sql`interval '15 minutes'`;

export const LOCKED = () => new AppError(`Too many wrong codes. Wait ${LOCK_MINUTES} minutes and try again.`, 429, "PLATFORM_CODE_LOCKED");

/** Throws PLATFORM_CODE_LOCKED while the account's codes are locked. */
export async function assertNotLocked(userId, db = prisma) {
  const [row] = await db.$queryRaw`
    SELECT ("locked_until" IS NOT NULL AND "locked_until" > ${NOW}) AS locked
    FROM "PlatformAuthState" WHERE "user_id" = ${userId}`;
  if (row?.locked) throw LOCKED();
}

/**
 * Records that `step` was used. Returns false if this step (or a later one) was already
 * accepted: the caller must then refuse the code as a replay.
 */
export async function claimTotpStep(userId, step, db = prisma) {
  const changed = await db.$executeRaw`
    INSERT INTO "PlatformAuthState" AS s ("user_id", "last_totp_step") VALUES (${userId}, ${step})
    ON CONFLICT ("user_id") DO UPDATE SET "last_totp_step" = EXCLUDED."last_totp_step", "updated_at" = ${NOW}
    WHERE s."last_totp_step" IS NULL OR s."last_totp_step" < EXCLUDED."last_totp_step"`;
  return changed === 1;
}

/** Counts one wrong code. Returns { lockedNow } (true for the failure that starts a lock). */
export async function noteFailure(userId, db = prisma) {
  const fresh = Prisma.sql`(s."failed_window_started_at" IS NULL OR s."failed_window_started_at" <= ${NOW} - ${WINDOW})`;
  const count = Prisma.sql`(CASE WHEN ${fresh} THEN 1 ELSE s."failed_count" + 1 END)`;
  const [row] = await db.$queryRaw`
    INSERT INTO "PlatformAuthState" AS s ("user_id", "failed_count", "failed_window_started_at") VALUES (${userId}, 1, ${NOW})
    ON CONFLICT ("user_id") DO UPDATE SET
      "failed_count" = ${count},
      "failed_window_started_at" = CASE WHEN ${fresh} THEN ${NOW} ELSE s."failed_window_started_at" END,
      "locked_until" = CASE WHEN ${count} >= ${MAX_FAILURES} THEN ${NOW} + ${WINDOW} ELSE s."locked_until" END,
      "updated_at" = ${NOW}
    RETURNING "failed_count"`;
  return { lockedNow: row?.failed_count === MAX_FAILURES };
}

/** After a correct code: forget earlier wrong ones (an active lock was already checked). */
export async function clearFailures(userId, db = prisma) {
  await db.$executeRaw`
    UPDATE "PlatformAuthState" SET "failed_count" = 0, "failed_window_started_at" = NULL, "locked_until" = NULL, "updated_at" = ${NOW}
    WHERE "user_id" = ${userId} AND ("failed_count" <> 0 OR "locked_until" IS NOT NULL)`;
}

/** Whether codes are locked right now (for the owner's admin view). */
export async function isLocked(userId, db = prisma) {
  try {
    await assertNotLocked(userId, db);
    return false;
  } catch {
    return true;
  }
}
