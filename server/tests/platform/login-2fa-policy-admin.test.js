// Stage 2: changing the role-wide sign-in two-factor policies (loginPolicyService.js), through
// the API (PUT/GET /platform/security/login-2fa), the terminal CLI and the expiry worker.
//
// Covers: owner-only access (admins refused, even password-only and with credentials), input
// validation, password + current code before relaxing, the typed phrase for "indefinite", no
// silent extension (409), Owner/Admin independence, one atomic save for both roles, restoring
// (password-only sessions end at once, two-factor sessions stay), "nothing changed" when already
// enforced, end times from the database clock, automatic restoration (audited as SYSTEM), notices
// to the right recipients (owner; owner + ACTIVE admins), audit details, serialized concurrent
// changes, the CLI commands with their confirmations, and authenticator data left untouched.
// Runs on the isolated test database only; the harness blanks every external-service credential.
import { test, after } from "node:test";
import {
  Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, PW, trackCleanup, cleanup, sleep, totp, remember,
  EXTERNAL_SERVICE_KEYS,
} from "./harness.js";

const OWNER_KEY = "security.login_2fa.owner";
const ADMIN_KEY = "security.login_2fa.admin";
const PHRASE = "DISABLE SIGN-IN CODES UNTIL RESTORED";

const api = new Api();
after(() => cleanup(api));
trackCleanup(async () => {
  await prisma.platformSetting.deleteMany({ where: { key: { in: [OWNER_KEY, ADMIN_KEY] } } });
});

const policyRow = async (key) => (await prisma.platformSetting.findUnique({ where: { key } }))?.value ?? null;
const login = (user, password = PW) => api.call("POST", "/platform/auth/login", { body: { email: user.email, password } });
const me = (token) => api.call("GET", "/platform/auth/me", { token });
const status = (token) => api.call("GET", "/platform/security/login-2fa", { token });
const put = (token, body) => api.call("PUT", "/platform/security/login-2fa", { token, body });
const passwordOnly = (r) => r.status === 200 && typeof r.data?.token === "string" && r.data.passwordOnly === true;
const asksCode = (r) => r.status === 200 && r.data?.step === "verify" && !r.data.token;
const auditCount = (action, key) => prisma.auditLog.count({ where: { action, target_type: "PlatformSetting", target_id: key } });
const lastAudit = (action, key) => prisma.auditLog.findFirst({ where: { action, target_type: "PlatformSetting", target_id: key }, orderBy: { id: "desc" } });

async function factorSnapshot(ids) {
  const out = {};
  for (const id of ids) {
    const u = await prisma.user.findUnique({ where: { id }, select: { totp_secret_enc: true, totp_enabled_at: true } });
    const codes = await prisma.recoveryCode.findMany({ where: { user_id: id }, select: { code_hash: true, used_at: true }, orderBy: { code_hash: "asc" } });
    const keys = await prisma.webAuthnCredential.findMany({ where: { user_id: id }, select: { id: true, revoked_at: true }, orderBy: { id: "asc" } });
    out[id] = { u, codes, keys };
  }
  return JSON.stringify(out);
}

/** Every email the API printed (console transport: nothing is sent) since `mark`. */
let sharedOwnerKey = null;
const activeAdminIds = async () => (await prisma.user.findMany({ where: { role: "PLATFORM_ADMIN", platform_admin: { is: { status: "ACTIVE" } } }, select: { id: true } })).map((u) => u.id);

const mailsSince = (mark) => [...api.output.slice(mark).matchAll(/\[email: [^\]]+\] To: (\S+)\nSubject: ([^\n]+)/g)].map((m) => ({ to: m[1], subject: m[2] }));

