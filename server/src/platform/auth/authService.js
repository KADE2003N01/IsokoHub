// Admin Portal sign-in: password -> two-factor (setup the first time) -> platform session.
//
// Rules:
// - Only PLATFORM_OWNER / PLATFORM_ADMIN accounts; an admin's PlatformAdmin row must be ACTIVE.
// - Suspended accounts are refused at every step (checked again on each request by the guard).
// - No platform session exists without an enrolled authenticator: an account without 2FA can
//   only reach the setup step. A session is issued without a code only when the owner relaxed
//   the sign-in policy for that role (loginPolicy.js); it is password-only and limited there.
// - Wrong email/password and non-platform accounts get the same generic answer.
// - Recovery codes: shown once, stored as keyed hashes, each works once, every use audited.
// - A password reset never touches the two-factor secret or the recovery codes.
import bcrypt from "bcryptjs";
import QRCode from "qrcode";
import prisma from "../../utils/prisma.js";
import { config } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";
import { cleanEmail } from "../../utils/validation.js";
import * as totp from "./totp.js";
import * as audit from "../audit.js";
import * as mfa from "./mfaState.js";
import * as loginLimits from "./loginLimits.js";
import * as pins from "./enrollmentPin.js";
import * as webauthn from "./webauthn.js";
import * as temporaryTwoFactor from "./temporaryTwoFactor.js";
import * as loginPolicy from "./loginPolicy.js";
import * as authTokens from "../../services/authTokens.js";
import { createMfaTicket, createPlatformSession, readMfaTicket } from "./session.js";
import * as unlocks from "./unlocks.js";
import { effectivePermissions, ADMIN_WITH_PERMISSIONS } from "../permissions.js";
import { routineReasonsOptional } from "../reasons.js";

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

const WITH_ADMIN = { platform_admin: ADMIN_WITH_PERMISSIONS };
export { WITH_ADMIN };
const AWAITING_ACTIVATION = () =>
  new AppError("Your onboarding is complete. The platform owner still has to activate your access; you'll be able to sign in after that.", 403, "PLATFORM_AWAITING_ACTIVATION");

/** Why this account can't use the portal right now, or null if it can. */
export function accessProblem(user) {
  if (!user || !PLATFORM_ROLES.includes(user.role)) return "NOT_PLATFORM";
  if (!user.email_verified_at) return "NOT_VERIFIED";
  if (user.suspended_at) return "SUSPENDED";
  if (user.role === "PLATFORM_ADMIN" && user.platform_admin?.status === "PENDING_ONBOARDING") return "ONBOARDING";
  if (user.role === "PLATFORM_ADMIN" && user.platform_admin?.status !== "ACTIVE") return "ADMIN_INACTIVE";
  return null;
}

/** An appointed administrator still onboarding: may set up 2FA, never gets a session. */
const isOnboarding = (user) => accessProblem(user) === "ONBOARDING";

/** Effective permissions: responsibilities ∪ individual grants, known keys only (permissions.js). */
export function permissionsOf(user) {
  return effectivePermissions(user);
}

const destinationOf = (user) => (user.role === "PLATFORM_OWNER" ? "/owner" : "/admin");
const actorOf = (user) => audit.actorOf(user);

// ── Wrong-code throttling and replay protection: persistent, see mfaState.js ──
async function noteFailureAndAudit(user, req) {
  const { lockedNow } = await mfa.noteFailure(user.id);
  if (lockedNow) {
    await audit.record({ actor: actorOf(user), action: "platform.codes.locked", target: { type: "User", id: user.id }, details: { minutes: mfa.LOCK_MINUTES }, req });
  }
}

/** Checks a TOTP code for this user. Throws on a wrong/reused code (and counts it). Also used by terminal commands (owner approval). */
export async function checkTotp(user, code, req, context) {
  await mfa.assertNotLocked(user.id);
  let secret;
  try {
    secret = totp.decryptSecret(user.totp_secret_enc);
  } catch {
    throw new AppError("Two-factor isn't set up correctly for this account. Contact the platform owner.", 409, "PLATFORM_2FA_UNREADABLE");
  }
  const step = totp.verifyCode(secret, code);
  // A code is accepted only if its time step is newer than the last accepted one (no replay).
  if (step === null || !(await mfa.claimTotpStep(user.id, step))) {
    await audit.record({ actor: actorOf(user), action: "platform.2fa.failed", target: { type: "User", id: user.id }, details: { context }, req });
    await noteFailureAndAudit(user, req);
    throw WRONG_CODE();
  }
  await mfa.clearFailures(user.id);
}

