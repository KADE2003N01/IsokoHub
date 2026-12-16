// Platform administrator management: owner-only (Admin Portal) or the terminal.
//
// Appointment (both paths create a DEDICATED platform account; the person's customer/vendor
// account, business, orders and history are never changed):
//   DIRECT       the owner appoints an existing, eligible customer or vendor (exceptional;
//                reason required).
//   RECRUITMENT  the candidate accepted an offer through Careers.
// The new administrator starts PENDING_ONBOARDING and gets no platform session until:
//   1 invitation accepted (email proven, password set)  2 two-factor set up and verified
//   3 recovery codes acknowledged                         4 the owner activates them.
//
// Rules enforced here AND by the route guards:
// - Only PLATFORM_ADMIN targets with a PlatformAdmin row. The owner is never a target.
// - Status changes are conditional updates on the locked row; every change is audited in the
//   same transaction with before/after state and the reason.
// - Revocation is permanent: a revoked administrator is never reactivated. Appointing the same
//   person again creates a NEW platform account and appointment record.
// - Never "all permissions": responsibilities and grants are listed explicitly; owner-only
//   powers can't be granted. Effective permissions = responsibilities ∪ grants.
// - Removing a responsibility removes only what nothing else (another responsibility or an
//   individual grant) still provides; that falls out of the union.
// - The individual permission editor (changing grants after appointment) is NOT here: it is
//   deferred to its own approval.
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import prisma from "../../utils/prisma.js";
import { withPresence } from "../../services/presence.js";
import { AppError } from "../../utils/errors.js";
import { cleanEmail, cleanName, checkNewPassword } from "../../utils/validation.js";
import * as audit from "../audit.js";
import * as pins from "../auth/enrollmentPin.js";
import * as mfa from "../auth/mfaState.js";
import * as email from "../../services/email/emailService.js";
import { resolvePermissions, effectivePermissions, OWNER_ONLY } from "../permissions.js";
import { authorize, auditActor, auditDetails, parseReason, cleanText, paging } from "../actors.js";
import { auditFor } from "../auditQuery.js";
import { sendPasswordReset } from "../customers/service.js";
import { userRefClauses } from "../userRef.js";
import { isApplicantEmailReuse, WORK_EMAIL_IS_ACCOUNT_EMAIL } from "../recruitment/appointmentDecision.js";
import { routineReason } from "../reasons.js";

const NOT_FOUND = () => new AppError("Administrator not found.", 404, "ADMIN_NOT_FOUND");
const CONFLICT = (msg) => new AppError(msg, 409, "ADMIN_STATE_CONFLICT");
const INVALID = (msg) => new AppError(msg, 400, "VALIDATION");
export const INVITATION_HOURS = 72;

export function parseId(raw) {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== String(raw)) throw NOT_FOUND();
  return id;
}
export { parseReason };

const ownerOnly = (actor, kind) => authorize(actor, { ownerOnly: true, kind });

const SELECT = {
  id: true,
  user_ref: true,
  name: true,
  avatar_url: true,
  email: true,
  role: true,
  suspended_at: true,
  totp_enabled_at: true,
  action_2fa_required: true,
  created_at: true,
  email_verified_at: true,
  platform_admin: {
    select: {
      status: true,
      permissions: true,
      created_at: true,
      updated_at: true,
      appointment_source: true,
      appointment_reason: true,
      invitation_accepted_at: true,
      recovery_codes_acknowledged_at: true,
      activated_at: true,
      application_id: true,
      appointed_by: { select: { id: true, name: true } },
      activated_by: { select: { id: true, name: true } },
      linked_user: { select: { id: true, name: true, email: true, role: true } },
      signin_email: true,
      pending_signin_email: true,
      pending_signin_email_verified_at: true,
      signin_email_approved_at: true,
      signin_email_approved_by_id: true,
      responsibilities: { orderBy: { responsibility_key: "asc" }, select: { responsibility_key: true, assigned_at: true, responsibility: { select: { name: true, permissions: true } } } },
    },
  },
  staff_records: { orderBy: { id: "desc" }, take: 1, select: { id: true, employment_type: true, title: true, work_email: true, start_date: true, end_date: true, status: true } },
  _count: { select: { recovery_codes: { where: { used_at: null } }, webauthn_credentials: { where: { revoked_at: null } } } },
};

export function invitationState(invitation, now = new Date()) {
  if (!invitation) return "NONE";
  if (invitation.accepted_at) return "ACCEPTED";
  if (invitation.revoked_at) return "REVOKED";
  if (invitation.expires_at <= now) return "EXPIRED";
  return "PENDING";
}

function invitationSummary(invitation) {
  if (!invitation) return null;
  return {
    id: invitation.id,
    status: invitationState(invitation),
    emailStatus: invitation.email_status,
    createdAt: invitation.created_at,
    expiresAt: invitation.expires_at,
    acceptedAt: invitation.accepted_at,
    revokedAt: invitation.revoked_at,
    lastEmailAttemptAt: invitation.email_last_attempt_at,
    emailAcceptedAt: invitation.email_accepted_at,
    providerMessageId: invitation.provider_message_id,
    emailErrorCode: invitation.email_error_code,
  };
}

async function latestInvitations(userIds) {
  if (!userIds.length) return new Map();
  const rows = await prisma.platformInvitation.findMany({
    where: { admin_user_id: { in: userIds } },
    orderBy: [{ created_at: "desc" }, { id: "desc" }],
    select: {
      id: true, admin_user_id: true, email_status: true, created_at: true, expires_at: true,
      accepted_at: true, revoked_at: true, email_last_attempt_at: true, email_accepted_at: true,
      provider_message_id: true, email_error_code: true,
    },
  });
  const latest = new Map();
  for (const row of rows) if (!latest.has(row.admin_user_id)) latest.set(row.admin_user_id, invitationSummary(row));
  return latest;
}

/**
 * Security facts for several administrators in ONE query (enrolment PIN pending, codes locked,
 * last sign-in). Per-admin lookups made the list cost 5 queries per row.
 */
async function securityFacts(ids) {
  if (!ids.length) return new Map();
  const rows = await prisma.$queryRaw`
    SELECT u.id,
           (s."enrollment_pin_hash" IS NOT NULL) AS "pinPending",
           (s."locked_until" IS NOT NULL AND s."locked_until" > (now() AT TIME ZONE 'UTC')) AS "locked",
           (SELECT max(l."created_at") FROM "AuditLog" l WHERE l."actor_id" = u.id AND l."action" = 'platform.login.success') AS "lastSignInAt"
    FROM "User" u LEFT JOIN "PlatformAuthState" s ON s."user_id" = u.id
    WHERE u.id = ANY(${ids}::int[])`;
  return new Map(rows.map((r) => [r.id, { pinPending: !!r.pinPending, locked: !!r.locked, lastSignInAt: r.lastSignInAt }]));
}

