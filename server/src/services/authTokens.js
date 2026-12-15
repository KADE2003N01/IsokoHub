// One-time 6-digit codes sent by email, stored in the AuthToken table:
//   VERIFY_EMAIL    confirms the email address after sign-up
//   RESET_PASSWORD  proves inbox ownership before a password reset
// Only an HMAC of each code is stored. A new code cancels older unused ones of the same
// purpose; each code works once, expires, and allows MAX_CODE_ATTEMPTS wrong guesses.
//
// After a correct RESET_PASSWORD code, the user gets a short-lived "reset ticket"
// (a signed token) that authorises exactly one password change. It carries the user's
// token_version, and the password change bumps that number, so a ticket cannot be reused.
import crypto from "node:crypto";
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import jwt from "jsonwebtoken";
import { config } from "../config/env.js";

const MAX_CODE_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_SENDS_PER_HOUR = 5;

function hashSecret(purpose, userId, secret) {
  return crypto.createHmac("sha256", config.jwt.secret).update(`${purpose}:${userId}:${secret}`).digest("hex");
}

function sameHash(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function minutesFromNow(minutes) {
  return new Date(Date.now() + minutes * 60_000);
}

/**
 * Enforces "one email per minute, five per hour" per user and purpose.
 * Returns null when sending is allowed, otherwise the seconds to wait.
 */
async function secondsUntilNextSend(userId, purpose) {
  const hourAgo = new Date(Date.now() - 3600_000);
  const recent = await prisma.authToken.findMany({
    where: { user_id: userId, purpose, created_at: { gte: hourAgo } },
    orderBy: { created_at: "desc" },
    select: { created_at: true },
  });
  if (!recent.length) return null;
  const sinceLast = (Date.now() - recent[0].created_at.getTime()) / 1000;
  if (sinceLast < RESEND_COOLDOWN_SECONDS) return Math.ceil(RESEND_COOLDOWN_SECONDS - sinceLast);
  if (recent.length >= MAX_SENDS_PER_HOUR) {
    return Math.ceil((recent[recent.length - 1].created_at.getTime() + 3600_000 - Date.now()) / 1000);
  }
  return null;
}

async function storeNewSecret(userId, purpose, secret, minutes) {
  const now = new Date();
  await prisma.$transaction([
    // Cancel older unused secrets so only the newest email works.
    prisma.authToken.updateMany({ where: { user_id: userId, purpose, used_at: null }, data: { used_at: now } }),
    prisma.authToken.create({
      data: { user_id: userId, purpose, token_hash: hashSecret(purpose, userId, secret), expires_at: minutesFromNow(minutes) },
    }),
  ]);
}

// ── Codes (shared by both purposes) ──────────────────────────────────────

/** Creates a fresh 6-digit code. Throws 429 (RESEND_TOO_SOON) if asked too recently or too often. */
export async function createCode(userId, purpose) {
  const wait = await secondsUntilNextSend(userId, purpose);
  if (wait) throw new AppError(`Please wait ${wait} seconds before asking for another code.`, 429, "RESEND_TOO_SOON");
  // crypto.randomInt is cryptographically secure (unlike Math.random).
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const minutes = purpose === "VERIFY_EMAIL" ? config.expiry.verifyCodeMinutes : config.expiry.resetCodeMinutes;
  await storeNewSecret(userId, purpose, code, minutes);
  return code;
}

/** True when the user still has an unused, unexpired, unlocked code of this purpose. */
export async function hasUsableCode(userId, purpose) {
  const token = await prisma.authToken.findFirst({
    where: { user_id: userId, purpose, used_at: null },
    orderBy: { created_at: "desc" },
    select: { expires_at: true, attempts: true },
  });
  return Boolean(token && token.expires_at > new Date() && token.attempts < MAX_CODE_ATTEMPTS);
}

/**
 * Checks a code against the user's newest unused code of that purpose and spends it
 * on success. Never throws for a bad code; returns what happened so each flow can
 * choose its own wording:
 *   { ok: true }
 *   { ok: false, reason: "expired" }                 no usable code (none, expired, used or locked)
 *   { ok: false, reason: "incorrect", attemptsLeft }  wrong code (counts toward the limit)
 */
export async function useCode(userId, purpose, code) {
  const token = await prisma.authToken.findFirst({
    where: { user_id: userId, purpose, used_at: null },
    orderBy: { created_at: "desc" },
  });
  if (!token || token.expires_at < new Date() || token.attempts >= MAX_CODE_ATTEMPTS) {
    return { ok: false, reason: "expired" };
  }

  if (!sameHash(token.token_hash, hashSecret(purpose, userId, code))) {
    const { attempts } = await prisma.authToken.update({ where: { id: token.id }, data: { attempts: { increment: 1 } } });
    const attemptsLeft = MAX_CODE_ATTEMPTS - attempts;
    return attemptsLeft > 0 ? { ok: false, reason: "incorrect", attemptsLeft } : { ok: false, reason: "expired" };
  }

  // used_at: null in the filter makes a second, simultaneous use match nothing.
  const { count } = await prisma.authToken.updateMany({ where: { id: token.id, used_at: null }, data: { used_at: new Date() } });
  return count === 1 ? { ok: true } : { ok: false, reason: "expired" };
}

/** Cancels every unused code of a purpose, e.g. all reset codes once the password is changed. */
export function cancelCodes(userId, purpose, tx = prisma) {
  return tx.authToken.updateMany({ where: { user_id: userId, purpose, used_at: null }, data: { used_at: new Date() } });
}

// ── Password-reset tickets ───────────────────────────────────────────────

const RESET_TICKET_MINUTES = 10;
const RESET_TICKET_TYPE = "password-reset";

/** Issued after a correct reset code. Lets the holder set a new password once, within 10 minutes. */
export function createResetTicket(user) {
  return {
    resetToken: jwt.sign({ typ: RESET_TICKET_TYPE, sub: String(user.id), tv: user.token_version }, config.jwt.secret, {
      algorithm: "HS256",
      expiresIn: `${RESET_TICKET_MINUTES}m`,
    }),
    expiresInMinutes: RESET_TICKET_MINUTES,
  };
}

/** Returns { userId, tokenVersion } for a valid, unexpired ticket, otherwise null. */
export function readResetTicket(ticket) {
  try {
    const payload = jwt.verify(String(ticket || ""), config.jwt.secret, { algorithms: ["HS256"] });
    if (payload.typ !== RESET_TICKET_TYPE) return null;
    return { userId: Number(payload.sub), tokenVersion: payload.tv };
  } catch {
    return null;
  }
}