/** The one-time enrolment PIN, when one is pending (after a 2FA reset). */
async function checkPin(user, pin, req) {
  await pins.checkPin(user.id, pin, async () => {
    await audit.record({ actor: actorOf(user), action: "platform.enrollment_pin.failed", target: { type: "User", id: user.id }, req });
    await noteFailureAndAudit(user, req);
  });
}

// ── Step 1: password ──
const ACCOUNT_ID = /^[1-9][0-9]{7}$/;
export async function login(input, req) {
  assertConfigured();
  // Sign in with an email or with the 8-digit Account ID (administrators appointed without a
  // sign-in email of their own have only the Account ID). Same checks either way.
  const raw = typeof input?.email === "string" ? input.email.trim() : "";
  let user;
  if (ACCOUNT_ID.test(raw)) {
    user = await prisma.user.findUnique({ where: { user_ref: raw }, include: WITH_ADMIN });
  } else {
    let email;
    try { email = cleanEmail(raw); }
    catch { throw new AppError("Enter your email or your 8-digit Account ID.", 400, "EMAIL_INVALID"); }
    user = await prisma.user.findFirst({
      where: {
        role: { in: PLATFORM_ROLES },
        OR: [
          { email },
          { platform_admin: { is: { signin_email: email } } },
        ],
      },
      include: WITH_ADMIN,
    });
  }
  const password = typeof input?.password === "string" ? input.password : "";
  if (!password) throw new AppError("Enter your password", 400, "PASSWORD_REQUIRED");

  await loginLimits.assertLoginAllowed(req);

  const passwordOk = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH); // same timing either way
  const isPlatform = user && PLATFORM_ROLES.includes(user.role);

  if (!isPlatform || !user.password_hash || !passwordOk) {
    await loginLimits.noteLoginFailure(req);
    if (isPlatform) {
      await audit.record({ actor: actorOf(user), action: "platform.login.failed", target: { type: "User", id: user.id }, details: { reason: "password" }, req });
    }
    throw GENERIC();
  }

  await loginLimits.noteLoginSuccess(req);
  const problem = accessProblem(user);
  if (problem === "NOT_VERIFIED") throw GENERIC();
  if (problem && problem !== "ONBOARDING") {
    await audit.record({ actor: actorOf(user), action: "platform.login.refused", target: { type: "User", id: user.id }, details: { reason: problem }, req });
    throw DISABLED();
  }

  // Role-wide sign-in policy (loginPolicy.js): when the owner relaxed it for this role, an
  // enrolled account signs in with the password alone. The session is password-only (mfa = 0):
  // it ends when the policy is enforced again, and sensitive actions still ask for a code.
  if (user.totp_enabled_at && !isOnboarding(user)) {
    const decision = await loginPolicy.passwordOnlyDecision(user);
    // An account whose codes are locked (5 wrong codes) stays locked while its role's policy is
    // relaxed: password-only sign-in must not be a way around the lock. Same message and
    // duration as the code step; the lock ends on its own after mfaState.LOCK_MINUTES.
    if (decision.allowed && (await mfa.isLocked(user.id))) {
      await audit.record({
        actor: actorOf(user),
        action: "platform.login.refused",
        target: { type: "User", id: user.id },
        details: { reason: "code_lockout", policy_relaxed: true },
        req,
      });
      throw mfa.LOCKED();
    }
    if (decision.allowed) {
      await audit.record({
        actor: actorOf(user),
        action: "platform.login.success",
        target: { type: "User", id: user.id },
        details: { method: "password_only_policy", step_up_required_for_sensitive_actions: true },
        req,
      });
      return { token: createPlatformSession(user, 0), destination: destinationOf(user), passwordOnly: true };
    }
    if (decision.reason === "recent_password_reset") {
      await audit.record({
        actor: actorOf(user),
        action: "platform.login.two_factor_required",
        target: { type: "User", id: user.id },
        details: { reason: "recent_password_reset", hours: loginPolicy.RESET_LOCK_HOURS, policy_relaxed: true },
        req,
      });
    }
  }

  if (user.totp_enabled_at && await temporaryTwoFactor.isSuspended(user.id)) {
    await audit.record({
      actor: actorOf(user),
      action: "platform.login.success",
      target: { type: "User", id: user.id },
      details: { method: "password_during_temporary_2fa_suspension", sensitive_operations_restricted: true },
      req,
    });
    return { token: createPlatformSession(user, 0), destination: destinationOf(user), temporaryTwoFactorSuspension: true };
  }

  const step = user.totp_enabled_at ? "verify" : "setup";
  // After a 2FA reset, setup also needs the one-time enrolment PIN.
  const pinRequired = step === "setup" && (await pins.isPending(user.id));
  const securityKeys = step === "verify" ? await prisma.webAuthnCredential.count({ where: { user_id: user.id, revoked_at: null } }) : 0;
  return { step, ticket: createMfaTicket(user, step), ...(pinRequired && { pinRequired }), ...(securityKeys > 0 && { securityKeyAvailable: true }) };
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
  if (problem && problem !== "ONBOARDING") throw DISABLED();
  if (step === "acknowledge" && (problem !== "ONBOARDING" || !user.totp_enabled_at)) throw TICKET_EXPIRED();
  if (step === "setup" && user.totp_enabled_at) throw new AppError("Two-factor is already set up. Please sign in again.", 409, "PLATFORM_2FA_ALREADY_SET");
  if (step === "verify" && !user.totp_enabled_at) throw TICKET_EXPIRED();
  return user;
}