async function view(u, invitation = undefined, facts = undefined) {
  const a = u.platform_admin;
  const f = facts ?? (await securityFacts([u.id])).get(u.id) ?? { pinPending: false, locked: false, lastSignInAt: null };
  if (invitation === undefined) {
    const [latest] = await prisma.platformInvitation.findMany({
      where: { admin_user_id: u.id },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      take: 1,
      select: {
        id: true, email_status: true, created_at: true, expires_at: true, accepted_at: true,
        revoked_at: true, email_last_attempt_at: true, email_accepted_at: true,
        provider_message_id: true, email_error_code: true,
      },
    });
    invitation = invitationSummary(latest);
  }
  return {
    id: u.id,
    userRef: u.user_ref,
    name: u.name,
    avatarUrl: u.avatar_url ?? null,
    email: u.email,
    signinEmail: a.signin_email ?? u.email,
    pendingSigninEmail: a.pending_signin_email,
    pendingSigninEmailVerifiedAt: a.pending_signin_email_verified_at,
    signinEmailApprovedAt: a.signin_email_approved_at,
    signInWith: a.signin_email || u.email ? "email" : "accountId",
    workEmail: u.staff_records?.[0]?.work_email ?? null,
    status: a.status,
    accountSuspended: !!u.suspended_at,
    emailVerified: !!u.email_verified_at,
    joinedAt: u.created_at,
    responsibilities: a.responsibilities.map((r) => ({ key: r.responsibility_key, name: r.responsibility.name, permissions: r.responsibility.permissions, assignedAt: r.assigned_at })),
    grants: a.permissions,
    permissions: effectivePermissions(u),
    appointment: {
      source: a.appointment_source,
      reason: a.appointment_reason,
      appointedAt: a.created_at,
      appointedBy: a.appointed_by,
      applicationId: a.application_id,
      linkedAccount: a.linked_user ? { id: a.linked_user.id, name: a.linked_user.name, email: a.linked_user.email, role: a.linked_user.role } : null,
    },
    onboarding: {
      invitationAccepted: !!a.invitation_accepted_at,
      twoFactorEnrolled: !!u.totp_enabled_at,
      recoveryCodesAcknowledged: !!a.recovery_codes_acknowledged_at,
      activatedAt: a.activated_at,
      activatedBy: a.activated_by,
      readyForActivation: a.status === "PENDING_ONBOARDING" && !!a.invitation_accepted_at && !!u.totp_enabled_at && !!a.recovery_codes_acknowledged_at,
    },
    invitation,
    employment: u.staff_records[0] ? { type: u.staff_records[0].employment_type, title: u.staff_records[0].title, startDate: u.staff_records[0].start_date, endDate: u.staff_records[0].end_date, status: u.staff_records[0].status } : null,
    security: {
      twoFactorEnabled: !!u.totp_enabled_at,
      twoFactorEnabledAt: u.totp_enabled_at,
      actionTwoFactorRequired: u.action_2fa_required,
      recoveryCodesLeft: u._count.recovery_codes,
      securityKeys: u._count.webauthn_credentials,
      enrollmentPinPending: f.pinPending,
      codesLocked: f.locked,
    },
    // Kept for older clients/tests.
    twoFactorEnabled: !!u.totp_enabled_at,
    twoFactorEnabledAt: u.totp_enabled_at,
    recoveryCodesLeft: u._count.recovery_codes,
    enrollmentPinPending: f.pinPending,
    codesLocked: f.locked,
    appointedAt: a.created_at,
    appointedBy: a.appointed_by,
    updatedAt: a.updated_at,
    lastSignInAt: f.lastSignInAt,
  };
}

const ADMIN_WHERE = { role: "PLATFORM_ADMIN", platform_admin: { isNot: null } };

export async function list(actor, query = {}) {
  ownerOnly(actor, "read");
  const p = paging(query);
  const where = { ...ADMIN_WHERE };
  const s = typeof query.q === "string" ? query.q.trim() : "";
  if (s) where.OR = [{ name: { contains: s, mode: "insensitive" } }, { email: { contains: s, mode: "insensitive" } }, ...(/^\d+$/.test(s) && s.length < 10 ? [{ id: Number(s) }] : []), ...userRefClauses(s)];
  if (["PENDING_ONBOARDING", "ACTIVE", "SUSPENDED", "REVOKED"].includes(query.status)) where.platform_admin = { status: query.status };
  const [rows, total] = await Promise.all([
    prisma.user.findMany({ where, select: SELECT, orderBy: { id: "asc" }, take: p.take, skip: p.skip }),
    prisma.user.count({ where }),
  ]);
  const ids = rows.map((u) => u.id);
  const [invitations, facts] = await Promise.all([latestInvitations(ids), securityFacts(ids)]);
  return {
    admins: await withPresence(await Promise.all(rows.map((u) => view(u, invitations.get(u.id) || null, facts.get(u.id))))),
    total,
    page: p.page,
    pageSize: p.pageSize,
    pages: Math.max(1, Math.ceil(total / p.pageSize)),
  };
}

export async function get(actor, rawId) {
  ownerOnly(actor, "read");
  const u = await prisma.user.findFirst({ where: { id: parseId(rawId), ...ADMIN_WHERE }, select: SELECT });
  if (!u) throw NOT_FOUND();
  return { admin: await view(u) };
}

/** Owner approval is required after the administrator has verified the mailbox. */
export async function approveSigninEmail(actor, rawId, rawReason, req) {
  ownerOnly(actor, "grant");
  const id = parseId(rawId);
  const reason = parseReason(rawReason);
  let approvedEmail;
  try {
    await prisma.$transaction(async (tx) => {
    const [target] = await tx.$queryRaw`SELECT "pending_signin_email" AS email, "pending_signin_email_verified_at" AS verified_at, status::text AS status FROM "PlatformAdmin" WHERE user_id = ${id} FOR UPDATE`;
    if (!target) throw NOT_FOUND();
    if (target.status !== "ACTIVE") throw CONFLICT("Only an active administrator can have an Admin Portal email approved.");
    if (!target.email || !target.verified_at) throw CONFLICT("The administrator must first verify the requested email address.");
    approvedEmail = target.email;
    await tx.platformAdmin.update({
      where: { user_id: id },
      data: { signin_email: target.email, pending_signin_email: null, pending_signin_email_verified_at: null, signin_email_approved_at: new Date(), signin_email_approved_by_id: auditActor(actor).id },
    });
    await tx.user.update({ where: { id }, data: { token_version: { increment: 1 } } });
    await audit.record({ actor: auditActor(actor), action: "platform.admin.signin_email.approved", target: { type: "User", id }, reason, details: auditDetails(actor, { email: target.email }), req }, tx);
    });
  } catch (error) {
    if (error?.code === "P2002") throw CONFLICT("That email is already assigned to another administrator's Admin Portal sign-in.");
    throw error;
  }
  await email.sendNotice({ id, email: approvedEmail, name: (await prisma.user.findUnique({ where: { id }, select: { name: true } }))?.name }, {
    kind: "admin-signin-email-approved",
    subject: "Your Admin Portal sign-in email was approved",
    heading: "Admin Portal email approved",
    lines: [`${approvedEmail} is now approved for Admin Portal sign-in. You can use it or your Account ID to sign in.`],
  }).catch(() => {});
  return { message: "Verified Admin Portal sign-in email approved. The administrator can now sign in with it and their Account ID.", ...(await get(actor, id)) };
}

