// Stage 4: end-to-end verification of the Owner/Admin sign-in two-factor policies (Stages 1–3).
// Verification only: nothing here changes behaviour. Every scenario runs for BOTH roles
// (PLATFORM_OWNER and PLATFORM_ADMIN) through the real API process:
//   enforced sign-in (right/wrong password, right/wrong code) · every duration (15/30/60/240) ·
//   password-only sign-in and its limits (step-up, no extension, independence) · manual restore ·
//   automatic restoration by the database clock · restoration across API restarts · indefinite
//   exemptions · session re-evaluation · owner-only authorization (direct API attempts, tokens) ·
//   audit history (counts, details, no secrets) · notices (recipients, delivery, console only) ·
//   authenticators, recovery codes and security keys unchanged.
// Isolation: the harness refuses anything but a loopback/test `platform_test_*` database with no
// pre-existing Owner; this suite also refuses to start if policy rows already exist, so its cleanup
// (run-scoped users + the two policy keys) can only remove what this run created.
import { test, after } from "node:test";
import crypto from "node:crypto";
import {
  Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, PW, trackCleanup, cleanup, sleep, totp, remember,
  ordinaryToken, platformToken, EXTERNAL_SERVICE_KEYS,
} from "./harness.js";

const KEYS = { owner: "security.login_2fa.owner", admin: "security.login_2fa.admin" };
const PHRASE = "DISABLE SIGN-IN CODES UNTIL RESTORED";
const LABEL = { owner: "Owner", admin: "Admin" };

const api = new Api();
after(() => cleanup(api));
let ownsPolicyRows = false;
trackCleanup(async () => {
  if (ownsPolicyRows) await prisma.platformSetting.deleteMany({ where: { key: { in: Object.values(KEYS) } } });
});

const login = (user, password = PW) => api.call("POST", "/platform/auth/login", { body: { email: user.email, password } });
const me = (token) => api.call("GET", "/platform/auth/me", { token });
const put = (token, body) => api.call("PUT", "/platform/security/login-2fa", { token, body });
const get = (token) => api.call("GET", "/platform/security/login-2fa", { token });
// A sensitive action behind the per-action unlock system (kind "website.content"; admins need website.manage).
const stepUpProbe = (token) => api.call("POST", "/platform/website/check", { token });
const stepUp = (token, code, kind) => api.call("POST", "/platform/auth/step-up", { token, body: { code, kind } });
const asksCode = (r) => r.status === 200 && r.data?.step === "verify" && !r.data.token;
const pwOnly = (r) => r.status === 200 && typeof r.data?.token === "string" && r.data.passwordOnly === true;
const row = async (k) => (await prisma.platformSetting.findUnique({ where: { key: KEYS[k] } }))?.value ?? null;
const dbMinutesLeft = async (k) => Number((await prisma.$queryRaw`SELECT EXTRACT(EPOCH FROM (("value"->>'until')::timestamptz - now())) / 60 AS m FROM "PlatformSetting" WHERE "key" = ${KEYS[k]}`)[0]?.m);
const setUntilInSeconds = (k, s) => prisma.$executeRaw`
  UPDATE "PlatformSetting" SET "value" = jsonb_set("value", '{until}', to_jsonb(to_char((now() + make_interval(secs => ${s})) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
  WHERE "key" = ${KEYS[k]}`;
const auditOf = (action, k, sinceId) => prisma.auditLog.findMany({ where: { action, target_type: "PlatformSetting", target_id: KEYS[k], id: { gt: sinceId } }, orderBy: { id: "asc" } });
const mails = (from = 0) => [...api.output.slice(from).matchAll(/\[email: ([^\]]+)\] To: (\S+)\nSubject: ([^\n]+)/g)].map((m) => ({ via: m[1], to: m[2], subject: m[3] }));
async function waitFor(fn, ms = 45_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(500);
  }
}

