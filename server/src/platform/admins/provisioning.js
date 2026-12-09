// Terminal provisioning: owner bootstrap and administrator appointment (scripts/platform/*).
// Everything that can be checked without a person is checked FIRST, read-only, before any
// prompt or write:
//   1. preflight(): every local migration applied (and none unknown), the Stage A.1 schema
//      present, the Admin Portal keys configured where needed;
//   2. readiness: the owner exists and has finished two-factor enrolment with recovery codes
//      left (D2: no administrator before the owner is fully enrolled);
//   3. the target account is eligible.
// Then the script asks for confirmation, the operator's name and (for appointments) the
// owner's CURRENT authenticator code, and only then writes, in one transaction, with an
// audit row whose actor_label names the operator.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";
import prisma from "../../utils/prisma.js";
import { config } from "../../config/env.js";
import { terminalActor } from "../actors.js";
import { checkTotp } from "../auth/authService.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.join(here, "../../../prisma/migrations");

export class Refused extends Error {}

/** Migration folders this code expects to be applied. */
export function localMigrations(dir = MIGRATIONS_DIR) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, "migration.sql")))
    .map((d) => d.name)
    .sort();
}

/**
 * Read-only. Returns a list of problems (empty = OK). Never writes, never prints secrets.
 * `needKeys`: the command needs PLATFORM_SECRET_KEY / PLATFORM_JWT_SECRET (owner-code checks).
 */
export async function preflight(db = prisma, { needKeys = false } = {}) {
  const problems = [];
  const expected = localMigrations();
  let applied = [];
  try {
    applied = (await db.$queryRaw`
      SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`).map((r) => r.migration_name);
  } catch {
    problems.push("This database has no migration history (_prisma_migrations). Run `npm run db:status`.");
    return problems;
  }
  const missing = expected.filter((m) => !applied.includes(m));
  const unknown = applied.filter((m) => !expected.includes(m));
  if (missing.length) problems.push(`Migrations not applied to this database: ${missing.join(", ")}. Review and apply them first (npm run db:status / db:deploy).`);
  if (unknown.length) problems.push(`This database has migrations this code doesn't know: ${unknown.join(", ")}. Update the code first.`);

  const [s] = await db.$queryRaw`
    SELECT
      EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'AuditLog' AND column_name = 'actor_label') AS actor_label,
      to_regclass(format('%I.%I', current_schema(), 'PlatformAuthState')) IS NOT NULL AS auth_state,
      to_regclass(format('%I.%I', current_schema(), 'AuthRateLimit')) IS NOT NULL AS rate_limit,
      (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = current_schema() AND c.relname = 'AuditLog'
         AND t.tgname IN ('AuditLog_append_only', 'AuditLog_no_truncate') AND t.tgenabled <> 'D') AS audit_triggers`;
  const absent = [
    !s.actor_label && 'column "AuditLog"."actor_label"',
    !s.auth_state && 'table "PlatformAuthState"',
    !s.rate_limit && 'table "AuthRateLimit"',
    s.audit_triggers !== 2 && "the enabled AuditLog append-only triggers",
  ].filter(Boolean);
  if (absent.length) problems.push(`Required database objects are missing: ${absent.join(", ")}.`);

  if (needKeys && !config.platform.enabled) {
    problems.push("PLATFORM_SECRET_KEY and PLATFORM_JWT_SECRET are not configured on this machine (see docs/PLATFORM_SECURITY.md).");
  }
  return problems;
}

/** Throws Refused with every preflight problem. */
export async function assertPreflight(options) {
  const problems = await preflight(prisma, options);
  if (problems.length) throw new Refused(`Database preflight failed. Nothing was changed.\n  - ${problems.join("\n  - ")}`);
}

/** D2: the owner must exist, be usable and have finished two-factor enrolment with recovery codes left. */
export async function assertOwnerReady() {
  const owner = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" } });
  if (!owner) throw new Refused("This database has no platform owner. Create one first: npm run owner:bootstrap");
  if (owner.suspended_at || !owner.email_verified_at) throw new Refused("The platform owner account is suspended or unverified. Nothing was changed.");
  if (!owner.totp_enabled_at || !owner.totp_secret_enc) {
    throw new Refused("The platform owner hasn't finished two-factor enrolment. Sign in at /admin/login, enrol the authenticator and save the recovery codes before appointing an administrator. Nothing was changed.");
  }
  const codes = await prisma.recoveryCode.count({ where: { user_id: owner.id, used_at: null } });
  if (codes === 0) {
    throw new Refused("The platform owner has no unused recovery codes. Create new ones in the Admin Portal (Overview → Recovery codes) first. Nothing was changed.");
  }
  return owner;
}

const opLabel = (operator) => `terminal: ${String(operator).trim().slice(0, 100)}`;

/**
 * D2 at the terminal: checks the owner's CURRENT authenticator code with the same rules as
 * sign-in (one use per 30-second step, wrong codes counted toward the owner's lock-out,
 * failures audited) and returns a terminal actor acting with the owner's authority.
 * Granting/restoring commands need this; access-removing commands don't.
 */
export async function ownerTerminalActor({ operator, ownerCode, host = null }) {
  const owner = await assertOwnerReady();
  await checkTotp(owner, ownerCode, null, "terminal_owner_approval");
  return terminalActor(String(operator).trim().slice(0, 100), { owner, host });
}

/** Makes an eligible account the one platform owner. The unique index also stops a second one. */
export async function bootstrapOwner({ userId, operator, host = null }) {
  try {
    return await prisma.$transaction(async (tx) => {
      const [existing] = await tx.$queryRaw`SELECT id FROM "User" WHERE role = 'PLATFORM_OWNER' LIMIT 1`;
      if (existing) throw new Refused("IsokoHub already has a platform owner. There can only be one.");
      const { count } = await tx.user.updateMany({ where: { id: userId, role: "CUSTOMER" }, data: { role: "PLATFORM_OWNER", token_version: { increment: 1 } } });
      if (count !== 1) throw new Refused("The account changed while this was running. Nothing was changed.");
      const u = await tx.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
      await tx.auditLog.create({
        data: {
          actor_role: "SYSTEM",
          actor_label: opLabel(operator),
          action: "owner.bootstrap",
          target_type: "User",
          target_id: String(u.id),
          details: { email: u.email, via: "terminal", host },
        },
      });
      return u;
    });
  } catch (err) {
    // "User_one_platform_owner" (partial unique index) stops a second owner even in a race.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new Refused("IsokoHub already has a platform owner. There can only be one.");
    throw err;
  }
}
