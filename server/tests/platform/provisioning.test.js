// Terminal provisioning safety: database preflight BEFORE any prompt or write, the owner's
// two-factor enrolment and current code required to appoint an admin (D2), actor_label set,
// one owner only, owner recovery never creates an owner, and the seed guard (D1).
//
// A throwaway DATABASE on the test branch's server stands in for "a database without
// migration 5" (like the shared database today) and for "a fresh database" (seed). Every
// destructive statement there first checks current_database(). It is dropped at the end.
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { test, after } from "node:test";
import {
  prisma, totp, check, prepareDatabase, makeUser, enrolDirectly, fresh, TEST_URL, SERVER_DIR, cleanup, mail,
} from "./harness.js";

const { PrismaClient } = await import("@prisma/client");
const provisioning = await import("../../src/platform/admins/provisioning.js");
const adminService = await import("../../src/platform/admins/adminService.js");
const { recoverOwner } = await import("../../src/platform/auth/ownerRecovery.js");
const { seedRefusals } = await import("../../prisma/seedGuard.js");

const SIDE_DB = `pf_${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}`;
const schemaUrl = (() => {
  const u = new URL(TEST_URL);
  u.pathname = `/${SIDE_DB}`;
  return u.toString();
})();
let side = null;
/** Runs SQL on the throwaway database only (refuses anywhere else). */
async function onSide(sql) {
  const [{ db }] = await side.$queryRawUnsafe("select current_database() as db");
  if (db !== SIDE_DB) throw new Error(`refusing: connected to ${db}, not ${SIDE_DB}`);
  return side.$executeRawUnsafe(sql);
}
/** (Re)creates the throwaway database with every migration applied. */
async function freshSideDatabase() {
  await side?.$disconnect();
  await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${SIDE_DB}" WITH (FORCE)`);
  await prisma.$executeRawUnsafe(`CREATE DATABASE "${SIDE_DB}"`);
  const deploy = node(PRISMA_CLI, ["migrate", "deploy"], { DATABASE_URL: schemaUrl, DIRECT_URL: schemaUrl });
  side = new PrismaClient({ datasourceUrl: schemaUrl, log: [] });
  return deploy;
}

after(async () => {
  await side?.$disconnect();
  await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${SIDE_DB}" WITH (FORCE)`).catch(() => {});
  await cleanup();
});

const node = (file, argv = [], env = {}) =>
  spawnSync(process.execPath, [path.join(SERVER_DIR, file), ...argv], { cwd: SERVER_DIR, env: { ...process.env, ...env }, input: "", encoding: "utf8", timeout: 300000 });
const script = (name, argv, env) => node(`scripts/platform/${name}`, argv, env);
const PRISMA_CLI = "node_modules/prisma/build/index.js";

