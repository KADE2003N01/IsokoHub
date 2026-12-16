// "My profile" for platform accounts (the Owner and administrators): their OWN account only.
// Reuses the marketplace account rules (services/authService.js) for validation, so names,
// phones, addresses, photos and passwords follow one set of rules across IsokoHub.
// Role, responsibilities and two-factor remain on their existing protected flows.
import prisma from "../../utils/prisma.js";
import { AppError } from "../../utils/errors.js";
import * as account from "../../services/authService.js";
import * as audit from "../audit.js";

const PROFILE_FIELDS = ["name", "phone", "address"];

/** The signed-in platform account's own profile and a security summary (no secrets). */
export async function myProfile(platform) {
  const u = await prisma.user.findUnique({
    where: { id: platform.id },
    select: { id: true, user_ref: true, name: true, email: true, phone: true, address: true, avatar_url: true, role: true, created_at: true, password_hash: true, totp_enabled_at: true, action_2fa_required: true, platform_admin: { select: { signin_email: true, pending_signin_email: true, pending_signin_email_verified_at: true } } },
  });
  if (!u) throw new AppError("Account not found.", 404, "NOT_FOUND");
  const [recoveryCodesLeft, securityKeys] = await Promise.all([
    prisma.recoveryCode.count({ where: { user_id: u.id, used_at: null } }),
    prisma.webAuthnCredential.count({ where: { user_id: u.id, revoked_at: null } }),
  ]);
  return {
    profile: {
      userRef: u.user_ref,
      name: u.name,
      email: u.email,
      signInEmail: u.platform_admin?.signin_email ?? u.email,
      pendingEmail: u.platform_admin?.pending_signin_email ?? null,
      pendingEmailVerifiedAt: u.platform_admin?.pending_signin_email_verified_at ?? null,
      phone: u.phone,
      address: u.address,
      avatarUrl: u.avatar_url,
      role: u.role,
      memberSince: u.created_at,
      hasPassword: !!u.password_hash,
    },
    security: { twoFactorEnabledAt: u.totp_enabled_at, actionTwoFactorRequired: u.action_2fa_required, recoveryCodesLeft, securityKeys, verifiedAt: platform.mfaAt > 0 ? new Date(platform.mfaAt * 1000).toISOString() : null },
  };
}

export async function setActionTwoFactorRequired(platform, input = {}, req = null) {
  if (typeof input.required !== "boolean") throw new AppError("Choose whether sensitive actions require a fresh two-factor code.", 400, "VALIDATION");
  const result = await prisma.$transaction(async (tx) => {
    const before = await tx.user.findUnique({ where: { id: platform.id }, select: { action_2fa_required: true } });
    if (!before) throw new AppError("Account not found.", 404, "NOT_FOUND");
    if (before.action_2fa_required !== input.required) {
      await tx.user.update({ where: { id: platform.id }, data: { action_2fa_required: input.required } });
      await audit.record({ actor: audit.actorOf(platform), action: "platform.action_2fa_requirement.changed", target: { type: "User", id: platform.id }, details: { required: input.required, login_two_factor_unchanged: true }, req }, tx);
    }
    return input.required;
  });
  return { actionTwoFactorRequired: result, message: result ? "Sensitive actions will ask for a fresh two-factor code again." : "Sensitive actions will no longer ask for repeated two-factor codes. Sign-in is unchanged: it follows the platform's sign-in two-factor policy." };
}

export async function requestMySignInEmail(platform, input = {}, req = null) {
  return account.requestPlatformAdminEmailChange(platform.id, {
    new_email: input.newEmail,
    current_password: input.currentPassword,
  }, req);
}

export async function confirmMySignInEmail(platform, input = {}, req = null) {
  return account.confirmPlatformAdminEmailChange(platform.id, input, req);
}

export async function cancelMySignInEmail(platform) {
  return account.cancelPlatformAdminEmailChange(platform.id);
}

/** Name, phone and address. Audited with the names of the fields that changed (not their values). */
export async function updateMyProfile(platform, input = {}, req) {
  const before = await prisma.user.findUnique({ where: { id: platform.id }, select: { name: true, phone: true, address: true } });
  await account.updateAccount(platform.id, { name: input.name, phone: input.phone, address: input.address ?? null });
  const after = await prisma.user.findUnique({ where: { id: platform.id }, select: { name: true, phone: true, address: true } });
  const changed = PROFILE_FIELDS.filter((k) => (before?.[k] ?? null) !== (after?.[k] ?? null));
  if (changed.length) {
    await audit.record({ actor: audit.actorOf(platform), action: "platform.profile.updated", target: { type: "User", id: platform.id }, details: { fields: changed }, req });
  }
  return { ...(await myProfile(platform)), message: changed.length ? "Profile saved." : "Nothing changed." };
}

/** Sets (url) or removes (null) the profile photo. */
export async function setMyAvatar(platform, image, req) {
  await account.setAvatar(platform.id, image);
  await audit.record({ actor: audit.actorOf(platform), action: image ? "platform.profile.photo_set" : "platform.profile.photo_removed", target: { type: "User", id: platform.id }, req });
  return myProfile(platform);
}

/**
 * New password: needs the current password (checked by the shared rule) AND fresh two-factor
 * (the route uses requireStepUp). Every session of the account ends, this one included, so the
 * person signs in again with the new password. Nothing about the password is logged.
 */
export async function changeMyPassword(platform, input = {}, req) {
  await account.changePassword(platform.id, { current_password: input.currentPassword, new_password: input.newPassword });
  await audit.record({ actor: audit.actorOf(platform), action: "platform.password.changed", target: { type: "User", id: platform.id }, req });
  // changePassword also returns a marketplace session; a platform account must not get one.
  return { message: "Password changed. Sign in again with your new password.", signedOut: true };
}
