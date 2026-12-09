// Admin Portal sign-in: password -> two-factor (setup the first time) -> platform session.
//
// Rules:
// - Only PLATFORM_OWNER / PLATFORM_ADMIN accounts; an admin's PlatformAdmin row must be ACTIVE.
// - Suspended accounts are refused at every step (checked again on each request by the guard).
// - No platform session exists without a confirmed two-factor code: an account without
//   2FA can only reach the setup step.
// - Wrong email/password and non-platform accounts get the same generic answer.
// - Recovery codes: shown once, stored as keyed hashes, each works once, every use audited.
// - A password reset never touches the two-factor secret or the recovery codes.
import bcrypt from "bcryptjs";
import QRCode from "qrcode";
import prisma from "../utils/prisma.js";
import { config } from "../config/env.js";
import { AppError } from "../utils/errors.js";
import { cleanEmail } from "../utils/validation.js";
import * as totp from "./totp.js";
import * as audit from "./audit.js";
import { createMfaTicket, createPlatformSession, readMfaTicket } from "./session.js";
import { PERMISSIONS } from "./permissions.js";

export const PLATFORM_ROLES = ["PLATFORM_OWNER", "PLATFORM_ADMIN"];
const DUMMY_HASH = bcrypt.hashSync("platform-timing-equaliser", 12);
const RECOVERY_CODE_COUNT = 10;

const GENERIC = () =>
  new AppError("Email or password is incorrect, or this account can't use the Admin Portal.", 401, "PLATFORM_LOGIN_FAILED");
const DISABLED = () => new AppError("Admin Portal access for this account is suspended or revoked.", 403, "PLATFORM_ACCESS_DISABLED");
const TICKET_EXPIRED = () =>
  new AppError("This sign-in step has expired (it lasts 10 minutes). Please enter your email and password again.", 401, "PLATFORM_TICKET_EXPIRED");
// One message for wrong, expired, mistyped and already-used codes: it never tells a guesser
// which of these it was, but it gives a real user every likely fix.
const WRONG_CODE = () =>
  new AppError(
    "That code didn't work. Enter the 6-digit code your app shows right now: codes change every 30 seconds and each one works only once. If codes keep failing, set your phone's date and time to automatic.",
    400,
    "PLATFORM_CODE_INVALID",
  );
const WRONG_RECOVERY = () => new AppError("That recovery code isn't valid or has already been used.", 400, "PLATFORM_RECOVERY_INVALID");

export function assertConfigured() {
  if (!config.platform.enabled) {
    throw new AppError("Admin Portal sign-in isn't configured on this server yet.", 503, "PLATFORM_NOT_CONFIGURED");
  }
}

const WITH_ADMIN = { platform_admin: { select: { status: true, permissions: true } } };

/** Why this account can't use the portal right now, or null if it can. */
export function accessProblem(user) {
  if (!user || !PLATFORM_ROLES.includes(user.role)) return "NOT_PLATFORM";
  if (!user.email_verified_at) return "NOT_VERIFIED";
  if (user.suspended_at) return "SUSPENDED";
  if (user.role === "PLATFORM_ADMIN" && user.platform_admin?.status !== "ACTIVE") return "ADMIN_INACTIVE";
  return null;
}

export function permissionsOf(user) {
  if (user.role === "PLATFORM_OWNER") return Object.keys(PERMISSIONS);
  // Only known keys count, even if something unexpected was stored.
  return (user.platform_admin?.permissions || []).filter((p) => PERMISSIONS[p]);
}

const destinationOf = (user) => (user.role === "PLATFORM_OWNER" ? "/owner" : "/admin");
const actorOf = (user) => ({ id: user.id, role: user.role });

// ── Wrong-code throttling (per account, on top of the per-IP limits in the routes) ──
// In memory: fine for one API instance. 5 wrong codes in 15 minutes locks codes for 15 minutes.
const failures = new Map(); // userId -> { count, first, lockedUntil }
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60_000;