test("preflight runs before any prompt or write", async (t) => {
  await prepareDatabase();
  // A database like the shared one today: migrations 0-4 only (migration 5's objects removed).
  const deploy = await freshSideDatabase();
  await check(t, deploy.status === 0, `throwaway database ${SIDE_DB} created on the test branch`, deploy.stderr?.slice(-300));
  await onSide(`DROP TRIGGER "AuditLog_append_only" ON "AuditLog"`);
  await onSide(`DROP TRIGGER "AuditLog_no_truncate" ON "AuditLog"`);
  await onSide(`DROP TABLE "PlatformAuthState"`);
  await onSide(`DROP TABLE "AuthRateLimit"`);
  await onSide(`ALTER TABLE "AuditLog" DROP COLUMN "actor_label"`);
  await onSide(`DELETE FROM "_prisma_migrations" WHERE migration_name = '5_platform_auth_hardening'`);

  const problems = await provisioning.preflight(side, { needKeys: true });
  await check(t, problems.some((p) => p.includes("5_platform_auth_hardening")) && problems.some((p) => p.includes("actor_label") && p.includes("PlatformAuthState")), "preflight names the missing migration and objects", problems);
  await check(t, (await provisioning.preflight(prisma, { needKeys: true })).length === 0, "preflight passes on the fully migrated test database");

  // The real scripts against that database: refused at preflight, before any question.
  const before = await side.$queryRawUnsafe(`SELECT (SELECT count(*)::int FROM "User") users, (SELECT count(*)::int FROM "AuditLog") audit`);
  for (const [name, argv] of [
    ["add-admin.js", ["--email", "someone@example.test", "--platform-email", "staff@example.test", "--responsibilities", "customer_support", "--employment", "EMPLOYEE"]],
    ["bootstrap-owner.js", ["--email", "someone@example.test"]],
  ]) {
    const r = script(name, argv, { DATABASE_URL: schemaUrl, DIRECT_URL: schemaUrl });
    const out = `${r.stdout}${r.stderr}`;
    await check(
      t,
      r.status === 1 && /Database preflight failed/.test(out) && /5_platform_auth_hardening/.test(out) && !/interactive terminal|Type the email|Your full name/.test(out),
      `${name}: refused at preflight (missing migration 5), before the terminal check and any prompt`,
      out.slice(-400),
    );
  }
  const afterCounts = await side.$queryRawUnsafe(`SELECT (SELECT count(*)::int FROM "User") users, (SELECT count(*)::int FROM "AuditLog") audit`);
  await check(t, JSON.stringify(before) === JSON.stringify(afterCounts), "…and nothing was written", { before, afterCounts });

  const r = script("add-admin.js", ["--email", "someone@example.test", "--platform-email", "staff@example.test", "--responsibilities", "customer_support", "--employment", "EMPLOYEE"], { PLATFORM_SECRET_KEY: "", PLATFORM_JWT_SECRET: "" });
  await check(t, r.status === 1 && /not configured/.test(r.stderr) && !/interactive terminal/.test(r.stderr), "add-admin.js without the Admin Portal keys → refused at preflight", r.stderr.slice(-300));
});