test("Stage 4: Owner/Admin sign-in two-factor policy, end to end", async (t) => {
  // ── Safety before anything is written ──
  await check(t, EXTERNAL_SERVICE_KEYS.every((k) => process.env[k] === ""), "safety: every external-service credential is blank in the test environment");
  const { db } = await prepareDatabase();
  await check(t, /^platform_test_/.test(db), `safety: running on the throwaway database (${db})`);
  if (await prisma.platformSetting.count({ where: { key: { in: Object.values(KEYS) } } })) throw new Error("Policy rows already exist in this database: refusing (cleanup could remove records this run did not create).");
  ownsPolicyRows = true;
  const [{ id: auditStart }] = await prisma.$queryRaw`SELECT COALESCE(MAX(id), 0)::int AS id FROM "AuditLog"`;
  await api.start();
  await check(t, api.output.includes("external services: none"), "safety: the API process reports no external services (ImageKit, Brevo, Google)");

  // ── Accounts: run-scoped throwaway users only ──
  const owner = await makeUser("e2e-owner", { role: "PLATFORM_OWNER" });
  const admin = await makeAdmin("e2e-admin", { permissions: ["customers.view", "orders.view", "website.manage"] });
  const adminB = await makeAdmin("e2e-admin-b");
  const suspended = await makeAdmin("e2e-admin-susp", { status: "SUSPENDED" });
  const noAuth = await makeAdmin("e2e-admin-noauth");
  const keys = { owner: await enrolDirectly(owner), admin: await enrolDirectly(admin) };
  const adminBKey = await enrolDirectly(adminB);
  await enrolDirectly(suspended);
  remember(keys.owner, keys.admin, adminBKey);
  for (const u of [owner, admin]) {
    await prisma.recoveryCode.createMany({ data: totp.newRecoveryCodes(5).map((c) => ({ user_id: u.id, code_hash: totp.hashRecoveryCode(u.id, c) })) });
    // A registered security key (stored credential row) whose preservation is checked at the end.
    await prisma.webAuthnCredential.create({ data: { user_id: u.id, credential_id: `e2e-${crypto.randomBytes(12).toString("hex")}`, public_key: crypto.randomBytes(77), counter: 7, transports: ["usb"], name: "E2E key" } });
  }
  const users = { owner, admin };
  const everyone = [owner, admin, adminB, suspended, noAuth];
  const snapshot = async () => JSON.stringify(await Promise.all(everyone.map(async (u) => ({
    id: u.id,
    user: await prisma.user.findUnique({ where: { id: u.id }, select: { totp_secret_enc: true, totp_enabled_at: true } }),
    codes: await prisma.recoveryCode.findMany({ where: { user_id: u.id }, select: { code_hash: true, used_at: true }, orderBy: { code_hash: "asc" } }),
    keys: (await prisma.webAuthnCredential.findMany({ where: { user_id: u.id }, select: { credential_id: true, public_key: true, counter: true, revoked_at: true }, orderBy: { id: "asc" } })).map((k) => ({ ...k, public_key: Buffer.from(k.public_key).toString("hex"), counter: String(k.counter) })),
  }))));
  const factorsBefore = await snapshot();
  const activeAdminIds = (await prisma.user.findMany({ where: { role: "PLATFORM_ADMIN", platform_admin: { is: { status: "ACTIVE" } } }, select: { id: true } })).map((u) => u.id);
  const recipients = { owner: [owner.id], admin: [owner.id, ...activeAdminIds].sort((a, b) => a - b) };
  const usedCodes = new Set();
  const code = async (u, k) => { const c = await fresh(u.id, k); usedCodes.add(c); return c; };

  let ownerFull = await signIn(api, owner, keys.owner);
  const counts = { relaxed: { owner: 0, admin: 0 }, restored: { owner: 0, admin: 0 }, expired: { owner: 0, admin: 0 } };
  async function relax(k, duration, extra = {}) {
    const r = await put(ownerFull, { [k]: { required: false, duration }, reason: `E2E relax ${k} ${duration}`, password: PW, code: await code(owner, keys.owner), ...extra });
    if (r.status === 200) counts.relaxed[k]++;
    return r;
  }
  async function restore(...ks) {
    const r = await put(ownerFull, { ...Object.fromEntries(ks.map((k) => [k, { required: true }])), reason: `E2E restore ${ks.join("+")}` });
    if (r.status === 200) for (const c of r.data.changed) counts.restored[c.policy]++;
    return r;
  }
  const other = { owner: "admin", admin: "owner" };

  for (const k of ["owner", "admin"]) {
    const u = users[k];
    const L = LABEL[k];
    const otherUser = users[other[k]];

    // ── 1. Enforced (default): password + authenticator ──
    await check(t, asksCode(await login(u)), `${L} enforced: correct password → authenticator step, no session yet`);
    {
      const r = await login(u, "Wrong-Password-77");
      await check(t, r.status === 401 && r.data?.code === "PLATFORM_LOGIN_FAILED" && !r.data.token, `${L} enforced: wrong password → 401, no session`, r.data);
      const t1 = (await login(u)).data.ticket;
      const v = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: t1, code: "000000" } });
      await check(t, v.status === 400 && v.data?.code === "PLATFORM_CODE_INVALID" && !v.data.token, `${L} enforced: right password + wrong code → refused, no session`, v.data);
      const full = await signIn(api, u, keys[k]);
      const m = await me(full);
      await check(t, m.status === 200 && m.data.sessionAssurance === "two_factor" && m.data.loginTwoFactor?.required === true, `${L} enforced: password + correct code → two-factor session`, m.data);
      const before = await stepUpProbe(full);
      await check(t, before.status === 403 && before.data?.code === "STEP_UP_REQUIRED", `${L} enforced: a sensitive action asks for an action code (per-action unlock)`, before.data);
      const su = await stepUp(full, await code(u, keys[k]), "website.content");
      await check(t, su.status === 200 && typeof su.data?.token === "string" && (await stepUpProbe(su.data.token)).status === 200, `${L} enforced: after the action code the sensitive action is allowed`, su.data);
    }

    // ── 2. Every duration: password-only sign-in, its limits, manual restore ──
    for (const d of [15, 30, 60, 240]) {
      const full = k === "owner" ? ownerFull : await signIn(api, u, keys[k]);
      const r = await relax(k, d);
      await check(t, r.status === 200 && r.data.policies[k].required === false && r.data.policies[other[k]].required === true, `${L} ${d} min: relaxed by the Owner; the other role is untouched`, r.data);
      const left = await dbMinutesLeft(k);
      await check(t, left > d - 0.25 && left <= d, `${L} ${d} min: end time is ${d} minutes from now on the database clock`, left);
      const p = await login(u);
      await check(t, pwOnly(p), `${L} ${d} min: correct password alone → session`, p.data);
      await check(t, (await login(u, "Wrong-Password-77")).status === 401, `${L} ${d} min: wrong password still refused`);
      await check(t, asksCode(await login(otherUser)), `${L} ${d} min: independence — ${LABEL[other[k]]} sign-in still asks for the code`);
      const m = await me(p.data.token);
      await check(t, m.status === 200 && m.data.sessionAssurance === "password" && m.data.verifiedAt === null && m.data.loginTwoFactor?.required === false, `${L} ${d} min: /auth/me reports a password-only session`, m.data);
      const s = await stepUpProbe(p.data.token);
      await check(t, s.status === 403 && s.data?.code === "STEP_UP_REQUIRED", `${L} ${d} min: sensitive action from the password-only session still needs a code`, s.data);
      if (d === 15) {
        const bad = await stepUp(p.data.token, "000000", "website.content");
        await check(t, bad.status === 400 && bad.data?.code === "PLATFORM_CODE_INVALID" && !bad.data.token, `${L}: password-only session — a wrong action code unlocks nothing`, bad.data);
        const up = await stepUp(p.data.token, await code(u, keys[k]), "website.content");
        await check(t, up.status === 200 && (await stepUpProbe(up.data.token)).status === 200, `${L}: password-only session — only a correct code unlocks the sensitive action`, up.data);
        const x = await put(ownerFull, { [k]: { required: false, duration: 240 }, reason: "E2E extend", password: PW, code: "123456" });
        await check(t, x.status === 409 && x.data?.code === "STATE_CONFLICT", `${L}: an active relaxation can't be extended (409)`, x.data);
      }
      const rs = await restore(k);
      await check(t, rs.status === 200 && rs.data.policies[k].required === true, `${L} ${d} min: restored manually`, rs.data);
      const gone = await me(p.data.token);
      await check(t, gone.status === 401 && gone.data?.code === "PLATFORM_SESSION_INVALID", `${L} ${d} min: password-only session ends at once on restore`, gone.data);
      await check(t, (await me(full)).status === 200, `${L} ${d} min: two-factor session survives the restore`);
      await check(t, asksCode(await login(u)), `${L} ${d} min: sign-in asks for the code again`);
    }

    // ── 3. Automatic restoration by the database clock (the API's own worker) ──
    {
      const since = (await prisma.$queryRaw`SELECT COALESCE(MAX(id), 0)::int AS id FROM "AuditLog"`)[0].id;
      const mark = api.output.length;
      await relax(k, 15);
      await setUntilInSeconds(k, 3);
      const p = await login(u);
      await check(t, pwOnly(p), `${L} auto-restore: password-only sign-in before the end time`);
      await sleep(4000);
      await check(t, asksCode(await login(u)), `${L} auto-restore: after the end time (database clock) sign-in asks for the code, before any worker run`);
      await check(t, (await me(p.data.token)).status === 401, `${L} auto-restore: the password-only session has ended`);
      const st = (await get(ownerFull)).data.policies[k];
      await check(t, st.required === true && st.relaxedUntil === null, `${L} auto-restore: status never shows the ended exception as still relaxed`, st);
      const recorded = await waitFor(async () => (await row(k))?.cause === "expired");
      await check(t, !!recorded, `${L} auto-restore: the API's worker recorded the restoration (cause expired) within 45 s`);
      counts.expired[k]++;
      const recs = await auditOf("platform.login_2fa_policy.expired", k, since);
      await check(t, recs.length === 1 && recs[0].actor_role === "SYSTEM" && recs[0].actor_id === null && recs[0].details?.password_only_sessions_end === true, `${L} auto-restore: exactly one SYSTEM audit record`, recs);
      await waitFor(async () => (await row(k))?.notice?.done === true, 20_000);
      const v = await row(k);
      await check(t, v.notice.done === true && JSON.stringify([...v.notice.recipients].sort((a, b) => a - b)) === JSON.stringify(recipients[k]), `${L} auto-restore: notices delivered to the right recipients`, v.notice);
      const sent = mails(mark).filter((m) => /required again/.test(m.subject) && m.subject.includes(L === "Owner" ? "Platform Owner" : "Platform Admin"));
      await check(t, sent.length === recipients[k].length && sent.every((m) => /NOT sent/.test(m.via)), `${L} auto-restore: one restoration email per recipient, console only (not sent)`, sent);
    }

    // ── 4. Restart behaviour ──
    {
      // (a) An active relaxation survives a restart.
      await relax(k, 30);
      const p = await login(u);
      await api.start(); // restart: same database, new process (sessions are signed tokens: the Owner's stays valid)
      await check(t, (await me(p.data.token)).status === 200, `${L} restart: an active relaxation survives (password-only session still valid)`);
      await check(t, pwOnly(await login(u)), `${L} restart: password-only sign-in still allowed after the restart`);
      // (b) The end passes while the API is down.
      const since = (await prisma.$queryRaw`SELECT COALESCE(MAX(id), 0)::int AS id FROM "AuditLog"`)[0].id;
      await setUntilInSeconds(k, 4);
      await api.stop();
      await sleep(6000);
      await api.start();
      await check(t, asksCode(await login(u)), `${L} restart: end passed while the API was down → code required at once after start`);
      await check(t, (await me(p.data.token)).status === 401, `${L} restart: the old password-only session is refused`);
      const recorded = await waitFor(async () => (await row(k))?.cause === "expired");
      await check(t, !!recorded, `${L} restart: the restarted worker records the restoration`);
      counts.expired[k]++;
      const recs = await auditOf("platform.login_2fa_policy.expired", k, since);
      await check(t, recs.length === 1, `${L} restart: exactly one expiry audit record (no duplicates)`, recs.length);
    }

    // ── 5. Indefinite exemption and manual restoration ──
    {
      const no = await put(ownerFull, { [k]: { required: false, duration: "indefinite" }, reason: "E2E indefinite", password: PW, code: "123456" });
      await check(t, no.status === 400 && no.data?.code === "CONFIRMATION_REQUIRED", `${L} indefinite: refused without the typed phrase`, no.data);
      const wrong = await put(ownerFull, { [k]: { required: false, duration: "indefinite" }, reason: "E2E indefinite", password: PW, code: "123456", confirmation: PHRASE.toLowerCase() });
      await check(t, wrong.status === 400 && wrong.data?.code === "CONFIRMATION_REQUIRED", `${L} indefinite: refused with a wrong phrase`, wrong.data);
      const r = await relax(k, "indefinite", { confirmation: PHRASE });
      await check(t, r.status === 200 && r.data.policies[k].indefinite === true && r.data.policies[k].relaxedUntil === null, `${L} indefinite: relaxed with the phrase, no end time`, r.data);
      const p = await login(u);
      await check(t, pwOnly(p), `${L} indefinite: password-only sign-in`);
      const { processExpired } = await import("../../src/platform/auth/loginPolicyService.js");
      await processExpired();
      await check(t, (await row(k)).required === false, `${L} indefinite: the expiry worker never restores it`);
      await api.start();
      await check(t, (await me(p.data.token)).status === 200 && pwOnly(await login(u)), `${L} indefinite: survives an API restart`);
      const rs = await restore(k);
      await check(t, rs.status === 200, `${L} indefinite: restored by hand`, rs.data);
      await check(t, (await me(p.data.token)).status === 401 && asksCode(await login(u)), `${L} indefinite: restoring ends password-only sessions and requires the code`);
    }
  }

  // ── 6. Session re-evaluation across roles and account changes ──
  {
    await relax("owner", 15);
    await relax("admin", 15);
    const op = (await login(owner)).data.token;
    const ap = (await login(admin)).data.token;
    const bp = (await login(adminB)).data.token;
    await restore("admin");
    await check(t, (await me(ap)).status === 401 && (await me(bp)).status === 401, "re-evaluation: restoring Admin ends every admin password-only session");
    await check(t, (await me(op)).status === 200, "re-evaluation: restoring Admin leaves the Owner's password-only session alone");
    await restore("admin"); // already required: nothing changes
    await relax("admin", 15);
    const bp2 = (await login(adminB)).data.token;
    await prisma.platformAdmin.update({ where: { user_id: adminB.id }, data: { status: "SUSPENDED" } });
    const sus = await me(bp2);
    await check(t, sus.status === 401 || sus.status === 403, "re-evaluation: suspending an admin ends their password-only session", sus.data);
    await check(t, (await login(adminB)).status === 403 || !(await login(adminB)).data?.token, "re-evaluation: a suspended admin can't sign in password-only");
    await prisma.platformAdmin.update({ where: { user_id: adminB.id }, data: { status: "ACTIVE" } });
    await restore("owner", "admin");
    await check(t, (await me(op)).status === 401, "re-evaluation: restoring Owner ends the Owner's password-only session");
  }

  // ── 7. Code lockout while a role is relaxed: the lock still applies (Stage A correction) ──
  {
    const tk = (await login(adminB)).data.ticket;
    for (let i = 0; i < 5; i++) await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: tk, code: "000000" } });
    const locked = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: (await login(adminB)).data.ticket, code: await fresh(adminB.id, adminBKey) } });
    await check(t, locked.status !== 200 || !locked.data?.token, "lockout: after 5 wrong codes even a correct code is refused while enforced", locked.data);
    await relax("admin", 15);
    const r = await login(adminB);
    await check(t, r.status === 429 && r.data?.code === "PLATFORM_CODE_LOCKED" && !r.data.token, "lockout: a code-locked admin can't sign in password-only while the Admin policy is relaxed", r.data);
    await restore("admin");
    await prisma.platformAuthState.updateMany({ where: { user_id: adminB.id }, data: { failed_count: 0, failed_window_started_at: null, locked_until: null } });
  }

  // ── 8. Authorization: owner only, every way in ──
  {
    const adminFull = await signIn(api, admin, keys.admin);
    for (const [name, token] of [["two-factor admin session", adminFull]]) {
      const g = await get(token);
      const pu = await put(token, { admin: { required: false, duration: 15 }, reason: "E2E admin attempt", password: PW, code: await code(admin, keys.admin) });
      const pr = await put(token, { admin: { required: true }, reason: "E2E admin restore attempt" });
      await check(t, g.status === 403 && g.data?.code === "PLATFORM_OWNER_ONLY", `authorization: ${name} GET → 403 owner only`, g.data);
      await check(t, pu.status === 403 && pu.data?.code === "PLATFORM_OWNER_ONLY", `authorization: ${name} PUT relax with password + code → 403`, pu.data);
      await check(t, pr.status === 403 && pr.data?.code === "PLATFORM_OWNER_ONLY", `authorization: ${name} PUT restore → 403`, pr.data);
    }
    await relax("admin", 15);
    const adminPw = (await login(admin)).data.token;
    const g2 = await get(adminPw);
    const p2 = await put(adminPw, { admin: { required: true }, reason: "E2E pw-only admin attempt" });
    await check(t, g2.status === 403 && p2.status === 403, "authorization: password-only admin session GET/PUT → 403", [g2.data, p2.data]);
    await restore("admin");
    const gs = await api.call("PUT", `/platform/settings/${KEYS.admin}`, { token: adminFull, body: { value: { required: false }, reason: "E2E settings route" } });
    await check(t, gs.status === 403 || gs.status === 404, "authorization: admin can't write the policy through the general settings route", gs.data);
    ownerFull = await signIn(api, owner, keys.owner);
    const unlocked = (await stepUp(ownerFull, await code(owner, keys.owner), "settings.change")).data?.token;
    const os = await api.call("PUT", `/platform/settings/${KEYS.owner}`, { token: unlocked, body: { value: { required: false }, reason: "E2E settings route" } });
    await check(t, os.status === 404 && (await row("owner")).required === true, "authorization: not even the owner can bypass the policy endpoint via the settings route (404)", os.data);
    const none = await api.call("GET", "/platform/security/login-2fa");
    await check(t, none.status === 401, "authorization: no session → 401", none.data);
    const customer = await makeUser("e2e-customer");
    await check(t, (await get(ordinaryToken(customer))).status === 401, "authorization: a shop (customer) token → 401");
    const forged = platformToken({ typ: "platform", id: owner.id, tv: owner.token_version, mfa: Math.floor(Date.now() / 1000) }, { secret: crypto.randomBytes(32).toString("hex") });
    await check(t, (await get(forged)).status === 401, "authorization: a token signed with another secret → 401");
    const expired = platformToken({ typ: "platform", id: owner.id, tv: owner.token_version, mfa: 1, exp: Math.floor(Date.now() / 1000) - 60 });
    await check(t, (await get(expired)).status === 401, "authorization: an expired owner token → 401");
    const ownerPolicy = (await row("owner")).required;
    await check(t, ownerPolicy === true && (await row("admin")).required === true, "authorization: none of the refused attempts changed a policy");
    const { change } = await import("../../src/platform/auth/loginPolicyService.js");
    const { terminalActor } = await import("../../src/platform/actors.js");
    const term = await change(terminalActor("E2E operator"), { admin: { required: false, duration: 15 }, password: PW, reason: "E2E terminal without owner code" }).then(() => null, (e) => e);
    await check(t, term?.code === "OWNER_CODE_REQUIRED", "authorization: terminal relax without the Owner's code is refused", term?.code);
  }

  // ── 9. Audit history ──
  {
    for (const k of ["owner", "admin"]) {
      const rel = await auditOf("platform.login_2fa_policy.relaxed", k, auditStart);
      const res = await auditOf("platform.login_2fa_policy.restored", k, auditStart);
      const exp = await auditOf("platform.login_2fa_policy.expired", k, auditStart);
      await check(t, rel.length === counts.relaxed[k] && res.length === counts.restored[k] && exp.length === counts.expired[k], `audit ${LABEL[k]}: one record per change (relaxed ${counts.relaxed[k]}, restored ${counts.restored[k]}, expired ${counts.expired[k]})`, { rel: rel.length, res: res.length, exp: exp.length });
      await check(t, rel.every((a) => a.actor_id === owner.id && a.reason && a.details?.before?.required === true && a.details.after?.required === false && a.details.credentials_preserved === true), `audit ${LABEL[k]}: every relaxation names the Owner, a reason and before/after`);
      await check(t, res.every((a) => a.reason && a.details?.after?.required === true && a.details.password_only_sessions_end === true), `audit ${LABEL[k]}: every restoration has a reason and ends password-only sessions`);
      const timed = rel.map((a) => a.details.after.minutes).filter(Boolean);
      await check(t, [15, 30, 60, 240].every((m) => timed.includes(m)) && rel.some((a) => a.details.after.mode === "indefinite"), `audit ${LABEL[k]}: all four durations and the indefinite mode are recorded`, timed);
    }
    const all = await prisma.auditLog.findMany({ where: { id: { gt: auditStart } } });
    const text = JSON.stringify(all);
    const leaks = [PW, keys.owner, keys.admin].filter((s) => text.includes(s)).concat([...usedCodes].filter((c) => new RegExp(`(?<![0-9])${c}(?![0-9])`).test(text)));
    await check(t, leaks.length === 0, `audit: none of the ${all.length} records of this run contains a password, authenticator secret or used code`, leaks.length);
    const pwLogins = all.filter((a) => a.action === "platform.login.success" && a.details?.method === "password_only_policy");
    await check(t, pwLogins.length > 0 && pwLogins.every((a) => a.details.step_up_required_for_sensitive_actions === true), `audit: password-only sign-ins recorded as such (${pwLogins.length})`);
  }

  // ── 10. Notifications ──
  {
    const all = mails();
    await check(t, all.length > 0 && all.every((m) => /NOT sent/.test(m.via)), `notices: ${all.length} emails, every one captured by the console transport (nothing sent)`);
    await check(t, !all.some((m) => m.to === suspended.email), "notices: the suspended admin never receives a notice");
    const ownerOnly = all.filter((m) => m.subject.includes("Platform Owner sign-in"));
    await check(t, ownerOnly.length > 0 && ownerOnly.every((m) => m.to === owner.email), "notices: Owner-policy notices go to the Owner only");
    const adminN = all.filter((m) => m.subject.includes("Platform Admin sign-in"));
    const adminEmails = new Set(adminN.map((m) => m.to));
    await check(t, [owner, admin, adminB, noAuth].every((u) => adminEmails.has(u.email)), "notices: Admin-policy notices reach the Owner and every active admin (with or without an authenticator)");
    const pending = await prisma.platformSetting.findMany({ where: { key: { in: Object.values(KEYS) } } });
    await check(t, pending.every((p) => p.value?.notice?.done === true), "notices: no notice left undelivered");
  }

  // ── 11. Credentials preserved ──
  await check(t, (await snapshot()) === factorsBefore, "credentials: authenticators, recovery codes and security keys of all 5 accounts identical to the start");
  await check(t, (await me(ownerFull)).status === 200, "the Owner's two-factor session is still valid at the end");
});