test("changing the sign-in two-factor policies", async (t) => {
  await check(t, EXTERNAL_SERVICE_KEYS.every((k) => process.env[k] === ""), "test environment: every external-service credential is blank");
  await prepareDatabase();
  // Audit rows are append-only and other suites may have audited the same policy keys in this
  // database before: count only rows written during this run.
  const [{ id: auditStart }] = await prisma.$queryRaw`SELECT COALESCE(MAX(id), 0)::int AS id FROM "AuditLog"`;
  await prisma.platformSetting.deleteMany({ where: { key: { in: [OWNER_KEY, ADMIN_KEY] } } });
  await api.start();
  await check(t, api.output.includes("external services: none"), "test API started with no external service (ImageKit, Brevo, Google)");

  const owner = await makeUser("pa-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  await prisma.recoveryCode.createMany({ data: totp.newRecoveryCodes(3).map((c) => ({ user_id: owner.id, code_hash: totp.hashRecoveryCode(owner.id, c) })) });
  const adminA = await makeAdmin("pa-admin-a");
  const adminAKey = await enrolDirectly(adminA);
  const adminB = await makeAdmin("pa-admin-b");
  await enrolDirectly(adminB);
  const suspendedAdmin = await makeAdmin("pa-admin-susp", { status: "SUSPENDED" });
  await enrolDirectly(suspendedAdmin);
  const noAuthAdmin = await makeAdmin("pa-admin-noauth");
  remember(ownerKey, adminAKey);
  sharedOwnerKey = ownerKey;
  // The cloned database may hold administrators of its own: expectations count them too.
  const activeIds = await activeAdminIds();
  const noAuthCount = await prisma.user.count({ where: { id: { in: activeIds }, totp_enabled_at: null } });
  const everyone = [owner.id, adminA.id, adminB.id, suspendedAdmin.id];
  const factorsBefore = await factorSnapshot(everyone);

  const ownerFull = await signIn(api, owner, ownerKey);
  const adminFull = await signIn(api, adminA, adminAKey);

  // ── Status: owner only ──
  {
    const r = await status(ownerFull);
    const p = r.data?.policies;
    await check(t, r.status === 200 && p?.owner?.required === true && p?.admin?.required === true && p.owner.lastChange === null, "GET status: both required by default, no change recorded", r.data);
    await check(t, JSON.stringify(r.data?.options?.durationsMinutes) === "[15,30,60,240]" && r.data.options.confirmationPhrase === PHRASE, "GET status: durations 15/30/60/240 minutes and the confirmation phrase", r.data?.options);
    await check(t, r.data?.activeAdmins === activeIds.length && r.data.activeAdminsWithoutAuthenticator === noAuthCount && [adminA.id, adminB.id, noAuthAdmin.id].every((id) => activeIds.includes(id)) && !activeIds.includes(suspendedAdmin.id), "GET status: counts active administrators and those without an authenticator", r.data);
    const a = await status(adminFull);
    await check(t, a.status === 403 && a.data?.code === "PLATFORM_OWNER_ONLY", "GET status: an administrator is refused", a.data);
  }

  // ── Administrators can never change a policy ──
  {
    const r = await put(adminFull, { admin: { required: false, duration: 15 }, password: PW, code: await fresh(adminA.id, adminAKey), reason: "Admin trying to relax" });
    await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", "PUT: an administrator is refused, even with password and a valid code", r.data);
    const r2 = await put(adminFull, { admin: { required: true }, reason: "Admin trying to restore" });
    await check(t, r2.status === 403 && r2.data?.code === "PLATFORM_OWNER_ONLY", "PUT: an administrator can't restore either", r2.data);
    await check(t, (await policyRow(ADMIN_KEY)) === null && (await policyRow(OWNER_KEY)) === null, "nothing was written by the refused requests");
  }

  // ── Validation (nothing written, no code used) ──
  for (const [label, body, code] of [
    ["unknown field", { admin: { required: false, duration: 15 }, reason: "Valid reason", extra: 1 }, "VALIDATION"],
    ["no role given", { reason: "Valid reason" }, "VALIDATION"],
    ["required not a boolean", { admin: { required: "false", duration: 15 }, reason: "Valid reason" }, "VALIDATION"],
    ["a duration that isn't offered", { admin: { required: false, duration: 45 }, reason: "Valid reason" }, "VALIDATION"],
    ["a duration with required: true", { admin: { required: true, duration: 15 }, reason: "Valid reason" }, "VALIDATION"],
    ["no reason", { admin: { required: false, duration: 15 } }, "REASON_REQUIRED"],
    ["a too-short reason", { admin: { required: true }, reason: "ok" }, "REASON_REQUIRED"],
    ["indefinite without the phrase", { admin: { required: false, duration: "indefinite" }, reason: "Valid reason", password: PW }, "CONFIRMATION_REQUIRED"],
    ["indefinite with a wrong phrase", { admin: { required: false, duration: "indefinite" }, reason: "Valid reason", password: PW, confirmation: "disable sign-in codes" }, "CONFIRMATION_REQUIRED"],
    ["relaxing without the password", { admin: { required: false, duration: 15 }, reason: "Valid reason" }, "VALIDATION"],
  ]) {
    const r = await put(ownerFull, body);
    await check(t, r.status === 400 && r.data?.code === code, `PUT refused: ${label} → ${code}`, r.data);
  }
  {
    const r = await put(ownerFull, { admin: { required: false, duration: 15 }, reason: "Wrong password test", password: "Wrong-Password-9", code: "000000" });
    await check(t, r.status === 400 && r.data?.code === "PLATFORM_REAUTH_FAILED", "PUT refused: wrong password", r.data);
    const rec = await prisma.auditLog.findFirst({ where: { action: "platform.login_2fa_policy.reauth_failed", target_id: String(owner.id) }, orderBy: { id: "desc" } });
    await check(t, rec?.details?.step === "password" && !JSON.stringify(rec).includes("Wrong-Password-9"), "wrong password audited, the password itself never stored", rec?.details);
    const r2 = await put(ownerFull, { admin: { required: false, duration: 15 }, reason: "Wrong code test", password: PW, code: "000000" });
    await check(t, r2.status === 400 && r2.data?.code === "PLATFORM_CODE_INVALID", "PUT refused: right password, wrong authenticator code", r2.data);
    await check(t, (await policyRow(ADMIN_KEY)) === null, "nothing written after failed re-authentication");
    await check(t, asksCode(await login(adminA)), "admin sign-in still asks for the code");
  }

  // ── Relax the Admin policy for 15 minutes ──
  let mark = api.output.length;
  {
    const code = await fresh(owner.id, ownerKey);
    const r = await put(ownerFull, { admin: { required: false, duration: 15 }, reason: "Admin phones being replaced", password: PW, code });
    await check(t, r.status === 200 && r.data?.changed?.length === 1 && r.data.changed[0].policy === "admin" && r.data.changed[0].required === false, "PUT: Admin sign-in code turned off for 15 minutes", r.data);
    await check(t, r.data?.policies?.admin?.required === false && r.data.policies.owner.required === true, "the response carries the new status: Admin relaxed, Owner unchanged", r.data?.policies);
    const [{ minutes }] = await prisma.$queryRaw`SELECT EXTRACT(EPOCH FROM (("value"->>'until')::timestamptz - now())) / 60 AS minutes FROM "PlatformSetting" WHERE "key" = ${ADMIN_KEY}`;
    await check(t, Number(minutes) > 14.8 && Number(minutes) <= 15, "the end time is 15 minutes from now on the database clock", Number(minutes));
    await check(t, passwordOnly(await login(adminA)), "Admin signs in with the password alone");
    await check(t, asksCode(await login(owner)), "independence: Owner sign-in still asks for the code");
    const rec = await lastAudit("platform.login_2fa_policy.relaxed", ADMIN_KEY);
    await check(
      t,
      rec?.actor_id === owner.id && rec.reason === "Admin phones being replaced" && rec.details?.role === "PLATFORM_ADMIN" && rec.details.before?.required === true && rec.details.after?.required === false && rec.details.after.minutes === 15 && rec.details.credentials_preserved === true && rec.details.via === "portal",
      "audit: relaxed, by the owner, with reason, before/after, 15 minutes, credentials preserved",
      rec,
    );
    await check(t, !JSON.stringify(rec).includes(PW) && !JSON.stringify(rec).includes(code), "audit holds neither the password nor the code");
    // Notices: the owner and every ACTIVE administrator (not the suspended one).
    const v = await policyRow(ADMIN_KEY);
    const expected = [owner.id, ...activeIds].sort((a, b) => a - b);
    await check(t, JSON.stringify([...v.notice.recipients].sort((a, b) => a - b)) === JSON.stringify(expected), "notice recipients: the owner and every active administrator (the suspended one excluded)", v.notice);
    await check(t, v.notice.done === true && v.notice.sent_to.length === expected.length, "every notice delivered (console transport) and marked done", v.notice);
    const mails = mailsSince(mark).filter((m) => /Platform Admin sign-in code paused/.test(m.subject));
    const to = new Set(mails.map((m) => m.to));
    await check(t, [owner, adminA, adminB, noAuthAdmin].every((u) => to.has(u.email)) && !to.has(suspendedAdmin.email) && mails.length === expected.length, "one email each to the owner and active admins; none to the suspended admin", mails);
  }

  // ── No silent extension ──
  {
    const before = await prisma.platformAuthState.findUnique({ where: { user_id: owner.id }, select: { last_totp_step: true } });
    const r = await put(ownerFull, { admin: { required: false, duration: 240 }, reason: "Try to extend", password: PW, code: "123456" });
    const after = await prisma.platformAuthState.findUnique({ where: { user_id: owner.id }, select: { last_totp_step: true } });
    await check(t, r.status === 409 && r.data?.code === "STATE_CONFLICT", "relaxing an already relaxed policy → 409 (never extended)", r.data);
    await check(t, before?.last_totp_step === after?.last_totp_step, "the 409 comes before any code is checked or used up");
  }

  // ── Owner indefinitely (typed phrase) ──
  mark = api.output.length;
  {
    const r = await put(ownerFull, { owner: { required: false, duration: "indefinite" }, reason: "Owner travelling without phone", password: PW, code: await fresh(owner.id, ownerKey), confirmation: PHRASE });
    await check(t, r.status === 200 && r.data?.policies?.owner?.required === false && r.data.policies.owner.indefinite === true && r.data.policies.owner.relaxedUntil === null, "Owner sign-in code turned off until restored (phrase typed)", r.data);
    const rec = await lastAudit("platform.login_2fa_policy.relaxed", OWNER_KEY);
    await check(t, rec?.details?.after?.mode === "indefinite" && rec.details.after.until === null, "audit: indefinite relaxation recorded", rec?.details);
    const v = await policyRow(OWNER_KEY);
    await check(t, JSON.stringify(v.notice.recipients) === JSON.stringify([owner.id]), "Owner-policy notice goes to the owner only", v.notice);
    const mails = mailsSince(mark).filter((m) => /Platform Owner sign-in code paused/.test(m.subject));
    await check(t, mails.length === 1 && mails[0].to === owner.email, "one email, to the owner", mails);
  }
  const ownerPw = (await login(owner)).data?.token;
  await check(t, (await me(ownerPw)).data?.sessionAssurance === "password", "Owner now signs in with the password alone");
  const adminPw = (await login(adminA)).data?.token;

  // ── A password-only admin session is still an admin: refused ──
  {
    const r = await put(adminPw, { admin: { required: true }, reason: "Admin password-only session" });
    await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", "a password-only admin session can't change a policy", r.data);
  }

  // ── Restoring: password-only sessions end, two-factor sessions stay ──
  mark = api.output.length;
  {
    const r = await put(ownerFull, { admin: { required: true }, reason: "Phones replaced, codes back on" });
    await check(t, r.status === 200 && r.data?.changed?.[0]?.policy === "admin" && r.data.changed[0].required === true && !r.data.yourSessionEnds, "restore Admin: only a reason needed", r.data);
    const ended = await me(adminPw);
    await check(t, ended.status === 401 && ended.data?.code === "PLATFORM_SESSION_INVALID", "the admin's password-only session ends on its next request", ended.data);
    await check(t, (await me(adminFull)).status === 200, "the admin's two-factor session keeps working");
    await check(t, asksCode(await login(adminA)), "Admin sign-in asks for the code again");
    await check(t, (await me(ownerPw)).status === 200, "independence: the Owner's password-only session is unaffected");
    const rec = await lastAudit("platform.login_2fa_policy.restored", ADMIN_KEY);
    await check(t, rec?.reason === "Phones replaced, codes back on" && rec.details?.password_only_sessions_end === true && rec.details.before?.required === false, "audit: restored with reason and before state", rec?.details);
    const v = await policyRow(ADMIN_KEY);
    await check(t, v.required === true && v.cause === "restored" && v.previous?.required === false && v.previous?.mode === "timed", "the stored value keeps the previous state for the record", v);
    const mails = mailsSince(mark).filter((m) => /Platform Admin sign-in code required again/.test(m.subject));
    await check(t, mails.length === 1 + activeIds.length && !mails.some((m) => m.to === suspendedAdmin.email), "restoration notice to the owner and every active admin", mails);
  }
  {
    const before = await auditCount("platform.login_2fa_policy.restored", ADMIN_KEY);
    const r = await put(ownerFull, { admin: { required: true }, reason: "Restore again" });
    await check(t, r.status === 200 && r.data?.changed?.length === 0 && /Nothing changed/.test(r.data.message), "restoring an enforced policy: nothing changed", r.data);
    await check(t, (await auditCount("platform.login_2fa_policy.restored", ADMIN_KEY)) === before, "…and nothing audited for it");
  }
  {
    // The owner restores their own policy from a password-only session: told it ends, and it does.
    const r = await put(ownerPw, { owner: { required: true }, reason: "Back with my phone" });
    await check(t, r.status === 200 && r.data?.yourSessionEnds === true, "owner restores from a password-only session: told the session ends", r.data);
    const ended = await me(ownerPw);
    await check(t, ended.status === 401, "that password-only session has ended", ended.data);
    await check(t, (await me(ownerFull)).status === 200, "the owner's two-factor session keeps working");
  }

  // ── Both roles in one save (one code) ──
  {
    const r = await put(ownerFull, { owner: { required: false, duration: 30 }, admin: { required: false, duration: 30 }, reason: "Both for maintenance", password: PW, code: await fresh(owner.id, ownerKey) });
    await check(t, r.status === 200 && r.data?.changed?.length === 2 && r.data.policies.owner.required === false && r.data.policies.admin.required === false, "one save relaxes both, with one code", r.data);
    await check(t, passwordOnly(await login(owner)) && passwordOnly(await login(adminA)), "both sign in with the password alone");
    const r2 = await put(ownerFull, { owner: { required: true }, admin: { required: true }, reason: "Maintenance over" });
    await check(t, r2.status === 200 && r2.data?.changed?.length === 2 && r2.data.policies.owner.required && r2.data.policies.admin.required, "one save restores both", r2.data);
  }
  {
    // One of the two can't change → the whole save is refused, nothing written.
    await put(ownerFull, { admin: { required: false, duration: 15 }, reason: "Admin again", password: PW, code: await fresh(owner.id, ownerKey) });
    const before = await policyRow(OWNER_KEY);
    const r = await put(ownerFull, { owner: { required: false, duration: 15 }, admin: { required: false, duration: 15 }, reason: "Both again", password: PW, code: "123456" });
    await check(t, r.status === 409 && JSON.stringify(await policyRow(OWNER_KEY)) === JSON.stringify(before), "a save where one role conflicts changes nothing (atomic)", r.data);
  }

  // ── Automatic restoration (database clock) ──
  {
    // Bring the Admin relaxation's end forward to 2 seconds from now (database clock).
    await prisma.$executeRaw`
      UPDATE "PlatformSetting"
      SET "value" = jsonb_set("value", '{until}', to_jsonb(to_char((now() + INTERVAL '2 seconds') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
      WHERE "key" = ${ADMIN_KEY}`;
    const pw = (await login(adminA)).data?.token;
    await check(t, typeof pw === "string", "password-only admin session before the end time");
    await sleep(3000);
    await check(t, asksCode(await login(adminA)), "after the end time sign-in asks for the code at once (no worker needed)");
    await check(t, (await me(pw)).status === 401, "after the end time the password-only session has ended");
    {
      // Status before the restoration is recorded: required, flagged as ended-but-unrecorded, with
      // the end time (the API's 30-second worker may already have recorded it: then "expired").
      const p = (await status(ownerFull)).data?.policies?.admin;
      const unrecorded = p?.endedUnrecorded === true && typeof p.lastChange?.until === "string" && p.lastChange.cause === "relaxed";
      await check(t, p?.required === true && p.relaxedUntil === null && (unrecorded || p.lastChange?.cause === "expired"), "status after the end: required, never shown as still relaxed (ended-unrecorded or expired)", p);
    }
    const { processExpired } = await import("../../src/platform/auth/loginPolicyService.js");
    await processExpired(); // the API's own worker may get there first; either way the result must be the same
    {
      const p = (await status(ownerFull)).data?.policies?.admin;
      await check(t, p?.required === true && p.endedUnrecorded === false && p.lastChange?.cause === "expired" && p.lastChange.by === "system: automatic restoration", "status once recorded: restored automatically, no longer ended-unrecorded", p);
    }
    const v = await policyRow(ADMIN_KEY);
    await check(t, v.required === true && v.cause === "expired" && v.via === "system" && v.previous?.required === false, "the worker records the automatic restoration", v);
    const recs = await prisma.auditLog.findMany({ where: { action: "platform.login_2fa_policy.expired", target_id: ADMIN_KEY, id: { gt: auditStart } } });
    await check(t, recs.length === 1 && recs[0].actor_role === "SYSTEM" && recs[0].details?.password_only_sessions_end === true, "exactly one SYSTEM audit record for the expiry", recs);
    await check(t, v.notice.recipients.length === 1 + activeIds.length, "the expiry notice goes to the owner and active admins", v.notice);
    for (let i = 0; i < 20 && !(await policyRow(ADMIN_KEY)).notice.done; i++) await sleep(500);
    await check(t, (await policyRow(ADMIN_KEY)).notice.done === true, "expiry notices delivered");
    await processExpired();
    await check(t, (await prisma.auditLog.count({ where: { action: "platform.login_2fa_policy.expired", target_id: ADMIN_KEY, id: { gt: auditStart } } })) === 1, "running the worker again records nothing more");
  }

  // ── Concurrent changes are serialized (terminal actor with the owner's authority) ──
  {
    const { change } = await import("../../src/platform/auth/loginPolicyService.js");
    const { terminalActor } = await import("../../src/platform/actors.js");
    const ownerRow = await prisma.user.findUnique({ where: { id: owner.id } });
    const actor = terminalActor("Race Test", { owner: ownerRow });
    const results = await Promise.allSettled([1, 2].map(() => change(actor, { admin: { required: false, duration: 15 }, password: PW, reason: "Race test relax" })));
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const conflicts = results.filter((r) => r.status === "rejected" && r.reason?.code === "STATE_CONFLICT").length;
    await check(t, ok === 1 && conflicts === 1, "two simultaneous relaxations: exactly one succeeds, the other gets 409", results.map((r) => r.status === "fulfilled" ? "ok" : r.reason?.code));
    await check(t, (await auditCount("platform.login_2fa_policy.relaxed", ADMIN_KEY)) >= 1, "the winner is audited");
    const { change: c2 } = await import("../../src/platform/auth/loginPolicyService.js");
    await c2(terminalActor("Race Test"), { admin: { required: true }, reason: "Race test restore" });
  }

  // ── Nothing about anyone's second factor changed ──
  await check(t, (await factorSnapshot(everyone)) === factorsBefore, "authenticators, recovery codes and security keys of everyone unchanged after every change");
  await check(t, (await me(ownerFull)).status === 200 && (await me(adminFull)).status === 200, "two-factor sessions from the start are still valid");
});

test("terminal commands for the sign-in policies", async (t) => {
  const { run } = await import("../../scripts/ops/cli.js");
  const provisioning = await import("../../src/platform/admins/provisioning.js");
  const svc = { loginPolicy: await import("../../src/platform/auth/loginPolicyService.js") };
  const deps = {
    svc,
    hostLabel: () => "local test database",
    // The real preflight compares every migration file with the database; it is covered by
    // cli.test.js. Here only the policy commands are under test.
    preflight: async () => {},
    assertOwnerReady: () => provisioning.assertOwnerReady(),
    ownerTerminalActor: (o) => provisioning.ownerTerminalActor(o),
    verifyReadOnly: async () => true,
    runExternal: () => 0,
  };
  const term = ({ answers = [], hidden = [], isTTY = true } = {}) => {
    const io = { out: "", err: "", isTTY };
    io.print = (s) => (io.out += `${s}\n`);
    io.error = (s) => (io.err += `${s}\n`);
    io.ask = async () => answers.shift() ?? "";
    io.askHidden = async () => hidden.shift() ?? "";
    return io;
  };
  const ops = (argv, io) => run(argv, io, deps);
  const owner = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" } });
  const ownerKey = sharedOwnerKey;
  if (!ownerKey) throw new Error("The first test didn't set up the owner.");
  const adminRelaxed = async () => (await svc.loginPolicy.status({ kind: "terminal", isOwner: false, permissions: [] })).policies.admin.required === false;

  let io = term();
  await check(t, (await ops(["security:login-2fa:status"], io)) === 0 && /SIGN-IN TWO-FACTOR POLICIES/.test(io.out) && /Platform Owner/.test(io.out) && /Platform Admin/.test(io.out) && /Required/.test(io.out) && !/^\s*[{[]/m.test(io.out), "status: both policies as a table (not JSON)", io.out);

  io = term({ isTTY: false });
  await check(t, (await ops(["security:login-2fa:relax", "--role", "admin", "--duration", "1h", "--reason", "Scripted attempt"], io)) === 1 && /interactive terminal/.test(io.err) && !(await adminRelaxed()), "relax: refused without an interactive terminal, nothing changed", io.err);

  io = term({ answers: ["LOGIN-2FA RELAX", "Test Operator"] });
  await check(t, (await ops(["security:login-2fa:relax", "--role", "both", "--duration", "1h", "--reason", "Both at once"], io)) === 1 && /--role owner \| admin/.test(io.err), "relax: --role both is refused (one role per relaxation)", io.err);

  io = term({ answers: ["LOGIN-2FA RELAX", "Test Operator", "not the phrase"], hidden: [await fresh(owner.id, ownerKey)] });
  await check(t, (await ops(["security:login-2fa:relax", "--role", "admin", "--duration", "indefinite", "--reason", "Indefinite without phrase"], io)) === 1 && /phrase didn't match/.test(io.err) && !(await adminRelaxed()), "relax indefinite: a wrong phrase changes nothing", io.err);

  io = term({ answers: ["LOGIN-2FA RELAX", "Test Operator"], hidden: [await fresh(owner.id, ownerKey), "Wrong-Password-9"] });
  await check(t, (await ops(["security:login-2fa:relax", "--role", "admin", "--duration", "1h", "--reason", "Wrong password at terminal"], io)) === 1 && /password is incorrect/i.test(io.err) && !(await adminRelaxed()), "relax: a wrong owner password changes nothing", io.err);

  io = term({ answers: ["LOGIN-2FA RELAX", "Test Operator"], hidden: ["000000", PW] });
  await check(t, (await ops(["security:login-2fa:relax", "--role", "admin", "--duration", "1h", "--reason", "Wrong owner code"], io)) === 1 && !(await adminRelaxed()), "relax: a wrong owner code changes nothing", io.err);

  io = term({ answers: ["LOGIN-2FA RELAX", "Test Operator"], hidden: [await fresh(owner.id, ownerKey), PW] });
  const code = await ops(["security:login-2fa:relax", "--role", "admin", "--duration", "1h", "--reason", "Terminal relax for maintenance"], io);
  await check(t, code === 0 && (await adminRelaxed()) && /until/.test(io.out) && !io.out.includes(PW), "relax: owner code + password + confirmation → Admin relaxed for 1 hour", io.out + io.err);
  const rec = await prisma.auditLog.findFirst({ where: { action: "platform.login_2fa_policy.relaxed", target_id: ADMIN_KEY }, orderBy: { id: "desc" } });
  await check(t, rec?.actor_label === "terminal: Test Operator" && rec.actor_id === owner.id && rec.details?.via === "terminal" && rec.details.owner_code_verified === true && rec.details.after?.minutes === 60, "audit: terminal relax recorded with the operator and the owner's authority", rec);

  io = term({ answers: ["LOGIN-2FA ENFORCE", "Test Operator"] });
  await check(t, (await ops(["security:login-2fa:enforce", "--role", "admin", "--reason", "Emergency restore at terminal"], io)) === 0 && !(await adminRelaxed()), "enforce: restored without the owner's code (emergency), with confirmation, name and reason", io.out + io.err);
  const rec2 = await prisma.auditLog.findFirst({ where: { action: "platform.login_2fa_policy.restored", target_id: ADMIN_KEY }, orderBy: { id: "desc" } });
  await check(t, rec2?.actor_role === "SYSTEM_TERMINAL" && rec2.actor_label === "terminal: Test Operator" && rec2.reason === "Emergency restore at terminal", "audit: terminal restore recorded", rec2);

  io = term({ answers: ["WRONG WORD", "Test Operator"] });
  await check(t, (await ops(["security:login-2fa:enforce", "--role", "both", "--reason", "Cancelled restore"], io)) === 1 && /Cancelled/.test(io.err), "enforce: a wrong confirmation word cancels", io.err);
});
