import prisma from "../../utils/prisma.js";
import * as audit from "../audit.js";
import { AppError } from "../../utils/errors.js";
import { authorize, auditActor, auditDetails, parseId, parseReason, NOT_FOUND, CONFLICT } from "../actors.js";
import * as email from "../../services/email/emailService.js";

const MAX_HOURS = 72;

export function parseDurationHours(value) {
  const hours = Number(value);
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) {
    throw new AppError(`Choose a whole number of hours from 1 to ${MAX_HOURS}.`, 400, "INVALID_2FA_SUSPENSION_DURATION");
  }
  return hours;
}

async function target(rawId) {
  const id = parseId(rawId, "Platform account");
  const u = await prisma.user.findFirst({
    where: { id, role: { in: ["PLATFORM_OWNER", "PLATFORM_ADMIN"] } },
    select: { id: true, name: true, email: true, role: true, totp_enabled_at: true, platform_admin: { select: { status: true } } },
  });
  if (!u || !u.totp_enabled_at || (u.role === "PLATFORM_ADMIN" && u.platform_admin?.status !== "ACTIVE")) throw NOT_FOUND("Active enrolled platform account");
  return u;
}

async function notify(user, phase, until) {
  const details = phase === "started"
    ? `Two-factor enforcement is temporarily suspended until ${until.toISOString()}. Sensitive platform changes remain unavailable.`
    : "Two-factor enforcement has been restored. Sign-in again with your authenticator.";
  try {
    return await email.sendNotice(user, {
      kind: `platform-2fa-suspension-${phase}`,
      subject: phase === "started" ? "Temporary IsokoHub security change" : "IsokoHub two-factor enforcement restored",
      heading: phase === "started" ? "Temporary two-factor suspension" : "Two-factor enforcement restored",
      lines: [details, "If you did not expect this change, contact the platform owner immediately."],
      link: email.appUrl("/admin/login"),
      linkLabel: "Open the Admin Portal",
    });
  } catch (error) {
    console.error(`[platform-2fa] ${phase} notification failed for account ${user.id} (${error?.name || "Error"}).`);
    return null;
  }
}

async function markNotificationSent(userId, phase, suspendedAt, restoredAt = null) {
  const where = {
    user_id: userId,
    two_factor_suspended_at: suspendedAt,
    ...(phase === "started"
      ? { two_factor_suspend_notification_sent_at: null }
      : { two_factor_restored_at: restoredAt, two_factor_restore_notification_sent_at: null }),
  };
  await prisma.platformAuthState.updateMany({
    where,
    data: phase === "started"
      ? { two_factor_suspend_notification_sent_at: new Date() }
      : { two_factor_restore_notification_sent_at: new Date() },
  });
}