// ── Step 2a (first time): two-factor setup ──
/** Creates (or replaces, until confirmed) the pending secret and returns what the app needs. */
export async function startSetup(input, req) {
  const user = await ticketUser(input?.ticket, "setup");
  await checkPin(user, input?.pin, req);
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
  const pinPending = await pins.isPending(user.id);
  if (pinPending) await checkPin(user, input?.pin, req);
  await checkTotp(user, input?.code, req, "setup");

  const codes = totp.newRecoveryCodes(RECOVERY_CODE_COUNT);
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({ where: { id: user.id, totp_enabled_at: null }, data: { totp_enabled_at: now } });
    if (count !== 1) throw new AppError("Two-factor is already set up. Please sign in again.", 409, "PLATFORM_2FA_ALREADY_SET");
    // Single use: the PIN is consumed with the enrolment, or the enrolment doesn't happen.
    if (pinPending && !(await pins.consumePin(tx, user.id, input?.pin))) throw pins.PIN_EXPIRED();
    await tx.recoveryCode.deleteMany({ where: { user_id: user.id } });
    await tx.recoveryCode.createMany({ data: codes.map((c) => ({ user_id: user.id, code_hash: totp.hashRecoveryCode(user.id, c) })) });
    await audit.record({ actor: actorOf(user), action: "platform.2fa.enrolled", target: { type: "User", id: user.id }, details: { recovery_codes: codes.length, ...(pinPending && { after_reset: true }) }, req }, tx);
    if (!isOnboarding(user)) {
      await audit.record({ actor: actorOf(user), action: "platform.login.success", target: { type: "User", id: user.id }, details: { method: "totp_setup" }, req }, tx);
    }
  });

  // Onboarding administrators get their codes, then must confirm they saved them; no session.
  if (isOnboarding(user)) return { recoveryCodes: codes, step: "acknowledge", ticket: createMfaTicket(user, "acknowledge"), onboarding: true };
  return { token: createPlatformSession(user), destination: destinationOf(user), recoveryCodes: codes };
}

// ── Step 2b: two-factor code ──
export async function verify(input, req) {
  const user = await ticketUser(input?.ticket, "verify");
  await checkTotp(user, input?.code, req, "login");
  if (isOnboarding(user)) return onboardingNext(user);
  await audit.record({ actor: actorOf(user), action: "platform.login.success", target: { type: "User", id: user.id }, details: { method: "totp" }, req });
  return { token: createPlatformSession(user), destination: destinationOf(user) };
}

/** Step 2b alternative: a one-time recovery code instead of the authenticator. */
export async function useRecoveryCode(input, req) {
  const user = await ticketUser(input?.ticket, "verify");
  await mfa.assertNotLocked(user.id);
  const hash = totp.hashRecoveryCode(user.id, input?.code);
  // Conditional update: a code can only be marked used once, even in a race.
  const { count } = await prisma.recoveryCode.updateMany({ where: { user_id: user.id, code_hash: hash, used_at: null }, data: { used_at: new Date() } });
  if (count !== 1) {
    await audit.record({ actor: actorOf(user), action: "platform.recovery_code.failed", target: { type: "User", id: user.id }, req });
    await noteFailureAndAudit(user, req);
    throw WRONG_RECOVERY();
  }
  await mfa.clearFailures(user.id);
  if (isOnboarding(user)) return onboardingNext(user);
  const left = await prisma.recoveryCode.count({ where: { user_id: user.id, used_at: null } });
  await audit.record({ actor: actorOf(user), action: "platform.recovery_code.used", target: { type: "User", id: user.id }, details: { codes_left: left }, req });
  await audit.record({ actor: actorOf(user), action: "platform.login.success", target: { type: "User", id: user.id }, details: { method: "recovery_code" }, req });
  return { token: createPlatformSession(user), destination: destinationOf(user), recoveryCodesLeft: left };
}