/** Owner rejection clears only the pending Admin Portal alias. */
export async function rejectSigninEmail(actor, rawId, rawReason, req) {
  ownerOnly(actor, "grant");
  const id = parseId(rawId);
  const reason = parseReason(rawReason);
  let rejectedEmail;
  await prisma.$transaction(async (tx) => {
    const [target] = await tx.$queryRaw`SELECT "pending_signin_email" AS email FROM "PlatformAdmin" WHERE user_id = ${id} FOR UPDATE`;
    if (!target?.email) throw CONFLICT("This administrator has no pending Admin Portal email request.");
    rejectedEmail = target.email;
    await tx.platformAdmin.update({ where: { user_id: id }, data: { pending_signin_email: null, pending_signin_email_verified_at: null } });
    await tx.user.update({ where: { id }, data: { token_version: { increment: 1 } } });
    await audit.record({ actor: auditActor(actor), action: "platform.admin.signin_email.rejected", target: { type: "User", id }, reason, details: auditDetails(actor, { email: target.email }), req }, tx);
  });
  await email.sendNotice({ id, email: rejectedEmail, name: (await prisma.user.findUnique({ where: { id }, select: { name: true } }))?.name }, {
    kind: "admin-signin-email-rejected",
    subject: "Your Admin Portal sign-in email request was rejected",
    heading: "Admin Portal email request update",
    lines: ["The Platform Owner did not approve this address for Admin Portal sign-in. Your Account ID continues to work. Contact the Platform Owner if you need more information."],
  }).catch(() => {});
  return { message: "Pending Admin Portal sign-in email rejected. The administrator can continue using their Account ID.", ...(await get(actor, id)) };
}

export async function auditHistory(actor, rawId, query = {}) {
  ownerOnly(actor, "read");
  const id = parseId(rawId);
  const [asTarget, asActor] = await Promise.all([auditFor(actor, { targetType: "User", targetId: id, query }), prisma.auditLog.findMany({ where: { actor_id: id }, orderBy: { id: "desc" }, take: 100 })]);
  return { ...asTarget, actions: asActor.map((r) => ({ id: r.id, at: r.created_at, action: r.action, targetType: r.target_type, targetId: r.target_id, reason: r.reason })) };
}

export async function responsibilities(actor) {
  ownerOnly(actor, "read");
  const rows = await prisma.responsibility.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { assignments: true } } } });
  return { responsibilities: rows.map((r) => ({ key: r.key, name: r.name, description: r.description, permissions: r.permissions, assigned: r._count.assignments })) };
}

/** Locks the target row and checks it is an administrator (never the owner, never self). */
async function lockTarget(tx, actor, id) {
  if (actor.kind === "platform" && id === actor.id) throw NOT_FOUND();
  const [row] = await tx.$queryRaw`
    SELECT u.id, u.email, u.name, u.role, a.status::text AS status, u.totp_enabled_at, u.action_2fa_required, a.invitation_accepted_at, a.recovery_codes_acknowledged_at, a.application_id
    FROM "User" u JOIN "PlatformAdmin" a ON a.user_id = u.id
    WHERE u.id = ${id} FOR UPDATE OF u, a`;
  if (!row || row.role !== "PLATFORM_ADMIN") throw NOT_FOUND();
  return row;
}

async function changeStatus(actor, rawId, rawReason, req, { from, to, action, kind, endSessions, clearTwoFactor = false }) {
  ownerOnly(actor, kind);
  const id = parseId(rawId);
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const t = await lockTarget(tx, actor, id);
    if (!from.includes(t.status)) {
      if (t.status === "REVOKED") throw CONFLICT("This administrator's access was permanently revoked. It can't be changed; a new appointment is needed.");
      throw CONFLICT(`This administrator is ${t.status.toLowerCase().replace("_", " ")}; that action doesn't apply.`);
    }
    const { count } = await tx.platformAdmin.updateMany({ where: { user_id: id, status: t.status }, data: { status: to } });
    if (count !== 1) throw CONFLICT("This administrator was changed meanwhile. Reload and try again.");
    let recoveryCodesInvalidated;
    if (clearTwoFactor) {
      ({ count: recoveryCodesInvalidated } = await tx.recoveryCode.deleteMany({ where: { user_id: id } }));
      await tx.platformAuthState.deleteMany({ where: { user_id: id } });
      await tx.webAuthnCredential.updateMany({ where: { user_id: id, revoked_at: null }, data: { revoked_at: new Date() } });
    }
    if (to === "REVOKED") await tx.platformInvitation.updateMany({ where: { admin_user_id: id, accepted_at: null, revoked_at: null }, data: { revoked_at: new Date() } });
    if (endSessions || clearTwoFactor) {
      await tx.user.update({ where: { id }, data: { token_version: { increment: 1 }, ...(clearTwoFactor && { totp_secret_enc: null, totp_enabled_at: null }) } });
    }
    await audit.record(
      {
        actor: auditActor(actor),
        action,
        target: { type: "User", id },
        reason,
        details: auditDetails(actor, { email: t.email, before: { status: t.status }, after: { status: to }, sessions_ended: !!(endSessions || clearTwoFactor), ...(clearTwoFactor && { two_factor_removed: !!t.totp_enabled_at, recovery_codes_invalidated: recoveryCodesInvalidated }) }),
        req,
      },
      tx,
    );
  });
  return get(actor, id);
}

export const suspend = (actor, id, reason, req) => changeStatus(actor, id, reason, req, { from: ["ACTIVE"], to: "SUSPENDED", action: "platform.admin.suspended", kind: "remove", endSessions: true });

export const restore = (actor, id, reason, req) => changeStatus(actor, id, reason, req, { from: ["SUSPENDED"], to: "ACTIVE", action: "platform.admin.restored", kind: "grant", endSessions: false });

/** Permanent. Also cancels an unfinished appointment. History is kept; 2FA/codes/keys removed. */
export const revoke = (actor, id, reason, req) =>
  changeStatus(actor, id, reason, req, { from: ["PENDING_ONBOARDING", "ACTIVE", "SUSPENDED"], to: "REVOKED", action: "platform.admin.revoked", kind: "remove", endSessions: true, clearTwoFactor: true });

export async function endSessions(actor, rawId, rawReason, req) {
  ownerOnly(actor, "remove");
  const id = parseId(rawId);
  const reason = await routineReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const t = await lockTarget(tx, actor, id);
    await tx.user.update({ where: { id }, data: { token_version: { increment: 1 } } });
    await audit.record({ actor: auditActor(actor), action: "platform.admin.sessions_ended", target: { type: "User", id }, reason, details: auditDetails(actor, { email: t.email, status: t.status }), req }, tx);
  });
  const notification = await sendAdminSecurityNotice(id, "sessions-ended", reason);
  return { message: "Every Admin Portal session of this administrator has ended.", notification };
}

