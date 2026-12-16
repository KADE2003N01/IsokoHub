// Stage A: an account whose authenticator codes are locked (5 wrong codes) must not sign in with
// the password alone while its role's sign-in policy is relaxed. Checked for BOTH roles through
// the real API process: password-only sign-in, right/wrong codes, an active lock, an expired lock
// (moved into the past on the database clock) and policy changes (relax, restore, lock while
// relaxed). Credentials (authenticator, recovery codes, security keys) must stay untouched.
// Isolation as in login-2fa-e2e.test.js: throwaway `platform_test_*` database, run-scoped users,
// refuses to start if policy rows already exist.
import { test, after } from "node:test";
import crypto from "node:crypto";
import { Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, PW, trackCleanup, cleanup, totp, remember, EXTERNAL_SERVICE_KEYS } from "./harness.js";

const KEYS = { owner: "security.login_2fa.owner", admin: "security.login_2fa.admin" };
const api = new Api();
after(() => cleanup(api));
let ownsPolicyRows = false;
trackCleanup(async () => {
  if (ownsPolicyRows) await prisma.platformSetting.deleteMany({ where: { key: { in: Object.values(KEYS) } } });
});

const login = (u, password = PW) => api.call("POST", "/platform/auth/login", { body: { email: u.email, password } });
const verify = (ticket, code) => api.call("POST", "/platform/auth/2fa/verify", { body: { ticket, code } });
const stepUp = (token, code) => api.call("POST", "/platform/auth/step-up", { token, body: { code, kind: "website.content" } });
const put = (token, body) => api.call("PUT", "/platform/security/login-2fa", { token, body });
const asksCode = (r) => r.status === 200 && r.data?.step === "verify" && !r.data.token;
const pwOnly = (r) => r.status === 200 && typeof r.data?.token === "string" && r.data.passwordOnly === true;
const lockedRefusal = (r) => r.status === 429 && r.data?.code === "PLATFORM_CODE_LOCKED" && !r.data.token;
const lockedUntil = async (id) => (await prisma.platformAuthState.findUnique({ where: { user_id: id } }))?.locked_until ?? null;
// Ends a lock the way 15 minutes would, on the database clock: locked_until just passed, and the
// failure window (which always starts before the lock) is over too.
const expireLock = (id) => prisma.$executeRaw`
  UPDATE "PlatformAuthState" SET "locked_until" = (now() AT TIME ZONE 'UTC') - interval '1 second',
    "failed_window_started_at" = (now() AT TIME ZONE 'UTC') - interval '16 minutes'
  WHERE "user_id" = ${id}`;
const refusals = (id, since) => prisma.auditLog.findMany({ where: { action: "platform.login.refused", target_type: "User", target_id: String(id), id: { gt: since } } });