/** Public password reset using an already-enrolled authenticator, without signing in. */
export async function startPasswordResetWithTotp(input, req) {
  assertConfigured();
  const raw = typeof input?.identifier === "string" ? input.identifier.trim() : "";
  const byId = /^[1-9][0-9]{7}$/.test(raw);
  let user = null;
  try {
    if (byId) {
      user = await prisma.user.findUnique({ where: { user_ref: raw }, include: WITH_ADMIN });
    } else {
      const email = cleanEmail(raw);
      user = await prisma.user.findFirst({
        where: {
          role: { in: PLATFORM_ROLES },
          OR: [{ email }, { platform_admin: { is: { signin_email: email } } }],
        },
        include: WITH_ADMIN,
      });
    }
  } catch {
    // Use the same answer for malformed identifiers, unknown accounts and invalid codes.
  }
  const eligible = user && PLATFORM_ROLES.includes(user.role) && user.totp_enabled_at && !accessProblem(user);
  if (!eligible) {
    // Do a TOTP calculation here as well, so an unknown account isn't an instant response.
    totp.verifyCode(Buffer.alloc(20), input?.code);
    throw new AppError("We couldn't verify that account and authenticator code. Check them and try again.", 400, "PLATFORM_RESET_INVALID");
  }
  try {
    await checkTotp(user, input?.code, req, "password_reset");
    await audit.record({
      actor: actorOf(user), action: "platform.password.reset_totp_verified",
      target: { type: "User", id: user.id }, details: { method: "authenticator" }, req,
    });
    return authTokens.createResetTicket(user);
  } catch {
    // Keep account state and code correctness out of the public response.
    throw new AppError("We couldn't verify that account and authenticator code. Check them and try again.", 400, "PLATFORM_RESET_INVALID");
  }
}

// ── Onboarding (appointed administrators) ──
/** After a correct code: confirm the recovery codes are saved, or wait for the owner. */
function onboardingNext(user) {
  if (!user.platform_admin.recovery_codes_acknowledged_at) return { step: "acknowledge", ticket: createMfaTicket(user, "acknowledge"), onboarding: true };
  throw AWAITING_ACTIVATION();
}

/** The new administrator confirms they stored their recovery codes. Still no session. */
export async function acknowledgeRecoveryCodes(input, req) {
  const user = await ticketUser(input?.ticket, "acknowledge");
  if (input?.confirmed !== true) throw new AppError("Confirm that you saved your recovery codes somewhere safe.", 400, "CONFIRMATION_REQUIRED");
  const unused = await prisma.recoveryCode.count({ where: { user_id: user.id, used_at: null } });
  if (unused === 0) throw new AppError("No recovery codes to confirm. Sign in again.", 409, "PLATFORM_NO_RECOVERY_CODES");
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.platformAdmin.updateMany({
      where: { user_id: user.id, status: "PENDING_ONBOARDING", recovery_codes_acknowledged_at: null },
      data: { recovery_codes_acknowledged_at: new Date() },
    });
    if (count === 1) await audit.record({ actor: actorOf(user), action: "admin.onboarding.recovery_codes_acknowledged", target: { type: "User", id: user.id }, req }, tx);
  });
  return { awaitingActivation: true, message: "Onboarding complete. The platform owner will now activate your access." };
}

