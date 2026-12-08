// One-time secrets sent by email, stored in the AuthToken table:
//   VERIFY_EMAIL    6-digit code, short-lived, max 5 wrong guesses
//   RESET_PASSWORD  long random link token, short-lived
// Only an HMAC of each secret is stored, so a database leak does not reveal usable codes.
// A new secret cancels the older unused ones of the same purpose, and each works once.
import crypto from "node:crypto";
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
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

// ── Email verification codes ──────────────────────────────────────────────

/** Creates a fresh 6-digit code. Throws 429 if the user asked too recently or too often. */
export async function createVerificationCode(userId) {
  const wait = await secondsUntilNextSend(userId, "VERIFY_EMAIL");
  if (wait) throw new AppError(`Please wait ${wait} seconds before asking for another code.`, 429, "RESEND_TOO_SOON");
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  await storeNewSecret(userId, "VERIFY_EMAIL", code, config.expiry.verifyCodeMinutes);
  return code;
}

/**
 * Uses the user's newest verification code. On success the code is spent and the
 * email marked verified in one transaction. Wrong guesses count toward the limit.
 */
export async function useVerificationCode(user, code) {
  const expired = new AppError("This code has expired. Request a new one.", 400, "CODE_EXPIRED");
  const token = await prisma.authToken.findFirst({
    where: { user_id: user.id, purpose: "VERIFY_EMAIL", used_at: null },
    orderBy: { created_at: "desc" },
  });
  if (!token || token.expires_at < new Date() || token.attempts >= MAX_CODE_ATTEMPTS) throw expired;

  if (!sameHash(token.token_hash, hashSecret("VERIFY_EMAIL", user.id, code))) {
    const { attempts } = await prisma.authToken.update({ where: { id: token.id }, data: { attempts: { increment: 1 } } });
    const left = MAX_CODE_ATTEMPTS - attempts;
    if (left <= 0) throw new AppError("Too many wrong attempts. Request a new code.", 400, "CODE_EXPIRED");
    throw new AppError(`That code is incorrect. ${left} ${left === 1 ? "attempt" : "attempts"} left.`, 400, "CODE_INCORRECT");
  }

  const now = new Date();
  const [spent, verifiedUser] = await prisma.$transaction([
    // used_at: null in the filter makes a second, simultaneous use match nothing.
    prisma.authToken.updateMany({ where: { id: token.id, used_at: null }, data: { used_at: now } }),
    prisma.user.update({ where: { id: user.id }, data: { email_verified_at: user.email_verified_at ?? now } }),
  ]);
  if (spent.count !== 1) throw expired;
  return verifiedUser;
}

// ── Password reset links ──────────────────────────────────────────────────

/** Creates a reset token, or returns null if one was sent too recently (the caller stays silent). */
export async function createResetToken(userId) {
  if (await secondsUntilNextSend(userId, "RESET_PASSWORD")) return null;
  const token = crypto.randomBytes(32).toString("base64url");
  // The user id travels inside the link so the hash can be recomputed on the way back.
  const linkToken = `${userId}.${token}`;
  await storeNewSecret(userId, "RESET_PASSWORD", token, config.expiry.resetLinkMinutes);
  return linkToken;
}

/** Finds the unexpired, unused reset token behind a link, or null. */
export async function findResetToken(linkToken) {
  const match = /^(\d+)\.([\w-]{43})$/.exec(String(linkToken || ""));
  if (!match) return null;
  const userId = Number(match[1]);
  const token = await prisma.authToken.findFirst({
    where: {
      user_id: userId,
      purpose: "RESET_PASSWORD",
      token_hash: hashSecret("RESET_PASSWORD", userId, match[2]),
      used_at: null,
      expires_at: { gt: new Date() },
    },
    include: { user: true },
  });
  return token;
}

/** Spends a reset token inside a transaction. Returns false if it was already used. */
export async function spendResetToken(tx, tokenId) {
  const { count } = await tx.authToken.updateMany({ where: { id: tokenId, used_at: null }, data: { used_at: new Date() } });
  return count === 1;
}