/** Sends a security alert outside the portal so it still reaches an admin after sessions end. */
async function sendAdminSecurityNotice(id, kind, reason) {
  try {
    const account = await prisma.platformAdmin.findUnique({ where: { user_id: id }, select: { signin_email: true, user: { select: { email: true, name: true } }, linked_user: { select: { email: true } } } });
    const to = deliveryEmailFor(account?.signin_email || account?.user?.email, account?.linked_user?.email);
    if (!to) return { via: null };
    const forced2fa = kind === "action-2fa-required";
    const delivery = await email.sendNotice({ id, email: to, name: account?.user?.name || "" }, {
      kind: `platform-admin-security-${kind}`,
      subject: forced2fa ? "IsokoHub security setting changed" : "IsokoHub Admin Portal sessions ended",
      heading: forced2fa ? "Sensitive-action two-factor is required" : "Admin Portal sessions ended",
      lines: [
        forced2fa
          ? "The Platform Owner has required two-factor confirmation for your sensitive Admin Portal actions. Your sign-in requirements are unchanged."
          : "The Platform Owner ended your Admin Portal sessions. Sign in again with your account ID or approved email and password (and your authenticator code when the platform asks for it).",
        ...(reason ? [`Reason recorded: ${reason}`] : []),
        "If you did not expect this security change, contact the Platform Owner using a trusted channel.",
      ],
      link: email.appUrl("/admin/login"),
      linkLabel: "Open the Admin Portal",
    });
    return { via: delivery?.via ?? null };
  } catch (error) {
    console.error(`[platform-admin-security] ${kind} notification failed for account ${id} (${error?.name || "Error"}).`);
    return { via: null };
  }
}

/** Owner can force the sensitive-action 2FA preference on, but cannot weaken it for an admin. */
export async function requireActionTwoFactor(actor, rawId, rawReason, req) {
  ownerOnly(actor, "grant");
  const id = parseId(rawId);
  const reason = parseReason(rawReason);
  let changed = false;
  await prisma.$transaction(async (tx) => {
    const t = await lockTarget(tx, actor, id);
    if (!["ACTIVE", "SUSPENDED"].includes(t.status)) throw CONFLICT("Only an active or suspended administrator can have this setting changed.");
    if (!t.action_2fa_required) {
      await tx.user.update({ where: { id }, data: { action_2fa_required: true } });
      changed = true;
      await audit.record({ actor: auditActor(actor), action: "platform.admin.action_2fa_required", target: { type: "User", id }, reason, details: auditDetails(actor, { email: t.email, before: { action_2fa_required: false }, after: { action_2fa_required: true }, sessions_ended: false }), req }, tx);
    }
  });
  const notification = changed ? await sendAdminSecurityNotice(id, "action-2fa-required", reason) : { via: null };
  return { message: changed ? "Two-factor prompts are required again for this administrator's sensitive actions." : "This administrator already has sensitive-action two-factor prompts enabled.", changed, notification };
}

/**
 * Removes the admin's authenticator, recovery codes and security keys, ends their sessions,
 * and returns a one-time enrolment PIN (30 minutes) to pass on over a trusted channel.
 */
export async function resetTwoFactor(actor, rawId, rawReason, req) {
  ownerOnly(actor, "grant");
  const id = parseId(rawId);
  const reason = parseReason(rawReason);
  const result = await prisma.$transaction(async (tx) => {
    const t = await lockTarget(tx, actor, id);
    if (t.status === "REVOKED") throw CONFLICT("This administrator's access was permanently revoked. It can't be changed.");
    if (t.status === "PENDING_ONBOARDING") throw CONFLICT("This administrator is still onboarding; resend the invitation instead.");
    const r = await pins.resetTwoFactor(tx, id);
    await tx.webAuthnCredential.updateMany({ where: { user_id: id, revoked_at: null }, data: { revoked_at: new Date() } });
    await audit.record(
      {
        actor: auditActor(actor),
        action: "platform.admin.2fa_reset",
        target: { type: "User", id },
        reason,
        details: auditDetails(actor, { email: t.email, status: t.status, had_two_factor: !!t.totp_enabled_at, recovery_codes_invalidated: r.recoveryCodesInvalidated, sessions_ended: true, pin_valid_minutes: pins.PIN_MINUTES }),
        req,
      },
      tx,
    );
    return r;
  });
  return { enrollmentPin: result.pin, expiresAt: result.expiresAt, pinValidMinutes: pins.PIN_MINUTES, ...(await get(actor, id)) };
}

/**
 * Owner confirms an administrator's email address by hand (for example after checking it in person),
 * when the address can't receive the confirmation mail. Owner only, needs a reason, audited.
 */
export async function confirmEmail(actor, rawId, rawReason, req) {
  ownerOnly(actor, "grant");
  const id = parseId(rawId);
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const t = await lockTarget(tx, actor, id);
    if (t.status === "REVOKED") throw CONFLICT("This administrator's access was permanently revoked. It can't be changed.");
    const { count } = await tx.user.updateMany({ where: { id, email_verified_at: null }, data: { email_verified_at: new Date() } });
    if (!count) throw CONFLICT("This administrator's email is already confirmed.");
    await audit.record({ actor: auditActor(actor), action: "platform.admin.email_confirmed", target: { type: "User", id }, reason, details: auditDetails(actor, { email: t.email, status: t.status, method: "owner_manual" }), req }, tx);
  });
  return get(actor, id);
}

/** Owner-authorised password reset: a code goes to the administrator's own platform email. 2FA still applies. */
export async function passwordReset(actor, rawId, rawReason, req) {
  ownerOnly(actor, "grant");
  const id = parseId(rawId);
  const u = await prisma.user.findFirst({ where: { id, ...ADMIN_WHERE }, select: { platform_admin: { select: { status: true } } } });
  if (!u) throw NOT_FOUND();
  if (!["ACTIVE", "SUSPENDED"].includes(u.platform_admin.status)) throw CONFLICT("Only an active or suspended administrator's password can be reset.");
  return sendPasswordReset(actor, String(id), rawReason, req, { auth: { ownerOnly: true, kind: "grant" }, role: "PLATFORM_ADMIN", action: "platform.admin.password_reset_sent" });
}

// ── Responsibilities ──

export async function knownResponsibilities(tx, keys) {
  const list = [...new Set((keys || []).map((k) => String(k).trim()).filter(Boolean))];
  if (!list.length) return [];
  const rows = await tx.responsibility.findMany({ where: { key: { in: list } }, select: { key: true } });
  const missing = list.filter((k) => !rows.some((r) => r.key === k));
  if (missing.length) throw INVALID(`Unknown responsibility: ${missing.join(", ")}.`);
  return list.sort();
}

function grantsFrom(list) {
  try {
    return resolvePermissions({ list: list || [] });
  } catch (e) {
    throw INVALID(e.message);
  }
}

export async function addResponsibility(actor, rawId, key, rawReason, req) {
  ownerOnly(actor, "grant");
  const id = parseId(rawId);
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const t = await lockTarget(tx, actor, id);
    if (t.status === "REVOKED") throw CONFLICT("This administrator's access was permanently revoked.");
    const [k] = await knownResponsibilities(tx, [key]);
    if (!k) throw INVALID("Choose a responsibility.");
    const exists = await tx.adminResponsibility.findUnique({ where: { admin_id_responsibility_key: { admin_id: id, responsibility_key: k } } });
    if (exists) throw CONFLICT("This administrator already has that responsibility.");
    await tx.adminResponsibility.create({ data: { admin_id: id, responsibility_key: k, assigned_by_id: auditActor(actor).id } });
    await audit.record({ actor: auditActor(actor), action: "admin.responsibility_added", target: { type: "User", id }, reason, details: auditDetails(actor, { email: t.email, responsibility: k }), req }, tx);
  });
  return get(actor, id);
}