export async function suspend(actor, rawId, rawHours, rawReason, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  await processExpired();
  const id = parseId(rawId, "Platform account");
  const hours = parseDurationHours(rawHours);
  const reason = parseReason(rawReason);
  const u = await target(String(id));

  const state = await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} AND role IN ('PLATFORM_OWNER', 'PLATFORM_ADMIN') FOR UPDATE`;
    if (!locked) throw NOT_FOUND("Platform account");
    const [row] = await tx.$queryRaw`
      INSERT INTO "PlatformAuthState"
        ("user_id", "two_factor_suspended_at", "two_factor_suspended_until", "two_factor_suspension_reason",
         "two_factor_restored_at", "two_factor_suspend_notification_sent_at", "two_factor_restore_notification_sent_at", "updated_at")
      VALUES
        (${id}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + (${hours} * INTERVAL '1 hour'), ${reason},
         NULL, NULL, NULL, CURRENT_TIMESTAMP)
      ON CONFLICT ("user_id") DO UPDATE SET
        "two_factor_suspended_at" = CURRENT_TIMESTAMP,
        "two_factor_suspended_until" = CURRENT_TIMESTAMP + (${hours} * INTERVAL '1 hour'),
        "two_factor_suspension_reason" = ${reason},
        "two_factor_restored_at" = NULL,
        "two_factor_suspend_notification_sent_at" = NULL,
        "two_factor_restore_notification_sent_at" = NULL,
        "updated_at" = CURRENT_TIMESTAMP
      WHERE "PlatformAuthState"."two_factor_suspended_until" IS NULL
         OR "PlatformAuthState"."two_factor_restored_at" IS NOT NULL
      RETURNING "two_factor_suspended_at", "two_factor_suspended_until"`;
    if (!row) throw CONFLICT("This account already has an active temporary two-factor suspension.");
    await audit.record({
      actor: auditActor(actor),
      action: "platform.2fa.temporary_suspension_started",
      target: { type: "User", id },
      reason,
      details: auditDetails(actor, { role: u.role, started_at: row.two_factor_suspended_at, expires_at: row.two_factor_suspended_until, duration_hours: hours }),
      req,
    }, tx);
    return row;
  });

  const delivery = await notify(u, "started", state.two_factor_suspended_until);
  if (delivery?.via) await markNotificationSent(id, "started", state.two_factor_suspended_at);
  return { message: "Temporary 2FA suspension started; existing authenticator and recovery codes were preserved.", startedAt: state.two_factor_suspended_at, expiresAt: state.two_factor_suspended_until, notification: delivery?.via ?? "failed" };
}

export async function reenable(actor, rawId, rawReason, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  await processExpired();
  const id = parseId(rawId, "Platform account");
  const reason = parseReason(rawReason);
  const u = await target(String(id));
  const state = await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw`
      UPDATE "PlatformAuthState"
      SET "two_factor_restored_at" = CURRENT_TIMESTAMP, "updated_at" = CURRENT_TIMESTAMP
      WHERE "user_id" = ${id}
        AND "two_factor_suspended_until" > CURRENT_TIMESTAMP
        AND "two_factor_restored_at" IS NULL
      RETURNING "two_factor_suspended_at", "two_factor_suspended_until", "two_factor_restored_at"`;
    if (!row) throw CONFLICT("This account has no active temporary two-factor suspension.");
    await audit.record({
      actor: auditActor(actor),
      action: "platform.2fa.temporary_suspension_ended",
      target: { type: "User", id },
      reason,
      details: auditDetails(actor, { role: u.role, started_at: row.two_factor_suspended_at, expires_at: row.two_factor_suspended_until, restored_at: row.two_factor_restored_at }),
      req,
    }, tx);
    return row;
  });
  const delivery = await notify(u, "restored", state.two_factor_suspended_until);
  if (delivery?.via) await markNotificationSent(id, "restored", state.two_factor_suspended_at, state.two_factor_restored_at);
  return { message: "Two-factor enforcement was restored; existing authenticator and recovery codes remain intact.", startedAt: state.two_factor_suspended_at, expiresAt: state.two_factor_suspended_until, notification: delivery?.via ?? "failed" };
}

/** Expiry is enforced by PostgreSQL time on every login and platform request. */
export async function processExpired() {
  const expired = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw`
      UPDATE "PlatformAuthState"
      SET "two_factor_restored_at" = CURRENT_TIMESTAMP, "updated_at" = CURRENT_TIMESTAMP
      WHERE "two_factor_suspended_until" <= CURRENT_TIMESTAMP
        AND "two_factor_suspended_until" IS NOT NULL
        AND "two_factor_restored_at" IS NULL
      RETURNING "user_id", "two_factor_suspended_at", "two_factor_suspended_until", "two_factor_suspension_reason", "two_factor_restored_at"`;
    for (const row of rows) {
      await audit.record({
        actor: { id: null, role: "SYSTEM", label: "system: automatic 2FA restoration" },
        action: "platform.2fa.temporary_suspension_expired",
        target: { type: "User", id: row.user_id },
        reason: row.two_factor_suspension_reason,
        details: { started_at: row.two_factor_suspended_at, expires_at: row.two_factor_suspended_until, restored_at: row.two_factor_restored_at },
      }, tx);
    }
    return rows;
  });
  const pending = await prisma.platformAuthState.findMany({
    where: {
      OR: [
        { two_factor_suspended_at: { not: null }, two_factor_suspend_notification_sent_at: null },
        { two_factor_restored_at: { not: null }, two_factor_restore_notification_sent_at: null },
      ],
    },
    select: {
      user_id: true,
      two_factor_suspended_at: true,
      two_factor_suspended_until: true,
      two_factor_restored_at: true,
      two_factor_suspend_notification_sent_at: true,
      two_factor_restore_notification_sent_at: true,
    },
  });
  for (const row of pending) {
    const user = await prisma.user.findUnique({ where: { id: row.user_id }, select: { id: true, name: true, email: true } });
    if (!user) continue;
    if (!row.two_factor_suspend_notification_sent_at) {
      const delivery = await notify(user, "started", row.two_factor_suspended_until);
      if (delivery?.via) await markNotificationSent(row.user_id, "started", row.two_factor_suspended_at);
    }
    if (row.two_factor_restored_at && !row.two_factor_restore_notification_sent_at) {
      const delivery = await notify(user, "restored", row.two_factor_suspended_until);
      if (delivery?.via) await markNotificationSent(row.user_id, "restored", row.two_factor_suspended_at, row.two_factor_restored_at);
    }
  }
}

export function startExpiryWorker() {
  const tick = () => {
    processExpired().catch((error) => {
      console.error(`[platform-2fa] Expiry processing failed (${error?.name || "Error"}${error?.code ? `/${error.code}` : ""}).`);
    });
  };
  tick();
  const timer = setInterval(tick, 60_000);
  timer.unref();
  return timer;
}

export async function isSuspended(userId) {
  const [row] = await prisma.$queryRaw`
    SELECT EXISTS (
      SELECT 1 FROM "PlatformAuthState"
      WHERE "user_id" = ${userId}
        AND "two_factor_suspended_until" > CURRENT_TIMESTAMP
        AND "two_factor_restored_at" IS NULL
    ) AS active`;
  return row.active === true;
}

export { MAX_HOURS };
