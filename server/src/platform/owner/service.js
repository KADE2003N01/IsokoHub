// Platform Owner: status and security operations. Owner-only (portal) or terminal.
//
// Kept separate on purpose (D3):
//   password reset            owner:password-reset         needs the Owner's CURRENT code
//   recovery-code regeneration owner:recovery-codes:regenerate  needs the Owner's current code
//   authenticator recovery    owner:recover                identity check + PIN (ownerRecovery.js)
//   full emergency recovery   owner:recover --with-password  same, plus a new password in the
//                             same transaction; platform access still needs a NEW authenticator.
// Nothing here can create, replace or transfer the owner, and none of it has an HTTP route
// except read-only status and "end my sessions".
import bcrypt from "bcryptjs";
import prisma from "../../utils/prisma.js";
import { config } from "../../config/env.js";
import * as audit from "../audit.js";
import * as totp from "../auth/totp.js";
import * as pins from "../auth/enrollmentPin.js";
import * as mfa from "../auth/mfaState.js";
import * as loginLimits from "../auth/loginLimits.js";
import { checkNewPassword } from "../../utils/validation.js";
import { authorize, auditActor, auditDetails, parseReason, CONFLICT } from "../actors.js";
import { preflight } from "../admins/provisioning.js";
import { securitySummary } from "../auditQuery.js";
import { AppError } from "../../utils/errors.js";

const RECOVERY_CODE_COUNT = 10;

async function theOwner() {
  const owner = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" } });
  if (!owner) throw new AppError("This database has no platform owner.", 404, "NO_OWNER");
  return owner;
}

export async function status(actor) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  const o = await theOwner();
  const [codes, keys, lastLogins] = await Promise.all([
    prisma.recoveryCode.count({ where: { user_id: o.id, used_at: null } }),
    prisma.webAuthnCredential.count({ where: { user_id: o.id, revoked_at: null } }),
    prisma.auditLog.findMany({ where: { target_id: String(o.id), action: { in: ["platform.login.success", "platform.login.failed", "platform.logout", "owner.sessions_ended"] } }, orderBy: { id: "desc" }, take: 10, select: { action: true, created_at: true, ip: true, details: true } }),
  ]);
  return {
    owner: {
      id: o.id,
      name: o.name,
      email: o.email,
      emailVerified: !!o.email_verified_at,
      suspended: !!o.suspended_at,
      hasPassword: !!o.password_hash,
      twoFactorEnabled: !!o.totp_enabled_at,
      twoFactorEnabledAt: o.totp_enabled_at,
      recoveryCodesLeft: codes,
      securityKeys: keys,
      enrollmentPinPending: await pins.isPending(o.id),
      codesLocked: await mfa.isLocked(o.id),
      createdAt: o.created_at,
    },
    // Sessions are signed tokens (no server-side list): what can be shown is the recent sign-in
    // history and the session length. "End all sessions" invalidates every one at once.
    sessions: { lengthHours: config.platform.sessionHours, recent: lastLogins.map((l) => ({ action: l.action, at: l.created_at, ip: l.ip, method: l.details?.method ?? null })) },
  };
}

export async function securityStatus(actor) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  const [problems, owner, admins, locked, summary] = await Promise.all([
    preflight(prisma, { needKeys: true }),
    prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" }, select: { id: true, totp_enabled_at: true } }),
    prisma.platformAdmin.groupBy({ by: ["status"], _count: true }),
    prisma.platformAuthState.count({ where: { locked_until: { gt: new Date() } } }),
    securitySummary(actor),
  ]);
  const activeNo2fa = await prisma.user.count({ where: { role: "PLATFORM_ADMIN", totp_enabled_at: null, platform_admin: { status: "ACTIVE" } } });
  return {
    database: { ok: problems.length === 0, problems },
    keysConfigured: config.platform.enabled,
    owner: owner ? { exists: true, twoFactorEnabled: !!owner.totp_enabled_at } : { exists: false },
    admins: Object.fromEntries(admins.map((a) => [a.status, a._count])),
    activeAdminsWithout2fa: activeNo2fa,
    accountsLockedNow: locked,
    last7Days: summary,
  };
}

/** Ends every Admin Portal session of the owner (removal: no code needed). */
export async function revokeSessions(actor, rawReason, req = null) {
  authorize(actor, { ownerOnly: true, kind: "remove" });
  const reason = parseReason(rawReason);
  const o = await theOwner();
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: o.id }, data: { token_version: { increment: 1 } } });
    await audit.record({ actor: auditActor(actor), action: "owner.sessions_ended", target: { type: "User", id: o.id }, reason, details: auditDetails(actor), req }, tx);
  });
  return { message: "Every Admin Portal session of the owner has ended." };
}

/**
 * Terminal: new owner password, with the owner's CURRENT authenticator code (actor.ownerVerified).
 * Ends every session. Two-factor is untouched, so the next sign-in still needs the code.
 */
export async function passwordReset(actor, newPassword, rawReason) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  if (actor.kind !== "terminal") throw new AppError("Use the terminal command for this.", 400, "TERMINAL_ONLY");
  const reason = parseReason(rawReason);
  const hash = await bcrypt.hash(checkNewPassword(newPassword), 12);
  const o = await theOwner();
  if (o.id !== actor.owner.id) throw CONFLICT("The owner changed while this was running. Nothing was changed.");
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: o.id }, data: { password_hash: hash, token_version: { increment: 1 } } });
    await audit.record({ actor: auditActor(actor), action: "owner.password_reset", target: { type: "User", id: o.id }, reason, details: auditDetails(actor, { sessions_ended: true, two_factor_unchanged: true }) }, tx);
  });
  await loginLimits.clearEmail(o.email).catch(() => {});
  return { message: "Owner password changed. Every owner session has ended; sign in with the new password and your authenticator." };
}

/** Terminal: new recovery codes (shown once), with the owner's current code. Old codes stop working. */
export async function regenerateRecoveryCodes(actor, rawReason) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  if (actor.kind !== "terminal") throw new AppError("Use the Admin Portal or the terminal command for this.", 400, "TERMINAL_ONLY");
  const reason = parseReason(rawReason);
  const o = await theOwner();
  if (!o.totp_enabled_at) throw CONFLICT("The owner hasn't set up two-factor yet; recovery codes come with that setup.");
  const codes = totp.newRecoveryCodes(RECOVERY_CODE_COUNT);
  const invalidated = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${o.id} FOR UPDATE`;
    const unused = await tx.recoveryCode.count({ where: { user_id: o.id, used_at: null } });
    await tx.recoveryCode.deleteMany({ where: { user_id: o.id } });
    await tx.recoveryCode.createMany({ data: codes.map((c) => ({ user_id: o.id, code_hash: totp.hashRecoveryCode(o.id, c) })) });
    await audit.record({ actor: auditActor(actor), action: "platform.recovery_codes.regenerated", target: { type: "User", id: o.id }, reason, details: auditDetails(actor, { new_codes: codes.length, unused_codes_invalidated: unused }) }, tx);
    return unused;
  });
  return { recoveryCodes: codes, invalidated };
}