function assertNotLocked(userId) {
  const f = failures.get(userId);
  if (f?.lockedUntil && f.lockedUntil > Date.now()) {
    throw new AppError("Too many wrong codes. Wait 15 minutes and try again.", 429, "PLATFORM_CODE_LOCKED");
  }
}
/** Counts a wrong code. Returns true when this failure is the one that locks the account's codes. */
function noteFailure(userId) {
  const now = Date.now();
  let f = failures.get(userId);
  if (!f || now - f.first > WINDOW_MS) f = { count: 0, first: now, lockedUntil: 0 };
  f.count++;
  const locksNow = f.count === MAX_FAILS;
  if (f.count >= MAX_FAILS) f.lockedUntil = now + WINDOW_MS;
  failures.set(userId, f);
  return locksNow;
}
async function noteFailureAndAudit(user, req) {
  if (noteFailure(user.id)) {
    await audit.record({ actor: actorOf(user), action: "platform.codes.locked", target: { type: "User", id: user.id }, details: { minutes: WINDOW_MS / 60_000 }, req });
  }
}
const clearFailures = (userId) => failures.delete(userId);

// A code may be used once: remember recently accepted (user, time-step) pairs.
const usedSteps = new Map(); // "userId:step" -> expiry
function claimStep(userId, step) {
  const now = Date.now();
  for (const [k, exp] of usedSteps) if (exp < now) usedSteps.delete(k);
  const key = `${userId}:${step}`;
  if (usedSteps.has(key)) return false;
  usedSteps.set(key, now + 3 * 60_000);
  return true;
}

/** Checks a TOTP code for this user. Throws on a wrong/reused code (and counts it). */
async function checkTotp(user, code, req, context) {
  assertNotLocked(user.id);
  let secret;
  try {
    secret = totp.decryptSecret(user.totp_secret_enc);
  } catch {
    throw new AppError("Two-factor isn't set up correctly for this account. Contact the platform owner.", 409, "PLATFORM_2FA_UNREADABLE");
  }
  const step = totp.verifyCode(secret, code);
  if (step === null || !claimStep(user.id, step)) {
    await audit.record({ actor: actorOf(user), action: "platform.2fa.failed", target: { type: "User", id: user.id }, details: { context }, req });
    await noteFailureAndAudit(user, req);
    throw WRONG_CODE();
  }
  clearFailures(user.id);
}

// ── Step 1: password ──
export async function login(input, req) {
  assertConfigured();
  const email = cleanEmail(input?.email);
  const password = typeof input?.password === "string" ? input.password : "";
  if (!password) throw new AppError("Enter your password", 400, "PASSWORD_REQUIRED");

  const user = await prisma.user.findUnique({ where: { email }, include: WITH_ADMIN });
  const passwordOk = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH); // same timing either way
  const isPlatform = user && PLATFORM_ROLES.includes(user.role);

  if (!isPlatform || !user.password_hash || !passwordOk) {
    if (isPlatform) {
      await audit.record({ actor: actorOf(user), action: "platform.login.failed", target: { type: "User", id: user.id }, details: { reason: "password" }, req });
    }
    throw GENERIC();
  }

  const problem = accessProblem(user);
  if (problem === "NOT_VERIFIED") throw GENERIC();
  if (problem) {
    await audit.record({ actor: actorOf(user), action: "platform.login.refused", target: { type: "User", id: user.id }, details: { reason: problem }, req });
    throw DISABLED();
  }

  const step = user.totp_enabled_at ? "verify" : "setup";
  return { step, ticket: createMfaTicket(user, step) };
}

