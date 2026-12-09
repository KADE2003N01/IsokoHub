// G2: the unified terminal CLI (npm run ops). In-process runs of cli.run() with a scripted
// terminal and the real services, plus real child processes for what only a process can
// show: the read-only connection, and refusal without a terminal before any prompt.
// Also: owner password reset, owner recovery-code regeneration and owner recovery with
// --with-password (service level; the script's prompts are covered by the no-TTY check).
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test, after } from "node:test";
import {
  prisma, totp, bcrypt, check, prepareDatabase, makeUser, enrolDirectly, fresh, TEST_URL, SERVER_DIR, cleanup, mail, remember,
} from "./harness.js";

const { run, COMMANDS, helpText } = await import("../../scripts/ops/cli.js");
const provisioning = await import("../../src/platform/admins/provisioning.js");
const { recoverOwner } = await import("../../src/platform/auth/ownerRecovery.js");
const svc = {
  customers: await import("../../src/platform/customers/service.js"),
  vendors: await import("../../src/platform/vendors/service.js"),
  admins: await import("../../src/platform/admins/adminService.js"),
  owner: await import("../../src/platform/owner/service.js"),
  audit: await import("../../src/platform/auditQuery.js"),
  insights: await import("../../src/platform/insights/service.js"),
  recruitment: await import("../../src/platform/recruitment/service.js"),
  support: await import("../../src/platform/support/service.js"),
  marketplace: await import("../../src/platform/marketplace/service.js"),
  settings: await import("../../src/platform/settings.js"),
  twoFactor: await import("../../src/platform/auth/temporaryTwoFactor.js"),
  staff: await import("../../src/platform/businessStaffManagement.js"),
};

after(async () => {
  await prisma.user.deleteMany({ where: { email: { startsWith: "platformtest+" } } });
  await cleanup();
});

const deps = {
  svc,
  hostLabel: () => "test-branch",
  preflight: (o) => provisioning.assertPreflight(o),
  assertOwnerReady: () => provisioning.assertOwnerReady(),
  ownerTerminalActor: (o) => provisioning.ownerTerminalActor(o),
  verifyReadOnly: async () => true, // the real check is proven by the child-process test below
  runExternal: () => 0,
};
/** A scripted terminal. `answers`: typed lines; `hidden`: hidden inputs (codes, passwords). */
function term({ answers = [], hidden = [], isTTY = true } = {}) {
  const io = { out: "", err: "", asked: [], isTTY };
  io.print = (s) => (io.out += `${s}\n`);
  io.error = (s) => (io.err += `${s}\n`);
  io.ask = async (q) => (io.asked.push(q), answers.shift() ?? "");
  io.askHidden = async (q) => (io.asked.push(q), hidden.shift() ?? "");
  return io;
}
const ops = (argv, io) => run(argv, io, deps);