export async function removeResponsibility(actor, rawId, key, rawReason, req) {
  ownerOnly(actor, "remove");
  const id = parseId(rawId);
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const t = await lockTarget(tx, actor, id);
    if (t.status === "REVOKED") throw CONFLICT("This administrator's access was permanently revoked.");
    const before = await tx.user.findUnique({ where: { id }, select: { role: true, platform_admin: { select: { permissions: true, responsibilities: { select: { responsibility: { select: { permissions: true } } } } } } } });
    const { count } = await tx.adminResponsibility.deleteMany({ where: { admin_id: id, responsibility_key: String(key) } });
    if (count !== 1) throw CONFLICT("This administrator doesn't have that responsibility.");
    const after = await tx.user.findUnique({ where: { id }, select: { role: true, platform_admin: { select: { permissions: true, responsibilities: { select: { responsibility: { select: { permissions: true } } } } } } } });
    if (!effectivePermissions(after).length) throw CONFLICT("This is the administrator's last responsibility. Add another one first, or suspend the administrator instead.");
    const lost = effectivePermissions(before).filter((p) => !effectivePermissions(after).includes(p));
    await audit.record({ actor: auditActor(actor), action: "admin.responsibility_removed", target: { type: "User", id }, reason, details: auditDetails(actor, { email: t.email, responsibility: String(key), permissions_removed: lost }), req }, tx);
  });
  return get(actor, id);
}

const PERMS_SELECT = { role: true, platform_admin: { select: { permissions: true, responsibilities: { select: { responsibility: { select: { permissions: true } } } } } } };

/** Safeguard: an administrator always keeps at least one permission (checked inside the change's transaction). */
async function assertKeepsPermissions(tx, id, message) {
  const u = await tx.user.findUnique({ where: { id }, select: PERMS_SELECT });
  if (!effectivePermissions(u).length) throw CONFLICT(message);
}

/** Replaces only individually assigned grants; responsibility-derived permissions are untouched. */
export async function updatePermissions(actor, rawId, rawPermissions, rawReason, req = null) {
  ownerOnly(actor, "grant");
  const id = parseId(rawId);
  const reason = parseReason(rawReason);
  const grants = grantsFrom(rawPermissions);
  await prisma.$transaction(async (tx) => {
    const target = await lockTarget(tx, actor, id);
    if (target.status === "REVOKED") throw CONFLICT("This administrator's access was permanently revoked.");
    const before = await tx.platformAdmin.findUnique({ where: { user_id: id }, select: { permissions: true } });
    const { count } = await tx.platformAdmin.updateMany({ where: { user_id: id, status: target.status }, data: { permissions: grants } });
    if (count !== 1) throw CONFLICT("This administrator changed meanwhile. Reload and try again.");
    await assertKeepsPermissions(tx, id, "That would leave the administrator with no permissions. Give them a responsibility first.");
    await audit.record({
      actor: auditActor(actor),
      action: "admin.permissions_updated",
      target: { type: "User", id },
      reason,
      details: auditDetails(actor, { before: before.permissions, after: grants }),
      req,
    }, tx);
  });
  return get(actor, id);
}

// ── Appointment and onboarding ──

const tokenHash = (token) => crypto.createHash("sha256").update(String(token || "")).digest("hex");

/**
 * Where onboarding mail goes: the administrator's own sign-in email, or (appointed without
 * one) the email of the person's own linked account — never a shared work mailbox, so nobody
 * else can open someone's invitation.
 */
export function deliveryEmailFor(signInEmail, linkedEmail) {
  return signInEmail || linkedEmail || null;
}

async function deliveryEmailOf(db, userId) {
  const a = await db.platformAdmin.findUnique({ where: { user_id: userId }, select: { user: { select: { email: true } }, linked_user: { select: { email: true } } } });
  return deliveryEmailFor(a?.user?.email, a?.linked_user?.email);
}

async function createInvitation(tx, actor, adminUser, to) {
  if (!to) throw CONFLICT("There's no email address to send the onboarding link to (no sign-in email and no linked account email).");
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITATION_HOURS * 3600_000);
  await tx.platformInvitation.updateMany({ where: { admin_user_id: adminUser.id, accepted_at: null, revoked_at: null }, data: { revoked_at: new Date() } });
  const invitation = await tx.platformInvitation.create({ data: { email: to, admin_user_id: adminUser.id, token_hash: tokenHash(token), invited_by_id: auditActor(actor).id ?? adminUser.appointed_by_id, expires_at: expiresAt } });
  return { id: invitation.id, token, expiresAt, to };
}

async function sendInvitation(adminUser, token, expiresAt, to) {
  // No sign-in email: they sign in with their Account ID, so the invitation tells them it.
  const signIn = adminUser.email
    ? []
    : [`You will sign in to the Admin Portal with your Account ID ${adminUser.user_ref} (not an email address), your password and your authenticator code.`];
  return email.sendNotice({ ...adminUser, email: to }, {
    kind: "admin-invitation",
    subject: "You've been appointed to the IsokoHub platform team",
    heading: "Finish setting up your administrator account",
    lines: [
      "The IsokoHub platform owner appointed you as a platform administrator.",
      "Opening this single-use link verifies that you control this email address. You can then create your password and set up two-factor sign-in. Your access starts only after the owner confirms your onboarding.",
      ...signIn,
      `The link works once and expires on ${expiresAt.toUTCString()}.`,
    ],
    link: email.appUrl(`/admin/onboarding?token=${encodeURIComponent(token)}`),
    linkLabel: "Start onboarding",
    footnote: "If you didn't expect this, ignore this email; nothing happens unless the link is used.",
  });
}

async function deliverInvitation(adminUser, invitation) {
  const attemptedAt = new Date();
  await prisma.platformInvitation.update({
    where: { id: invitation.id },
    data: { email_status: "SENDING", email_last_attempt_at: attemptedAt, email_error_code: null },
  });
  const delivery = await sendInvitation(adminUser, invitation.token, invitation.expiresAt, invitation.to);
  const emailStatus = delivery.via === "brevo"
    ? "ACCEPTED_BY_PROVIDER"
    : delivery.via === "console"
      ? "NOT_SENT"
      : "FAILED";
  const errorCode = delivery.errorCode || (emailStatus === "NOT_SENT" ? "DEV_CONSOLE_ONLY" : null);
  await prisma.platformInvitation.update({
    where: { id: invitation.id },
    data: {
      email_status: emailStatus,
      email_accepted_at: emailStatus === "ACCEPTED_BY_PROVIDER" ? new Date() : null,
      provider_message_id: delivery.providerMessageId || null,
      email_error_code: errorCode,
    },
  });
  return { emailStatus, providerMessageId: delivery.providerMessageId || null, errorCode };
}

/**
 * Can this marketplace account be linked to a new administrator appointment? Customers and
 * vendors always; a CANDIDATE account (made only to apply for jobs) only through recruitment,
 * i.e. after an accepted offer. Platform accounts never.
 */
