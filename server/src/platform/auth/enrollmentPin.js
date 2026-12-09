// One-time enrolment PINs: what a platform account needs, next to its password, to set up
// two-factor again after its 2FA was reset (terminal owner recovery, or the owner resetting
// an administrator's 2FA).
//
// - 12 random characters (about 60 bits), shown once, never stored: only a keyed hash.
// - Valid 30 minutes; refused for good after 5 wrong entries (each also counts toward the
//   account's code lock in mfaState.js).
// - While a PIN is pending, two-factor setup can't start without it, and a successful
//   setup consumes it atomically (single use, even in a race).
import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import prisma from "../../utils/prisma.js";
import { AppError } from "../../utils/errors.js";
import { key } from "./totp.js";
import * as mfa from "./mfaState.js";

export const PIN_MINUTES = 30;
export const PIN_MAX_FAILURES = 5;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 symbols, no 0/O, 1/I/L
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

export const PIN_INVALID = () =>
  new AppError("That enrolment PIN isn't valid. Check it and try again, or ask for a new one.", 400, "PLATFORM_PIN_INVALID");
export const PIN_EXPIRED = () =>
  new AppError("This enrolment PIN has expired or was entered wrongly too many times. Ask for a new one.", 400, "PLATFORM_PIN_EXPIRED");

export function newPin() {
  const chars = Array.from({ length: 12 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
  return chars.replace(/(.{4})(?!$)/g, "$1-");
}

const normalise = (pin) => String(pin || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export const hashPin = (userId, pin) => crypto.createHmac("sha256", key("enrollment-pin")).update(`${userId}:${normalise(pin)}`).digest("hex");

/** Is a PIN pending for this account (valid or not)? Setup then requires one. */
export async function isPending(userId, db = prisma) {
  const row = await db.platformAuthState.findUnique({ where: { user_id: userId }, select: { enrollment_pin_hash: true } });
  return !!row?.enrollment_pin_hash;
}

/**
 * Ends two-factor for the account and issues a new PIN, inside `tx`: secret removed,
 * 2FA off, every recovery code deleted, every platform session ended (token_version),
 * code lock cleared. Returns { pin, expiresAt, recoveryCodesInvalidated }. Lock the
 * account row first (SELECT ... FOR UPDATE) if a concurrent change is possible.
 */
export async function resetTwoFactor(tx, userId) {
  const pin = newPin();
  const { count: recoveryCodesInvalidated } = await tx.recoveryCode.deleteMany({ where: { user_id: userId } });
  await tx.user.update({ where: { id: userId }, data: { totp_secret_enc: null, totp_enabled_at: null, token_version: { increment: 1 } } });
  const [row] = await tx.$queryRaw`
    INSERT INTO "PlatformAuthState" AS s ("user_id", "enrollment_pin_hash", "enrollment_pin_expires_at", "enrollment_pin_failures")
    VALUES (${userId}, ${hashPin(userId, pin)}, ${NOW} + interval '30 minutes', 0)
    ON CONFLICT ("user_id") DO UPDATE SET
      "enrollment_pin_hash" = EXCLUDED."enrollment_pin_hash",
      "enrollment_pin_expires_at" = EXCLUDED."enrollment_pin_expires_at",
      "enrollment_pin_failures" = 0,
      "failed_count" = 0, "failed_window_started_at" = NULL, "locked_until" = NULL,
      "updated_at" = ${NOW}
    RETURNING "enrollment_pin_expires_at" AS expires`;
  return { pin, expiresAt: row.expires, recoveryCodesInvalidated };
}

/**
 * Checks the PIN given at two-factor setup (does not consume it); does nothing when no PIN
 * is pending. Throws PIN_INVALID / PIN_EXPIRED. A wrong PIN is counted atomically, then
 * `onWrong()` runs (the caller audits it and counts it toward the account's code lock).
 */
export async function checkPin(userId, pin, onWrong) {
  await mfa.assertNotLocked(userId);
  const [row] = await prisma.$queryRaw`
    SELECT "enrollment_pin_hash" AS hash,
           ("enrollment_pin_expires_at" > ${NOW} AND "enrollment_pin_failures" < ${PIN_MAX_FAILURES}) AS usable
    FROM "PlatformAuthState" WHERE "user_id" = ${userId}`;
  if (!row?.hash) return; // nothing pending
  if (!row.usable) throw PIN_EXPIRED();
  const given = Buffer.from(hashPin(userId, pin), "hex");
  if (normalise(pin).length === 12 && crypto.timingSafeEqual(given, Buffer.from(row.hash, "hex"))) return;
  await prisma.$executeRaw`
    UPDATE "PlatformAuthState" SET "enrollment_pin_failures" = "enrollment_pin_failures" + 1, "updated_at" = ${NOW}
    WHERE "user_id" = ${userId}`;
  await onWrong?.();
  throw PIN_INVALID();
}

/** Consumes the pending PIN inside the setup transaction. False if it changed meanwhile. */
export async function consumePin(tx, userId, pin) {
  const count = await tx.$executeRaw`
    UPDATE "PlatformAuthState"
    SET "enrollment_pin_hash" = NULL, "enrollment_pin_expires_at" = NULL, "enrollment_pin_failures" = 0, "updated_at" = ${NOW}
    WHERE "user_id" = ${userId} AND "enrollment_pin_hash" = ${hashPin(userId, pin)}
      AND "enrollment_pin_expires_at" > ${NOW} AND "enrollment_pin_failures" < ${PIN_MAX_FAILURES}`;
  return count === 1;
}