// ── Signed in ──
export async function me(platform) {
  // Independent reads: fetched together (one round trip of waiting instead of four).
  const [left, securityKeys, unlockList, routineReasonOptional, policies] = await Promise.all([
    prisma.recoveryCode.count({ where: { user_id: platform.id, used_at: null } }),
    prisma.webAuthnCredential.count({ where: { user_id: platform.id, revoked_at: null } }),
    unlocks.summary(platform.unlocks, platform.sessionExp),
    routineReasonsOptional(),
    // The guard already read the policies for this request; reuse them when present.
    platform.loginPolicies ? Promise.resolve(platform.loginPolicies) : loginPolicy.current(),
  ]);
  const u = platform.user;
  const own = policies[u.role] ?? { required: true, until: null, indefinite: false };
  return {
    user: { id: u.id, userRef: u.user_ref, name: u.name, email: u.email, role: u.role, avatarUrl: u.avatar_url || null },
    isOwner: platform.isOwner,
    permissions: platform.permissions,
    responsibilities: (u.platform_admin?.responsibilities || []).map((r) => r.responsibility.name),
    twoFactorEnabledAt: u.totp_enabled_at,
    recoveryCodesLeft: left,
    securityKeys,
    actionTwoFactorRequired: u.action_2fa_required,
    // Owner setting: routine actions may be saved without a written reason (platform/reasons.js).
    routineReasonOptional,
    // When the authenticator (or a security key / recovery code) was last confirmed in this
    // session; null for a password-only session (mfa = 0 is not a time).
    verifiedAt: platform.mfaAt > 0 ? new Date(platform.mfaAt * 1000).toISOString() : null,
    // "two_factor": a second factor was confirmed in this session. "password": password only
    // (relaxed sign-in policy or a temporary per-account suspension); sensitive actions still ask.
    sessionAssurance: platform.mfaAt > 0 ? "two_factor" : "password",
    // The sign-in policy for this account's own role (loginPolicy.js), read fresh.
    loginTwoFactor: { required: own.required, relaxedUntil: own.until, indefinite: own.indefinite },
    temporaryTwoFactorSuspension: !!platform.temporaryTwoFactorSuspension,
    unlocks: unlockList,
    destination: destinationOf(u),
  };
}

/** Ends every platform session of this account (token_version bump). */
export async function logout(platform, req) {
  await prisma.user.update({ where: { id: platform.id }, data: { token_version: { increment: 1 } } });
  await audit.record({ actor: audit.actorOf(platform), action: "platform.logout", target: { type: "User", id: platform.id }, req });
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
      { actor: audit.actorOf(platform), action: "platform.recovery_codes.regenerated", target: { type: "User", id: platform.id }, details: { new_codes: codes.length, unused_codes_invalidated: unused }, req },
      tx,
    );
    return unused;
  });
  return { recoveryCodes: codes, recoveryCodesLeft: codes.length, invalidated: replaced };
}

/** Fresh two-factor code for sensitive actions: returns a new session with a new `mfa` time. */
/** The kind a step-up unlocks: a known kind, or null (older clients: no kind unlocked). */
function kindOf(input) {
  const k = input?.kind == null ? null : String(input.kind);
  if (k !== null && !unlocks.isKind(k)) throw new AppError("Unknown action.", 400, "VALIDATION");
  return k;
}

/** New session token: kinds still unlocked are kept, `kind` (if any) is unlocked from now. */
async function unlockedSession(platform, kind) {
  const now = Date.now();
  const kept = await unlocks.stillValid(platform.unlocks);
  if (kind) kept[kind] = Math.floor(now / 1000);
  return { token: createPlatformSession(platform.user, now, kept), unlocks: await unlocks.summary(kept) };
}

export async function stepUp(platform, input, req) {
  const kind = kindOf(input);
  await checkTotp(platform.user, input?.code, req, "step_up");
  await audit.record({ actor: audit.actorOf(platform), action: "platform.step_up", target: { type: "User", id: platform.id }, details: kind ? { kind } : undefined, req });
  return unlockedSession(platform, kind);
}

/** "Lock now": every unlocked kind ends; the session itself keeps its end time. */
export async function lock(platform, req) {
  await audit.record({ actor: audit.actorOf(platform), action: "platform.unlocks_locked", target: { type: "User", id: platform.id }, req });
  return { token: createPlatformSession(platform.user, platform.mfaAt * 1000, null, platform.sessionExp), unlocks: [] };
}

// ── Security keys (WebAuthn) as the second factor ──
/** Sign-in: options for the "verify" step (instead of the 6-digit code). */
export async function securityKeyOptions(input) {
  const user = await ticketUser(input?.ticket, "verify");
  return webauthn.authenticationOptions(user);
}

export async function verifySecurityKey(input, req) {
  const user = await ticketUser(input?.ticket, "verify");
  await webauthn.verifyAssertion(user, input?.response, req, "login");
  if (isOnboarding(user)) return onboardingNext(user);
  await audit.record({ actor: actorOf(user), action: "platform.login.success", target: { type: "User", id: user.id }, details: { method: "security_key" }, req });
  return { token: createPlatformSession(user), destination: destinationOf(user) };
}

export const stepUpKeyOptions = (platform) => webauthn.authenticationOptions(platform.user);

export async function stepUpWithKey(platform, input, req) {
  const kind = kindOf(input);
  await webauthn.verifyAssertion(platform.user, input?.response, req, "step_up");
  await audit.record({ actor: audit.actorOf(platform), action: "platform.step_up", target: { type: "User", id: platform.id }, details: { method: "security_key", ...(kind ? { kind } : {}) }, req });
  return unlockedSession(platform, kind);
}