/** Loads and re-checks the account behind a sign-in ticket. */
async function ticketUser(ticket, step) {
  assertConfigured();
  const t = readMfaTicket(ticket);
  if (!t || t.step !== step) throw TICKET_EXPIRED();
  const user = await prisma.user.findUnique({ where: { id: t.id }, include: WITH_ADMIN });
  // token_version: a password change/reset or sign-out since the password step ends the ticket.
  if (!user || user.token_version !== t.tv) throw TICKET_EXPIRED();
  const problem = accessProblem(user);
  if (problem === "NOT_PLATFORM" || problem === "NOT_VERIFIED") throw TICKET_EXPIRED();
  if (problem) throw DISABLED();
  if (step === "setup" && user.totp_enabled_at) throw new AppError("Two-factor is already set up. Please sign in again.", 409, "PLATFORM_2FA_ALREADY_SET");
  if (step === "verify" && !user.totp_enabled_at) throw TICKET_EXPIRED();
  return user;
}

// ── Step 2a (first time): two-factor setup ──
/** Creates (or replaces, until confirmed) the pending secret and returns what the app needs. */
export async function startSetup(input) {
  const user = await ticketUser(input?.ticket, "setup");
  const secret = totp.newSecret();
  // Only while totp_enabled_at is still null: a confirmed secret is never replaced here.
  const { count } = await prisma.user.updateMany({
    where: { id: user.id, totp_enabled_at: null },
    data: { totp_secret_enc: totp.encryptSecret(secret) },
  });
  if (count !== 1) throw new AppError("Two-factor is already set up. Please sign in again.", 409, "PLATFORM_2FA_ALREADY_SET");
  // Each call makes a NEW secret: an interrupted setup simply starts over, and an older
  // QR code (or key) that was scanned but never confirmed stops working.
  const accountLabel = user.role === "PLATFORM_OWNER" ? "Platform Owner" : "Platform Admin";
  const url = totp.otpauthUrl(secret, accountLabel);
  return {
    otpauthUrl: url,
    // Error correction "M" and a 4-module quiet zone: what phone scanners read most reliably.
    qrDataUrl: await QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 4, width: 240 }),
    manualKey: totp.base32Encode(secret).replace(/(.{4})/g, "$1 ").trim(),
    issuer: totp.ISSUER,
    accountLabel,
    type: "Time-based (TOTP)",
    digits: 6,
    period: 30,
    ticketMinutes: 10,
  };
}

/** Confirms the first code, turns 2FA on, creates recovery codes (shown once) and signs in. */
export async function confirmSetup(input, req) {
  const user = await ticketUser(input?.ticket, "setup");
  if (!user.totp_secret_enc) throw new AppError("Start the two-factor setup first.", 400, "PLATFORM_2FA_NOT_STARTED");
  await checkTotp(user, input?.code, req, "setup");

  const codes = totp.newRecoveryCodes(RECOVERY_CODE_COUNT);
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({ where: { id: user.id, totp_enabled_at: null }, data: { totp_enabled_at: now } });
    if (count !== 1) throw new AppError("Two-factor is already set up. Please sign in again.", 409, "PLATFORM_2FA_ALREADY_SET");
    await tx.recoveryCode.deleteMany({ where: { user_id: user.id } });
    await tx.recoveryCode.createMany({ data: codes.map((c) => ({ user_id: user.id, code_hash: totp.hashRecoveryCode(user.id, c) })) });
    await audit.record({ actor: actorOf(user), action: "platform.2fa.enrolled", target: { type: "User", id: user.id }, details: { recovery_codes: codes.length }, req }, tx);
    await audit.record({ actor: actorOf(user), action: "platform.login.success", target: { type: "User", id: user.id }, details: { method: "totp_setup" }, req }, tx);
  });

  return { token: createPlatformSession(user), destination: destinationOf(user), recoveryCodes: codes };
}

// ── Step 2b: two-factor code ──
export async function verify(input, req) {
  const user = await ticketUser(input?.ticket, "verify");
  await checkTotp(user, input?.code, req, "login");
  await audit.record({ actor: actorOf(user), action: "platform.login.success", target: { type: "User", id: user.id }, details: { method: "totp" }, req });
  return { token: createPlatformSession(user), destination: destinationOf(user) };
}