async function eligibleLinkedAccount(tx, userId, { allowCandidate = false } = {}) {
  const u = await tx.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, role: true, email_verified_at: true, suspended_at: true, linked_platform_admins: { where: { status: { not: "REVOKED" } }, select: { user_id: true } } } });
  if (!u) throw INVALID("That account doesn't exist.");
  const roles = allowCandidate ? ["CUSTOMER", "VENDOR", "CANDIDATE"] : ["CUSTOMER", "VENDOR"];
  if (!roles.includes(u.role)) {
    throw INVALID(u.role === "CANDIDATE"
      ? "A candidate account can only be appointed through recruitment (an accepted offer), not directly."
      : "Only an existing customer or vendor account can be appointed (platform accounts can't).");
  }
  if (!u.email_verified_at) throw INVALID("That account hasn't confirmed its email address.");
  if (u.suspended_at) throw INVALID("That account is suspended.");
  if (u.linked_platform_admins.length) throw CONFLICT("This person already has a platform administrator appointment that isn't revoked.");
  return u;
}

/**
 * Owner-only. input: { source: "DIRECT" | "RECRUITMENT", from (user id or email, DIRECT),
 * applicationId (RECRUITMENT), platformEmail, name?, responsibilities[], permissions[],
 * employmentType?, title?, reason }.
 * Returns the new administrator; the invitation goes by email (the link is never returned to
 * the portal or printed). `revealInvitationToken` exists only for automated tests.
 */