test("Stage A: code lockout is enforced during password-only sign-in, both roles", async (t) => {
  await check(t, EXTERNAL_SERVICE_KEYS.every((k) => process.env[k] === ""), "safety: every external-service credential is blank");
  const { db } = await prepareDatabase();
  await check(t, /^platform_test_/.test(db), `safety: throwaway database (${db})`);
  if (await prisma.platformSetting.count({ where: { key: { in: Object.values(KEYS) } } })) throw new Error("Policy rows already exist in this database: refusing.");
  ownsPolicyRows = true;
  const [{ id: auditStart }] = await prisma.$queryRaw`SELECT COALESCE(MAX(id), 0)::int AS id FROM "AuditLog"`;
  await api.start();

  const owner = await makeUser("lock-owner", { role: "PLATFORM_OWNER" });
  const adm = await makeAdmin("lock-admin", { permissions: ["customers.view", "website.manage"] });
  const adm2 = await makeAdmin("lock-admin-2");
  const key = { [owner.id]: await enrolDirectly(owner), [adm.id]: await enrolDirectly(adm), [adm2.id]: await enrolDirectly(adm2) };
  remember(Object.values(key));
  for (const u of [owner, adm]) {
    await prisma.recoveryCode.createMany({ data: totp.newRecoveryCodes(5).map((c) => ({ user_id: u.id, code_hash: totp.hashRecoveryCode(u.id, c) })) });
    await prisma.webAuthnCredential.create({ data: { user_id: u.id, credential_id: `lock-${crypto.randomBytes(12).toString("hex")}`, public_key: crypto.randomBytes(77), counter: 3, transports: ["usb"], name: "Lock test key" } });
  }
  const everyone = [owner, adm, adm2];
  const snapshot = async () => JSON.stringify(await Promise.all(everyone.map(async (u) => ({
    user: await prisma.user.findUnique({ where: { id: u.id }, select: { totp_secret_enc: true, totp_enabled_at: true } }),
    codes: await prisma.recoveryCode.findMany({ where: { user_id: u.id }, select: { code_hash: true, used_at: true }, orderBy: { code_hash: "asc" } }),
    keys: (await prisma.webAuthnCredential.findMany({ where: { user_id: u.id }, select: { credential_id: true, counter: true, revoked_at: true }, orderBy: { id: "asc" } })).map((k) => ({ ...k, counter: String(k.counter) })),
  }))));
  const before = await snapshot();

  const ownerFull = await signIn(api, owner, key[owner.id]);
  const relax = async (k) => put(ownerFull, { [k]: { required: false, duration: 15 }, reason: `Lockout test relax ${k}`, password: PW, code: await fresh(owner.id, key[owner.id]) });
  const restore = (k) => put(ownerFull, { [k]: { required: true }, reason: `Lockout test restore ${k}` });

  // ── Platform Admin ──
  {
    await check(t, asksCode(await login(adm)), "Admin enforced, unlocked: password → code step");
    const tk = (await login(adm)).data.ticket;
    const wrong = await verify(tk, "000000");
    await check(t, wrong.status === 400 && wrong.data?.code === "PLATFORM_CODE_INVALID", "Admin enforced: wrong code refused", wrong.data);
    for (let i = 0; i < 4; i++) await verify(tk, "000000");
    await check(t, (await lockedUntil(adm.id)) !== null, "Admin: 5 wrong codes start a lock");
    const right = await verify((await login(adm)).data.ticket, await fresh(adm.id, key[adm.id]));
    await check(t, lockedRefusal(right), "Admin enforced + locked: even a correct code is refused (429 PLATFORM_CODE_LOCKED)", right.data);

    const rel = await relax("admin");
    await check(t, rel.status === 200, "Admin policy relaxed (15 min)", rel.data);
    const r = await login(adm);
    await check(t, lockedRefusal(r), "Admin relaxed + locked: password-only sign-in REFUSED (429 PLATFORM_CODE_LOCKED, no session)", r.data);
    const refused = await refusals(adm.id, auditStart);
    await check(t, refused.some((a) => a.details?.reason === "code_lockout" && a.details?.policy_relaxed === true), "Admin: the refusal is audited (platform.login.refused, code_lockout)", refused.map((a) => a.details));
    const bad = await login(adm, "Wrong-Password-77");
    await check(t, bad.status === 401 && bad.data?.code === "PLATFORM_LOGIN_FAILED", "Admin relaxed + locked + wrong password: generic 401 (the lock is not revealed)", bad.data);
    await check(t, pwOnly(await login(adm2)), "Admin relaxed: another, unlocked admin still signs in password-only (lock is per account)");

    await expireLock(adm.id);
    const after1 = await login(adm);
    await check(t, pwOnly(after1), "Admin relaxed, lock expired: password-only sign-in allowed again", after1.data);

    // Lock again DURING the relaxation, through wrong action codes on the password-only session.
    for (let i = 0; i < 5; i++) await stepUp(after1.data.token, "000000");
    await check(t, (await lockedUntil(adm.id)) > new Date(Date.now() - 60_000), "Admin: 5 wrong action codes during the relaxation lock the account");
    await check(t, lockedRefusal(await login(adm)), "Admin relaxed, locked during relaxation: password-only sign-in refused");

    const res = await restore("admin");
    await check(t, res.status === 200, "Admin policy restored", res.data);
    const enforcedLocked = await login(adm);
    await check(t, asksCode(enforcedLocked), "Admin enforced again + locked: password → code step (unchanged behaviour)");
    await check(t, lockedRefusal(await verify(enforcedLocked.data.ticket, await fresh(adm.id, key[adm.id]))), "Admin enforced again + locked: correct code still refused");
    await expireLock(adm.id);
    const ok = await verify((await login(adm)).data.ticket, await fresh(adm.id, key[adm.id]));
    await check(t, ok.status === 200 && typeof ok.data?.token === "string", "Admin enforced, lock expired: correct code → session", ok.data);
  }

  // ── Platform Owner (independent of the Admin policy) ──
  {
    const rel = await relax("owner");
    await check(t, rel.status === 200, "Owner policy relaxed (15 min)", rel.data);
    const pw = await login(owner);
    await check(t, pwOnly(pw), "Owner relaxed, unlocked: password-only sign-in allowed", pw.data);
    const w = await stepUp(pw.data.token, "000000");
    await check(t, w.status === 400 && w.data?.code === "PLATFORM_CODE_INVALID", "Owner: wrong action code refused", w.data);
    for (let i = 0; i < 4; i++) await stepUp(pw.data.token, "000000");
    await check(t, (await lockedUntil(owner.id)) !== null, "Owner: 5 wrong codes start a lock");
    const r = await login(owner);
    await check(t, lockedRefusal(r), "Owner relaxed + locked: password-only sign-in REFUSED (429 PLATFORM_CODE_LOCKED, no session)", r.data);
    const refused = await refusals(owner.id, auditStart);
    await check(t, refused.some((a) => a.details?.reason === "code_lockout"), "Owner: the refusal is audited");
    await check(t, asksCode(await login(adm2)), "Owner lock does not affect Admin sign-in (Admin policy enforced → code step)");
    await expireLock(owner.id);
    await check(t, pwOnly(await login(owner)), "Owner relaxed, lock expired: password-only sign-in allowed again");
    const res = await restore("owner");
    await check(t, res.status === 200, "Owner policy restored", res.data);
    await check(t, asksCode(await login(owner)), "Owner enforced again: password → code step");
  }

  // ── Lockout rules and credentials unchanged ──
  const locks = await prisma.auditLog.findMany({ where: { action: "platform.codes.locked", id: { gt: auditStart } } });
  await check(t, locks.length >= 3 && locks.every((a) => a.details?.minutes === 15), `lock duration unchanged: ${locks.length} locks recorded, each 15 minutes`, locks.map((a) => a.details));
  await check(t, (await snapshot()) === before, "credentials: authenticators, recovery codes and security keys unchanged");
});
