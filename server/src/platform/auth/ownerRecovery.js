// Owner emergency recovery (terminal only: scripts/platform/recover-owner.js). There is NO
// HTTP route for this, on purpose: only someone with shell access to the server and its
// database credentials can run it.
//
// In one transaction: the owner's 2FA secret is removed and 2FA turned off, every recovery
// code is deleted, every Admin Portal session of the owner ends (token_version), the code
// lock is cleared, and a new one-time enrolment PIN (30 minutes) is issued. The owner then
// signs in with their PASSWORD + this PIN and enrols a new authenticator. The action is
// written to the audit log with the operator's name and reason (never the PIN).
import prisma from "../../utils/prisma.js";
import bcrypt from "bcryptjs";
import { normaliseEmail, checkNewPassword } from "../../utils/validation.js";
import * as pins from "./enrollmentPin.js";
import * as loginLimits from "./loginLimits.js";

export class RecoveryRefused extends Error {}

/** The current platform owner, checked against the email typed by the operator. */
export async function findOwner(email, { passwordLost = false } = {}) {
  const owner = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" } });
  if (!owner) throw new RecoveryRefused("This database has no platform owner. Nothing to recover.");
  if (owner.email !== normaliseEmail(email)) throw new RecoveryRefused("That email is not the platform owner's email. Nothing was changed.");
  if (!owner.password_hash && !passwordLost) throw new RecoveryRefused("The owner account has no password, so it couldn't finish enrolment. Use --with-password to set one in the same recovery. Nothing was changed.");
  if (!owner.email_verified_at) throw new RecoveryRefused("The owner account's email isn't verified. Nothing was changed.");
  if (owner.suspended_at) throw new RecoveryRefused("The owner account is suspended. Nothing was changed.");
  return owner;
}

/**
 * Returns { pin, expiresAt, recoveryCodesInvalidated }. The PIN is never stored or logged.
 * `newPassword` (optional): full emergency recovery when the password is ALSO lost. It is set in
 * the same transaction as the authenticator reset, so the password is never changed without the
 * authenticator being recovered first; platform access still needs a new authenticator (PIN).
 */
export async function recoverOwner({ email, operator, reason, host, newPassword = null }) {
  const owner = await findOwner(email, { passwordLost: !!newPassword });
  const passwordHash = newPassword ? await bcrypt.hash(checkNewPassword(newPassword), 12) : null;
  // Keep the recovery atomic while allowing for Neon connection and query latency.
  const result = await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw`SELECT id, email, role FROM "User" WHERE id = ${owner.id} FOR UPDATE`;
    if (!locked || locked.role !== "PLATFORM_OWNER" || locked.email !== owner.email) {
      throw new RecoveryRefused("The owner account changed while this was running. Nothing was changed.");
    }
    const r = await pins.resetTwoFactor(tx, owner.id);
    if (passwordHash) await tx.user.update({ where: { id: owner.id }, data: { password_hash: passwordHash } });
    await tx.webAuthnCredential.updateMany({ where: { user_id: owner.id, revoked_at: null }, data: { revoked_at: new Date() } });
    await tx.auditLog.create({
      data: {
        actor_id: null,
        actor_role: "SYSTEM",
        actor_label: `terminal: ${operator}`,
        action: "platform.owner.recovered",
        target_type: "User",
        target_id: String(owner.id),
        reason,
        details: {
          via: "terminal",
          host: host || null,
          had_two_factor: !!owner.totp_enabled_at,
          recovery_codes_invalidated: r.recoveryCodesInvalidated,
          sessions_ended: true,
          password_replaced: !!passwordHash,
          pin_valid_minutes: pins.PIN_MINUTES,
        },
      },
    });
    return r;
  }, { maxWait: 10_000, timeout: 30_000 });
  // A distributed password attack must not keep the owner out after recovery.
  await loginLimits.clearEmail(owner.email).catch(() => {});
  return result;
}