/** Step 2b alternative: a one-time recovery code instead of the authenticator. */
export async function useRecoveryCode(input, req) {
  const user = await ticketUser(input?.ticket, "verify");
  assertNotLocked(user.id);
  const hash = totp.hashRecoveryCode(user.id, input?.code);
  // Conditional update: a code can only be marked used once, even in a race.
  const { count } = await prisma.recoveryCode.updateMany({ where: { user_id: user.id, code_hash: hash, used_at: null }, data: { used_at: new Date() } });
  if (count !== 1) {
    await audit.record({ actor: actorOf(user), action: "platform.recovery_code.failed", target: { type: "User", id: user.id }, req });
    await noteFailureAndAudit(user, req);
    throw WRONG_RECOVERY();
  }
  clearFailures(user.id);
  const left = await prisma.recoveryCode.count({ where: { user_id: user.id, used_at: null } });
  await audit.record({ actor: actorOf(user), action: "platform.recovery_code.used", target: { type: "User", id: user.id }, details: { codes_left: left }, req });
  await audit.record({ actor: actorOf(user), action: "platform.login.success", target: { type: "User", id: user.id }, details: { method: "recovery_code" }, req });
  return { token: createPlatformSession(user), destination: destinationOf(user), recoveryCodesLeft: left };
}

// ── Signed in ──
export async function me(platform) {
  const left = await prisma.recoveryCode.count({ where: { user_id: platform.id, used_at: null } });
  const u = platform.user;
  return {
    user: { id: u.id, name: u.name, email: u.email, role: u.role },
    isOwner: platform.isOwner,
    permissions: platform.permissions,
    twoFactorEnabledAt: u.totp_enabled_at,
    recoveryCodesLeft: left,
    verifiedAt: new Date(platform.mfaAt * 1000).toISOString(),
    destination: destinationOf(u),
  };
}

/** Ends every platform session of this account (token_version bump). */
export async function logout(platform, req) {
  await prisma.user.update({ where: { id: platform.id }, data: { token_version: { increment: 1 } } });
  await audit.record({ actor: { id: platform.id, role: platform.role }, action: "platform.logout", target: { type: "User", id: platform.id }, req });
  return { message: "Signed out" };
}

/**
 * New recovery codes. Needs a signed-in session AND a current authenticator code in the same
 * request (a recovery code is not accepted here). Every earlier code stops working; only
 * hashes are stored; the new codes are returned once and never logged or audited.
 */
export async function regenerateRecoveryCodes(platform, input, req) {
  await checkTotp(platform.user, input?.code, req, "recovery_regenerate");
  const codes = totp.newRecoveryCodes(RECOVERY_CODE_COUNT);
  const replaced = await prisma.$transaction(async (tx) => {
    // Row lock: two regenerations at once can't leave both sets valid.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${platform.id} FOR UPDATE`;
    const unused = await tx.recoveryCode.count({ where: { user_id: platform.id, used_at: null } });
    await tx.recoveryCode.deleteMany({ where: { user_id: platform.id } });
    await tx.recoveryCode.createMany({ data: codes.map((c) => ({ user_id: platform.id, code_hash: totp.hashRecoveryCode(platform.id, c) })) });
    await audit.record(
      { actor: { id: platform.id, role: platform.role }, action: "platform.recovery_codes.regenerated", target: { type: "User", id: platform.id }, details: { new_codes: codes.length, unused_codes_invalidated: unused }, req },
      tx,
    );
    return unused;
  });
  return { recoveryCodes: codes, recoveryCodesLeft: codes.length, invalidated: replaced };
}

/** Fresh two-factor code for sensitive actions: returns a new session with a new `mfa` time. */
export async function stepUp(platform, input, req) {
  await checkTotp(platform.user, input?.code, req, "step_up");
  await audit.record({ actor: { id: platform.id, role: platform.role }, action: "platform.step_up", target: { type: "User", id: platform.id }, req });
  return { token: createPlatformSession(platform.user) };
}