test("terminal CLI", async (t) => {
  await prepareDatabase();
  const owner = await makeUser("cli-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  await prisma.recoveryCode.createMany({ data: totp.newRecoveryCodes(2).map((c) => ({ user_id: owner.id, code_hash: totp.hashRecoveryCode(owner.id, c) })) });
  const cust = await makeUser("cli-cust");

  // ── Help and registry ──
  let io = term();
  await check(t, (await ops(["help"], io)) === 0 && ["Customers:", "Vendors and businesses:", "Platform administrators:", "Platform owner:"].every((a) => io.out.includes(a)), "help lists every area");
  const kinds = Object.values(COMMANDS).map((c) => c.kind);
  await check(t, Object.keys(COMMANDS).length >= 40 && kinds.includes("read") && kinds.includes("remove") && kinds.includes("grant"), `${Object.keys(COMMANDS).length} commands registered`, Object.keys(COMMANDS).length);
  await check(t, !/password_hash|totp_secret/.test(helpText()), "help mentions no secret fields");
  io = term();
  await check(t, (await ops(["nope:nothing"], io)) === 1 && /Unknown command/.test(io.err), "unknown command → exit 1");

  // ── Read: masked by default ──
  io = term();
  let code = await ops(["customer:show", "--id", String(cust.id), "--json"], io);
  await check(t, code === 0 && !io.out.includes(cust.email) && io.out.includes("pl***@ex***.test"), "read output masks emails", io.out.slice(0, 300));
  io = term();
  await ops(["customer:show", "--id", String(cust.id), "--json", "--show-email"], io);
  await check(t, io.out.includes(cust.email), "--show-email shows them");
  io = term();
  code = await ops(["customer:show", "--id", "abc"], io);
  await check(t, code === 1 && /id/i.test(io.err), "a bad id → clear error, exit 1", io.err);

  // ── Write: refused without a terminal, before any prompt ──
  io = term({ isTTY: false, answers: ["SUSPEND", "Test Operator", "should never be read"] });
  code = await ops(["customer:suspend", "--id", String(cust.id)], io);
  await check(t, code === 1 && /interactive terminal/.test(io.err) && io.asked.length === 0, "no terminal → refused before any prompt", { err: io.err, asked: io.asked });
  await check(t, (await prisma.user.findUnique({ where: { id: cust.id } })).suspended_at === null, "…nothing changed");

  // ── Remove (no owner code): confirmation word, name, reason ──
  io = term({ answers: ["suspend", "Test Operator", "Fraud report"] });
  code = await ops(["customer:suspend", "--id", String(cust.id)], io);
  await check(t, code === 1 && /Cancelled/.test(io.err) && (await prisma.user.findUnique({ where: { id: cust.id } })).suspended_at === null, "the wrong confirmation word (case matters) → cancelled", io.err);
  io = term({ answers: ["SUSPEND", "Test Operator", "no"] });
  code = await ops(["customer:suspend", "--id", String(cust.id)], io);
  await check(t, code === 1 && /reason/.test(io.err), "a too-short reason → refused", io.err);
  io = term({ answers: ["SUSPEND", "Test Operator", "Fraud report from the shop"] });
  code = await ops(["customer:suspend", "--id", String(cust.id)], io);
  await check(t, code === 0 && (await prisma.user.findUnique({ where: { id: cust.id } })).suspended_at !== null && io.out.includes("Database: test-branch"), "SUSPEND + name + reason → suspended; the target database was shown first", io.err);
  {
    const a = await prisma.auditLog.findFirst({ where: { action: "customer.suspended", target_id: String(cust.id) }, orderBy: { id: "desc" } });
    await check(t, a.actor_role === "SYSTEM_TERMINAL" && a.actor_label === "terminal: Test Operator" && a.details.via === "terminal" && a.details.owner_code_verified === false && a.reason === "Fraud report from the shop", "audited as a terminal action by the named operator", a);
  }

  // ── Grant: the owner's current code ──
  io = term({ answers: ["REINSTATE", "Test Operator", "Report was false"], hidden: ["000000"] });
  code = await ops(["customer:reinstate", "--id", String(cust.id)], io);
  await check(t, code === 1 && (await prisma.user.findUnique({ where: { id: cust.id } })).suspended_at !== null, "reinstating with a wrong owner code → refused, still suspended", io.err);
  io = term({ answers: ["REINSTATE", "Test Operator", "Report was false"], hidden: [await fresh(owner.id, ownerKey)] });
  code = await ops(["customer:reinstate", "--id", String(cust.id)], io);
  await check(t, code === 0 && (await prisma.user.findUnique({ where: { id: cust.id } })).suspended_at === null, "the right owner code → reinstated", io.err);
  {
    const a = await prisma.auditLog.findFirst({ where: { action: "customer.reinstated", target_id: String(cust.id) }, orderBy: { id: "desc" } });
    await check(t, a.actor_id === owner.id && a.actor_role === "PLATFORM_OWNER" && a.details.owner_code_verified === true, "audited with the owner's authority, code verified", a);
  }

  // ── admin:appoint --direct ──
  const staffEmail = mail("cli-staff");
  io = term({ answers: ["APPOINT", "Test Operator", "Hiring support help"], hidden: [await fresh(owner.id, ownerKey)] });
  code = await ops(["admin:appoint", "--direct", "--from", cust.email, "--platform-email", staffEmail, "--responsibilities", "customer_support", "--employment", "VOLUNTEER"], io);
  const staff = await prisma.user.findUnique({ where: { email: staffEmail }, include: { platform_admin: true } });
  await check(t, code === 0 && staff?.platform_admin?.status === "PENDING_ONBOARDING" && staff.platform_admin.linked_user_id === cust.id && !io.out.includes("token="), "admin:appoint --direct → a PENDING_ONBOARDING platform account; no link printed", io.err || io.out.slice(-300));
  io = term({ answers: ["APPOINT", "Test Operator", "Hiring again"], hidden: [] });
  code = await ops(["admin:appoint", "--from", cust.email, "--platform-email", mail("cli-x"), "--responsibilities", "customer_support", "--employment", "VOLUNTEER"], io);
  await check(t, code === 1 && io.asked.length < 4, "without --direct or --application → refused (asked no owner code)", io.err);

  // ── Owner password reset (terminal) ──
  const before = await prisma.user.findUnique({ where: { id: owner.id } });
  const NEW = "Owner-New-Pass-2026";
  io = term({ answers: ["PASSWORD-RESET", "Test Operator", "Owner forgot the password"], hidden: [await fresh(owner.id, ownerKey), NEW, "different"] });
  code = await ops(["owner:password-reset"], io);
  await check(t, code === 1 && /don't match/.test(io.err) && (await prisma.user.findUnique({ where: { id: owner.id } })).password_hash === before.password_hash, "mismatched passwords → nothing changed", io.err);
  io = term({ answers: ["PASSWORD-RESET", "Test Operator", "Owner forgot the password"], hidden: [await fresh(owner.id, ownerKey), NEW, NEW] });
  code = await ops(["owner:password-reset"], io);
  {
    const u = await prisma.user.findUnique({ where: { id: owner.id } });
    await check(t, code === 0 && (await bcrypt.compare(NEW, u.password_hash)) && u.token_version === before.token_version + 1 && u.totp_enabled_at && u.totp_secret_enc === before.totp_secret_enc, "owner:password-reset → new password, sessions ended, 2FA unchanged", io.err);
    await check(t, !io.out.includes(NEW) && !JSON.stringify(await prisma.auditLog.findMany({ where: { target_id: String(owner.id) } })).includes(NEW), "the new password appears in no output or audit row");
  }

  // ── Owner recovery codes regeneration ──
  io = term({ answers: ["RECOVERY-CODES REGENERATE", "Test Operator", "Codes may have been seen"], hidden: [await fresh(owner.id, ownerKey)] });
  code = await ops(["owner:recovery-codes:regenerate"], io);
  const codes = io.out.match(/\b[A-Za-z0-9]{5}-[A-Za-z0-9]{5}\b/g) || [];
  remember(codes);
  await check(t, code === 0 && codes.length === 10 && (await prisma.recoveryCode.count({ where: { user_id: owner.id, used_at: null } })) === 10, "10 new codes shown once; the 2 old ones stop working", { code, n: codes.length, err: io.err });

  // ── Owner recovery --with-password (service) ──
  const recovered = await recoverOwner({ email: owner.email, operator: "Test Operator", reason: "Owner lost phone and password", host: "test", newPassword: "Recovered-Pass-2026" });
  remember(recovered.enrollmentPin);
  {
    const u = await prisma.user.findUnique({ where: { id: owner.id } });
    const a = await prisma.auditLog.findFirst({ where: { action: "platform.owner.recovered", target_id: String(owner.id) }, orderBy: { id: "desc" } });
    await check(t, (await bcrypt.compare("Recovered-Pass-2026", u.password_hash)) && !u.totp_enabled_at && (await prisma.recoveryCode.count({ where: { user_id: owner.id } })) === 0, "recovery --with-password: new password, 2FA off, codes gone", u.totp_enabled_at);
    await check(t, a.details.password_replaced === true && !JSON.stringify(a).includes("Recovered-Pass-2026"), "audited as password_replaced, without the password", a.details);
  }
  const weak = await recoverOwner({ email: owner.email, operator: "Test Operator", reason: "Weak password test", newPassword: "short" }).then(() => "ran", (e) => e.message);
  await check(t, weak !== "ran", "a weak new password → refused", weak);

  // ── Real processes ──
  const node = (argv, env = {}) => spawnSync(process.execPath, [path.join(SERVER_DIR, "scripts/ops/index.js"), ...argv], { cwd: SERVER_DIR, env: { ...process.env, DATABASE_URL: TEST_URL, DIRECT_URL: TEST_URL, ...env }, input: "", encoding: "utf8", timeout: 120000 });
  let r = node(["customer:list"]);
  await check(t, r.status === 0 && /Connection: read-only/.test(r.stdout), "a read command runs on a connection PostgreSQL reports as read-only", r.stderr.slice(-300));
  r = node(["customer:suspend", "--id", String(cust.id)]);
  await check(t, r.status === 1 && /interactive terminal/.test(r.stderr) && !/Type "/.test(r.stdout), "a real write command without a terminal → refused before any prompt", r.stderr.slice(-300));
  r = spawnSync(process.execPath, ["-e", `
    const { PrismaClient } = require("@prisma/client");
    const u = new URL(process.env.U); u.searchParams.set("options", "-c default_transaction_read_only=on");
    const p = new PrismaClient({ datasourceUrl: u.toString(), log: [] });
    p.$executeRawUnsafe("CREATE TEMP TABLE ro_probe (x int)").then(() => { console.log("WROTE"); process.exit(0); }, (e) => { console.log(String(e.message).includes("read-only") ? "REFUSED" : "OTHER " + e.message); process.exit(0); });
  `], { cwd: SERVER_DIR, env: { ...process.env, U: TEST_URL }, encoding: "utf8", timeout: 60000 });
  await check(t, r.stdout.includes("REFUSED"), "PostgreSQL refuses writes on that connection (default_transaction_read_only=on)", r.stdout + r.stderr.slice(-200));
  r = spawnSync(process.execPath, [path.join(SERVER_DIR, "scripts/platform/recover-owner.js"), "--email", owner.email, "--with-password"], { cwd: SERVER_DIR, env: { ...process.env, DATABASE_URL: TEST_URL, DIRECT_URL: TEST_URL }, input: "", encoding: "utf8", timeout: 120000 });
  await check(t, r.status === 1 && /interactive terminal|terminal/.test(r.stdout + r.stderr) && !/Type the owner's email/.test(r.stdout), "recover-owner.js --with-password without a terminal → refused before any prompt", (r.stdout + r.stderr).slice(-300));
});