test("one owner; recovery never creates one; owner readiness before appointments", async (t) => {
  // No owner yet in the test database.
  let refused = await provisioning.assertOwnerReady().then(() => "ok", (e) => e.message);
  await check(t, /no platform owner/.test(refused), "missing owner is detected and reported", refused);
  const a = await makeUser("pv-owner-a");
  const b = await makeUser("pv-owner-b");
  refused = await recoverOwner({ email: a.email, operator: "Test Operator", reason: "no owner case" }).then(() => "ran", (e) => e.message);
  await check(t, /no platform owner/.test(refused), "owner recovery with no owner → refused (it never creates one)", refused);
  await check(t, (await prisma.user.findUnique({ where: { id: a.id } })).role === "CUSTOMER", "…the account stays a customer");

  // Two bootstraps at the same moment: exactly one owner.
  const res = await Promise.allSettled([
    provisioning.bootstrapOwner({ userId: a.id, operator: "Test Operator" }),
    provisioning.bootstrapOwner({ userId: b.id, operator: "Test Operator" }),
  ]);
  const owners = await prisma.user.findMany({ where: { role: "PLATFORM_OWNER" } });
  await check(t, res.filter((x) => x.status === "fulfilled").length === 1 && owners.length === 1, "two simultaneous bootstraps → exactly one owner", res.map((x) => x.status));
  const owner = owners[0];
  const other = owner.id === a.id ? b : a;
  {
    const row = await prisma.auditLog.findFirst({ where: { action: "owner.bootstrap", target_id: String(owner.id) } });
    await check(t, row?.actor_label === "terminal: Test Operator" && row.actor_role === "SYSTEM" && row.details.via === "terminal", "owner.bootstrap audit has actor_label 'terminal: <operator>'", row);
  }
  refused = await provisioning.bootstrapOwner({ userId: other.id, operator: "Test Operator" }).then(() => "ran", (e) => e.message);
  await check(t, /already has a platform owner/.test(refused), "a second bootstrap → refused", refused);
  const direct = await prisma.user.update({ where: { id: other.id }, data: { role: "PLATFORM_OWNER" } }).then(() => "allowed", (e) => e.code);
  await check(t, direct === "P2002", "even a direct database update to a second owner is refused (unique index)", direct);
  refused = await recoverOwner({ email: other.email, operator: "Test Operator", reason: "wrong person" }).then(() => "ran", (e) => e.message);
  await check(t, /not the platform owner's email/.test(refused) && (await prisma.user.count({ where: { role: "PLATFORM_OWNER" } })) === 1, "recovery with another account's email → refused; still one owner", refused);

  // D2: no administrator before the owner has finished two-factor enrolment.
  const target = await makeUser("pv-target");
  const runAdd = () => script("add-admin.js", ["--email", target.email, "--platform-email", mail("pv-target-staff"), "--responsibilities", "customer_support", "--employment", "EMPLOYEE"]);
  let r = runAdd();
  await check(t, r.status === 1 && /hasn't finished two-factor enrolment/.test(r.stderr) && !/interactive terminal/.test(r.stderr), "add-admin.js: owner not enrolled → refused before any prompt", r.stderr.slice(-300));
  const ownerKey = await enrolDirectly(owner);
  r = runAdd();
  await check(t, r.status === 1 && /no unused recovery codes/.test(r.stderr), "owner enrolled but without recovery codes → refused", r.stderr.slice(-300));
  await prisma.recoveryCode.createMany({ data: totp.newRecoveryCodes(2).map((c) => ({ user_id: owner.id, code_hash: totp.hashRecoveryCode(owner.id, c) })) });
  r = runAdd();
  await check(t, r.status === 1 && /interactive terminal/.test(r.stderr) && !/Type the email/.test(r.stdout), "all checks pass → only then the terminal requirement (no prompt without a terminal)", r.stderr.slice(-300));
  await check(t, (await prisma.user.findUnique({ where: { id: target.id } })).role === "CUSTOMER", "…and the target is still a customer");

  // The appointment itself: the owner's CURRENT code is required (ownerTerminalActor), and the
  // appointment creates a DEDICATED platform account linked to the marketplace account.
  const t0 = await prisma.user.findUnique({ where: { id: target.id } });
  const wrong = await provisioning.ownerTerminalActor({ operator: "Test Operator", ownerCode: "000000" }).then(() => "ran", (e) => e.code);
  await check(t, wrong === "PLATFORM_CODE_INVALID", "wrong owner code → no owner authority", wrong);
  const failed = await prisma.auditLog.findFirst({ where: { action: "platform.2fa.failed", target_id: String(owner.id) }, orderBy: { id: "desc" } });
  await check(t, failed?.details?.context === "terminal_owner_approval", "the wrong owner code is audited", failed?.details);
  const code = await fresh(owner.id, ownerKey);
  const actor = await provisioning.ownerTerminalActor({ operator: "Test Operator", ownerCode: code, host: "test" });
  const staffEmail = mail("pv-target-staff");
  const done = await adminService.appoint(actor, { source: "DIRECT", from: target.email, platformEmail: staffEmail, responsibilities: ["customer_support"], employmentType: "EMPLOYEE", reason: "Provisioning test appointment" });
  const staff = await prisma.user.findUnique({ where: { email: staffEmail }, include: { platform_admin: true } });
  const after1 = await prisma.user.findUnique({ where: { id: target.id } });
  await check(
    t,
    staff && done.id === staff.id && staff.role === "PLATFORM_ADMIN" && staff.password_hash === null && staff.platform_admin?.status === "PENDING_ONBOARDING" && staff.platform_admin.appointed_by_id === owner.id && staff.platform_admin.linked_user_id === target.id,
    "right owner code → a NEW platform account, PENDING_ONBOARDING, linked to the marketplace account, appointed_by = owner",
    { done: done.id, staff: staff?.platform_admin },
  );
  await check(t, after1.role === "CUSTOMER" && after1.token_version === t0.token_version && after1.password_hash === t0.password_hash, "…the marketplace account itself is unchanged");
  {
    const row = await prisma.auditLog.findFirst({ where: { action: "admin.appointed", target_id: String(staff.id) } });
    await check(t, row && row.actor_id === owner.id && row.actor_role === "PLATFORM_OWNER" && row.actor_label === "terminal: Test Operator" && row.details.source === "DIRECT", "admin.appointed audited: actor = owner, actor_label 'terminal: <operator>'", row);
  }
  const replay = await provisioning.ownerTerminalActor({ operator: "Test Operator", ownerCode: code }).then(() => "ran", (e) => e.code);
  await check(t, replay === "PLATFORM_CODE_INVALID", "the same owner code can't approve a second command", replay);
  const again = await adminService.appoint(await provisioning.ownerTerminalActor({ operator: "Test Operator", ownerCode: await fresh(owner.id, ownerKey) }), { source: "DIRECT", from: target.email, platformEmail: mail("pv-target-staff2"), responsibilities: ["customer_support"], employmentType: "EMPLOYEE", reason: "Second appointment attempt" }).then(() => "ran", (e) => e.message);
  await check(t, again !== "ran" && (await prisma.user.count({ where: { email: mail("pv-target-staff2") } })) === 0, "a second live appointment for the same marketplace account → refused", again);
  const self = await adminService.appoint(await provisioning.ownerTerminalActor({ operator: "Test Operator", ownerCode: await fresh(owner.id, ownerKey) }), { source: "DIRECT", from: staff.email, platformEmail: mail("pv-target-staff3"), responsibilities: ["customer_support"], employmentType: "EMPLOYEE", reason: "Appointing a platform account" }).then(() => "ran", (e) => e.message);
  await check(t, self !== "ran", "a platform account can't be the linked marketplace account", self);
  await prisma.user.deleteMany({ where: { email: { in: [staffEmail] } } });
});

test("seed guard (D1)", async (t) => {
  const reasons = await seedRefusals(prisma);
  await check(t, reasons.some((r) => /audit log/.test(r)), "the test database (audit trail, platform accounts) → seed refused", reasons);
  const users = await prisma.user.count();
  const r = node("prisma/seed.js", [], { DATABASE_URL: TEST_URL, DIRECT_URL: TEST_URL });
  await check(t, r.status === 1 && /Refusing to seed/.test(r.stderr) && (await prisma.user.count()) === users, "npm run db:seed there → refused, nothing deleted", r.stderr.slice(-300));

  // A fresh schema: allowed; reseeding seed-only data: allowed; once real activity exists: refused.
  const deploy = await freshSideDatabase();
  await check(t, deploy.status === 0 && (await seedRefusals(side)).length === 0, "a freshly migrated, empty database → seed allowed");
  let s = node("prisma/seed.js", [], { DATABASE_URL: schemaUrl, DIRECT_URL: schemaUrl });
  const seeded = await side.$queryRawUnsafe(`SELECT count(*)::int n, count(*) FILTER (WHERE email NOT LIKE '%@campusbite.test')::int other, min(id)::int first FROM "User"`);
  await check(t, s.status === 0 && seeded[0].n > 0 && seeded[0].other === 0, "the seed runs there (with the append-only audit triggers in place)", { status: s.status, seeded, err: s.stderr.slice(-300) });
  s = node("prisma/seed.js", [], { DATABASE_URL: schemaUrl, DIRECT_URL: schemaUrl });
  const reseeded = await side.$queryRawUnsafe(`SELECT count(*)::int n, min(id)::int first FROM "User"`);
  await check(t, s.status === 0 && reseeded[0].n === seeded[0].n && reseeded[0].first === 1, "reseeding seed-only data works; ids restart at 1", { status: s.status, first: seeded, again: reseeded, err: s.stderr.slice(-400) });
  await onSide(`INSERT INTO "AuditLog" (actor_role, action) VALUES ('SYSTEM', 'test.activity')`);
  s = node("prisma/seed.js", [], { DATABASE_URL: schemaUrl, DIRECT_URL: schemaUrl });
  await check(t, s.status === 1 && /audit log has 1 record/.test(s.stderr) && (await side.user.count()) === reseeded[0].n, "after any audit activity → refused, nothing deleted", s.stderr.slice(-300));
  await onSide(`INSERT INTO "User" (name, email, role) VALUES ('Real Person', 'real.person@example.org', 'CUSTOMER')`);
  const extra = await seedRefusals(side);
  await check(t, extra.some((x) => /didn't create/.test(x)), "a non-seed account → refused", extra);
});