export async function appoint(actor, input = {}, req = null, { revealInvitationToken = false } = {}) {
  ownerOnly(actor, "grant");
  const reason = parseReason(input.reason);
  const source = input.source === "RECRUITMENT" ? "RECRUITMENT" : input.source === "DIRECT" ? "DIRECT" : null;
  if (!source) throw INVALID('Choose the appointment path: "DIRECT" or "RECRUITMENT".');
  // Optional IsokoHub work email. Empty is fine: the onboarding link then goes to the person's
  // own account email and they sign in with their Account ID.
  let platformEmail = null;
  if (String(input.platformEmail ?? "").trim()) {
    try {
      platformEmail = cleanEmail(input.platformEmail);
    } catch {
      throw INVALID("That work email isn't a valid email address. Correct it or leave it empty.");
    }
  }
  const grants = grantsFrom(input.permissions);
  if (Array.isArray(input.permissions) && input.permissions.some((p) => OWNER_ONLY.includes(p))) throw INVALID("Owner-only powers can't be given to an administrator.");

  // Keep the multi-row appointment atomic while allowing for remote database latency.
  const created = await prisma.$transaction(async (tx) => {
    let linked;
    let application = null;
    let employmentType = ["EMPLOYEE", "CONTRACTOR", "VOLUNTEER"].includes(input.employmentType) ? input.employmentType : null;
    let title = cleanText(input.title, { field: "Job title", max: 120, optional: true });
    if (source === "DIRECT") {
      const raw = String(input.from ?? "").trim();
      if (!raw) throw INVALID("Say which existing customer or vendor account to appoint (id or email).");
      const target = /^\d+$/.test(raw) ? { id: Number(raw) } : { email: raw.toLowerCase() };
      const found = await tx.user.findUnique({ where: target, select: { id: true } });
      if (!found) throw INVALID("No account matches that id or email.");
      const [locked] = await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${found.id} FOR UPDATE`;
      linked = await eligibleLinkedAccount(tx, locked.id);
    } else {
      const appId = Number(input.applicationId);
      if (!Number.isSafeInteger(appId) || appId <= 0) throw INVALID("Give the application id.");
      const [locked] = await tx.$queryRaw`SELECT a.id, a.status::text AS status, c.user_id FROM "Application" a JOIN "CandidateProfile" c ON c.id = a.candidate_id WHERE a.id = ${appId} FOR UPDATE OF a`;
      if (!locked) throw INVALID("Application not found.");
      if (locked.status !== "ACCEPTED") throw CONFLICT("Only an application whose offer was accepted can move to appointment.");
      application = await tx.application.findUnique({ where: { id: appId }, include: { offers: { where: { status: "ACCEPTED" }, orderBy: { id: "desc" }, take: 1 } } });
      linked = await eligibleLinkedAccount(tx, locked.user_id, { allowCandidate: true });
      const offer = application.offers[0];
      if (offer) {
        employmentType = employmentType || offer.employment_type;
        title = title || offer.title;
      }
    }
    // The work email is never the person's own marketplace email. It becomes the sign-in email
    // only when no other account uses it; otherwise (e.g. a team mailbox shared by several
    // administrators) it is kept as a contact address and they sign in with their Account ID.
    if (isApplicantEmailReuse(platformEmail, linked.email)) throw CONFLICT(WORK_EMAIL_IS_ACCOUNT_EMAIL);
    const emailTaken = platformEmail ? !!(await tx.user.findUnique({ where: { email: platformEmail }, select: { id: true } })) : false;
    const signInEmail = platformEmail && !emailTaken ? platformEmail : null;
    const sendTo = deliveryEmailFor(signInEmail, linked.email);

    // Responsibilities: as given, or (recruitment) those of the accepted offer.
    const wanted = Array.isArray(input.responsibilities) && input.responsibilities.length ? input.responsibilities : application?.offers[0]?.responsibility_keys ?? [];
    const resp = await knownResponsibilities(tx, wanted);
    if (!resp.length && !grants.length) throw INVALID("Assign at least one responsibility or permission explicitly. Administrators never get every permission automatically.");
    if (!employmentType) throw INVALID("Choose the employment type: EMPLOYEE, CONTRACTOR or VOLUNTEER.");
    title = title || "Platform Administrator";
    const name = input.name ? cleanName(input.name) : linked.name;

    const user = await tx.user.create({ data: { name, email: signInEmail, role: "PLATFORM_ADMIN", password_hash: null, email_verified_at: null } });
    const ownerId = auditActor(actor).id;
    await tx.platformAdmin.create({
      data: {
        user_id: user.id,
        status: "PENDING_ONBOARDING",
        permissions: grants,
        appointed_by_id: ownerId,
        appointment_source: source,
        appointment_reason: reason,
        linked_user_id: linked.id,
        application_id: application?.id ?? null,
        responsibilities: { create: resp.map((k) => ({ responsibility_key: k, assigned_by_id: ownerId })) },
      },
    });
    await tx.staffRecord.create({ data: { user_id: user.id, employment_type: employmentType, title, work_email: platformEmail, start_date: input.startDate ? new Date(input.startDate) : null } });
    if (application) {
      await tx.application.update({ where: { id: application.id }, data: { status: "ONBOARDING" } });
      await tx.applicationEvent.create({
        data: {
          application_id: application.id,
          actor_id: ownerId,
          from_status: "ACCEPTED",
          to_status: "ONBOARDING",
          kind: "onboarding",
          message: "You've been appointed. Next: open this application in your Candidate Portal and choose \"Set up my Admin Portal account\" (or use the link we emailed you), set a password, sign in to the Admin Portal, set up two-factor sign-in and save your recovery codes. IsokoHub then activates your access.",
        },
      });
    }
    const inv = await createInvitation(tx, actor, { ...user, appointed_by_id: ownerId }, sendTo);
    await audit.record(
      {
        actor: auditActor(actor),
        action: "admin.appointed",
        target: { type: "User", id: user.id },
        reason,
        details: auditDetails(actor, { source, sign_in: signInEmail ? "email" : "account_id", sign_in_email: signInEmail, work_email: platformEmail, work_email_shared: emailTaken, invitation_sent_to: signInEmail ? "sign_in_email" : "linked_account_email", linked_account: { id: linked.id, role: linked.role }, application_id: application?.id ?? null, responsibilities: resp, grants, employment_type: employmentType, title, invitation_hours: INVITATION_HOURS }),
        req,
      },
      tx,
    );
    return { user, inv };
  }, { maxWait: 10_000, timeout: 15_000 });

  const delivery = await deliverInvitation(created.user, created.inv);
  const result = {
    ...(await get(actor, created.user.id)),
    invitation: {
      ...resultInvitation(created.inv, delivery),
      recipient: created.inv.to,
    },
    signIn: created.user.email ? { with: "email", email: created.user.email } : { with: "accountId", accountId: created.user.user_ref },
  };
  if (revealInvitationToken) Object.defineProperty(result, "invitationToken", { value: created.inv.token, enumerable: false });
  return result;
}

function resultInvitation(invitation, delivery) {
  return {
    status: "PENDING",
    emailStatus: delivery.emailStatus,
    providerMessageId: delivery.providerMessageId,
    emailErrorCode: delivery.errorCode,
    expiresAt: invitation.expiresAt,
  };
}

/** New invitation link (the old one stops working). Only before the invitation was accepted. */
export async function resendInvitation(actor, rawId, rawReason, req, { revealInvitationToken = false } = {}) {
  ownerOnly(actor, "grant");
  const id = parseId(rawId);
  const reason = await routineReason(rawReason);
  const { user, inv } = await prisma.$transaction(async (tx) => {
    const t = await lockTarget(tx, actor, id);
    if (t.status !== "PENDING_ONBOARDING") throw CONFLICT("Only an administrator who is still onboarding can get a new invitation.");
    if (t.invitation_accepted_at) throw CONFLICT("This invitation was already accepted. Use a 2FA reset or password reset instead.");
    const user = await tx.user.findUnique({ where: { id } });
    const inv = await createInvitation(tx, actor, user, await deliveryEmailOf(tx, id));
    // Recruited appointees also get the next steps in their Candidate Portal notifications.
    const pa = await tx.platformAdmin.findUnique({ where: { user_id: id }, select: { application_id: true } });
    if (pa?.application_id) {
      await tx.applicationEvent.create({
        data: {
          application_id: pa.application_id,
          actor_id: auditActor(actor).id,
          kind: "onboarding_reminder",
          message: "Your Admin Portal setup is waiting. Open this application and choose \"Set up my Admin Portal account\" (or use the new link we emailed you). Earlier links no longer work.",
        },
      });
    }
    await audit.record({ actor: auditActor(actor), action: "admin.invitation_resent", target: { type: "User", id }, reason, details: auditDetails(actor, { email: t.email }), req }, tx);
    return { user, inv };
  });
  const delivery = await deliverInvitation(user, inv);
  const result = {
    message: delivery.emailStatus === "ACCEPTED_BY_PROVIDER"
      ? "Brevo accepted the new invitation email; inbox delivery is not confirmed."
      : delivery.emailStatus === "NOT_SENT"
        ? "The invitation was created, but development console mode did not send an email."
        : `The invitation was created, but email delivery failed (${delivery.errorCode || "unknown error"}).`,
    invitation: resultInvitation(inv, delivery),
  };
  if (revealInvitationToken) Object.defineProperty(result, "invitationToken", { value: inv.token, enumerable: false });
  return result;
}

// ── Candidate Portal: the appointee continues onboarding from their own signed-in account ──
//
// Signing in to the linked marketplace account proves who they are as well as opening the
// emailed link would (that account's email is verified). Only the person linked to THIS
// application's appointment, only while onboarding is unfinished. The link is single-use, like
// the emailed one, and replaces it.

export const PORTAL_INVITATION_CODE = "CANDIDATE_PORTAL";

async function linkedAppointment(db, linkedUserId, applicationId) {
  return db.platformAdmin.findFirst({
    where: { application_id: applicationId, linked_user_id: linkedUserId },
    select: { user_id: true, status: true, invitation_accepted_at: true, recovery_codes_acknowledged_at: true, activated_at: true, appointed_by_id: true, user: { select: { user_ref: true, email: true, totp_enabled_at: true } } },
  });
}

/** Onboarding progress of the appointment made from this application, for the person appointed. */
export async function onboardingForCandidate(linkedUserId, applicationId) {
  const a = await linkedAppointment(prisma, linkedUserId, applicationId);
  if (!a || a.status === "REVOKED") return null;
  return {
    accountId: a.user.user_ref,
    signInWith: a.user.email ? "email" : "accountId",
    status: a.status,
    invitationAccepted: !!a.invitation_accepted_at,
    twoFactorEnrolled: !!a.user.totp_enabled_at,
    recoveryCodesAcknowledged: !!a.recovery_codes_acknowledged_at,
    activated: a.status === "ACTIVE" || !!a.activated_at,
  };
}

/** The appointee opens their onboarding page from the Candidate Portal (no email needed). */
export async function candidatePortalInvitation(user, applicationId, req = null) {
  const out = await prisma.$transaction(async (tx) => {
    const a = await linkedAppointment(tx, user.id, applicationId);
    if (!a || a.status !== "PENDING_ONBOARDING") throw new AppError("There's no Admin Portal account waiting to be set up for this application.", 404, "NOT_FOUND");
    const [locked] = await tx.$queryRaw`SELECT invitation_accepted_at FROM "PlatformAdmin" WHERE user_id = ${a.user_id} AND status = 'PENDING_ONBOARDING' FOR UPDATE`;
    if (!locked) throw CONFLICT("This appointment changed meanwhile. Reload the page.");
    if (locked.invitation_accepted_at) throw CONFLICT(`Your password is already set. Sign in to the Admin Portal with ${a.user.email ? "your platform email" : `your Account ID ${a.user.user_ref}`} to continue.`);
    const owner = a.appointed_by_id ?? (await tx.user.findFirst({ where: { role: "PLATFORM_OWNER" }, select: { id: true } }))?.id;
    // The session user carries only id/role: read the signed-in account's own email (recorded as
    // the invitation's recipient; nothing is emailed for a portal-opened link).
    const me = await tx.user.findUnique({ where: { id: user.id }, select: { email: true } });
    const inv = await createInvitation(tx, { id: owner }, { id: a.user_id, appointed_by_id: owner }, me?.email);
    await tx.platformInvitation.update({ where: { id: inv.id }, data: { email_status: "NOT_SENT", email_error_code: PORTAL_INVITATION_CODE } });
    await audit.record({ actor: { id: user.id, role: user.role, label: null }, action: "admin.invitation_opened_in_candidate_portal", target: { type: "User", id: a.user_id }, details: { application_id: applicationId }, req }, tx);
    return { token: inv.token, expiresAt: inv.expiresAt, accountId: a.user.user_ref };
  });
  // Same-origin path: works wherever the Candidate Portal is open (local or live).
  return { url: `/admin/onboarding?token=${encodeURIComponent(out.token)}`, expiresAt: out.expiresAt, accountId: out.accountId };
}

/** Public: what an onboarding link is for (no secrets; minimal personal data). */
export async function inspectInvitation(token) {
  const inv = await prisma.platformInvitation.findUnique({ where: { token_hash: tokenHash(token) } });
  const valid = inv && !inv.accepted_at && !inv.revoked_at && inv.expires_at > new Date() && inv.admin_user_id;
  if (!valid) throw new AppError("This onboarding link isn't valid any more. Ask the platform owner for a new one.", 400, "INVITATION_INVALID");
  const u = await prisma.user.findUnique({ where: { id: inv.admin_user_id }, select: { name: true, email: true, user_ref: true, platform_admin: { select: { status: true, responsibilities: { select: { responsibility: { select: { name: true } } } } } } } });
  if (u?.platform_admin?.status !== "PENDING_ONBOARDING") throw new AppError("This onboarding link isn't valid any more. Ask the platform owner for a new one.", 400, "INVITATION_INVALID");
  return { name: u.name, email: u.email, accountId: u.user_ref, signInWith: u.email ? "email" : "accountId", responsibilities: u.platform_admin.responsibilities.map((r) => r.responsibility.name), expiresAt: inv.expires_at };
}

/**
 * Public, rate-limited: accept the invitation and set the password (the link proves the
 * email). Single use. Returns nothing secret; the person then signs in at /admin/login and
 * sets up two-factor there (the normal setup flow), then confirms the recovery codes.
 */
export async function acceptInvitation(input = {}, req = null) {
  const password = checkNewPassword(input.password);
  const hash = await bcrypt.hash(password, 12);
  const now = new Date();
  const user = await prisma.$transaction(async (tx) => {
    const [inv] = await tx.$queryRaw`SELECT id, admin_user_id, accepted_at, revoked_at, expires_at FROM "PlatformInvitation" WHERE token_hash = ${tokenHash(input.token)} FOR UPDATE`;
    if (!inv || inv.accepted_at || inv.revoked_at || inv.expires_at <= now || !inv.admin_user_id) {
      throw new AppError("This onboarding link isn't valid any more. Ask the platform owner for a new one.", 400, "INVITATION_INVALID");
    }
    const { count } = await tx.platformAdmin.updateMany({ where: { user_id: inv.admin_user_id, status: "PENDING_ONBOARDING", invitation_accepted_at: null }, data: { invitation_accepted_at: now } });
    if (count !== 1) throw new AppError("This onboarding link isn't valid any more. Ask the platform owner for a new one.", 400, "INVITATION_INVALID");
    await tx.platformInvitation.update({ where: { id: inv.id }, data: { accepted_at: now } });
    const u = await tx.user.update({ where: { id: inv.admin_user_id }, data: { password_hash: hash, email_verified_at: now, token_version: { increment: 1 } } });
    await audit.record({ actor: { id: u.id, role: "PLATFORM_ADMIN", label: u.email ?? u.user_ref }, action: "admin.invitation_accepted", target: { type: "User", id: u.id }, req }, tx);
    return u;
  });
  const how = user.email ? "your email" : `your Account ID ${user.user_ref}`;
  return { message: `Password set. Now sign in at the Admin Portal with ${how} to set up two-factor sign-in.`, email: user.email, accountId: user.user_ref, signInWith: user.email ? "email" : "accountId", next: "/admin/login" };
}

/**
 * Owner-only: the final step. Needs invitation accepted + 2FA enrolled + recovery codes
 * acknowledged. Optionally replaces the responsibilities (explicit, never "all").
 */
export async function activate(actor, rawId, input = {}, req = null) {
  ownerOnly(actor, "grant");
  const id = parseId(rawId);
  const reason = parseReason(input.reason);
  const appointment = await prisma.$transaction(async (tx) => {
    const t = await lockTarget(tx, actor, id);
    if (t.status !== "PENDING_ONBOARDING") throw CONFLICT(t.status === "REVOKED" ? "This appointment was revoked." : "This administrator isn't waiting for activation.");
    const missing = [!t.invitation_accepted_at && "invitation not accepted", !t.totp_enabled_at && "two-factor not set up", !t.recovery_codes_acknowledged_at && "recovery codes not confirmed"].filter(Boolean);
    if (missing.length) throw CONFLICT(`Onboarding isn't complete: ${missing.join(", ")}.`);
    let resp = null;
    if (Array.isArray(input.responsibilities)) {
      resp = await knownResponsibilities(tx, input.responsibilities);
      const grants = await tx.platformAdmin.findUnique({ where: { user_id: id }, select: { permissions: true } });
      if (!resp.length && !grants.permissions.length) throw INVALID("Assign at least one responsibility.");
      await tx.adminResponsibility.deleteMany({ where: { admin_id: id } });
      await tx.adminResponsibility.createMany({ data: resp.map((k) => ({ admin_id: id, responsibility_key: k, assigned_by_id: auditActor(actor).id })) });
    }
    await assertKeepsPermissions(tx, id, "This administrator has no responsibilities. Assign at least one before activating.");
    const { count } = await tx.platformAdmin.updateMany({ where: { user_id: id, status: "PENDING_ONBOARDING" }, data: { status: "ACTIVE", activated_at: new Date(), activated_by_id: auditActor(actor).id } });
    if (count !== 1) throw CONFLICT("This administrator was changed meanwhile. Reload and try again.");
    if (t.application_id) {
      await tx.application.update({ where: { id: t.application_id }, data: { status: "APPOINTED", decided_at: new Date() } });
      await tx.applicationEvent.create({
        data: {
          application_id: t.application_id,
          actor_id: auditActor(actor).id,
          from_status: "ONBOARDING",
          to_status: "APPOINTED",
          kind: "appointed",
          message: "Your appointment is complete. Welcome to the IsokoHub platform team.",
        },
      });
    }
    await audit.record({ actor: auditActor(actor), action: "admin.activated", target: { type: "User", id }, reason, details: auditDetails(actor, { email: t.email, ...(resp && { responsibilities: resp }) }), req }, tx);
    return t;
  });
  await email.sendNotice({ id, email: await deliveryEmailOf(prisma, id), name: appointment.name }, {
    kind: "admin-activated",
    subject: "Your IsokoHub Admin Portal access is active",
    heading: "Your access is active",
    lines: ["The platform owner activated your administrator access. Sign in with your sign-in email or Account ID, your password and your authenticator code."],
    link: email.appUrl("/admin/login"),
    linkLabel: "Open the Admin Portal",
  });
  return get(actor, id);
}

/** Owner-only: pending appointments and their onboarding progress. */
export async function invitations(actor) {
  ownerOnly(actor, "read");
  const [pending, rows] = await Promise.all([
    list(actor, { status: "PENDING_ONBOARDING" }),
    prisma.platformInvitation.findMany({
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      take: 200,
      select: {
        id: true, email: true, admin_user_id: true, created_at: true, expires_at: true,
        accepted_at: true, revoked_at: true, email_status: true, email_last_attempt_at: true,
        email_accepted_at: true, provider_message_id: true, email_error_code: true,
      },
    }),
  ]);
  const userIds = [...new Set(rows.map((row) => row.admin_user_id).filter(Boolean))];
  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, name: true, platform_admin: { select: { status: true } } },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return {
    ...pending,
    invitations: rows.map((row) => ({
      ...invitationSummary(row),
      email: row.email,
      adminId: row.admin_user_id,
      adminName: byId.get(row.admin_user_id)?.name || null,
      adminStatus: byId.get(row.admin_user_id)?.platform_admin?.status || null,
    })),
  };
}
