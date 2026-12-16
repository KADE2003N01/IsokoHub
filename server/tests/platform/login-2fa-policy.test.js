// Role-wide sign-in two-factor policies (Stage 1: reading + enforcement; loginPolicy.js).
//
// Covers: the four Owner/Admin combinations, password-only sign-in, wrong password, restoring
// enforcement ending password-only sessions at once, expiry by the database clock, indefinite
// relaxation, fail-closed reading of bad values, step-up never skipped by a password-only session,
// the 24-hour rule after a password reset, accounts without an authenticator, onboarding,
// the per-account temporary suspension still read-only, authenticator data untouched,
// /auth/me security information and audit records. Policy rows are written straight to the
// isolated test database here; the owner-facing endpoint to change them is Stage 2.
import { test, after } from "node:test";
import {
  Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, platformToken,
  fresh, PW, trackCleanup, cleanup, sleep, totp, remember,
} from "./harness.js";

const OWNER_KEY = "security.login_2fa.owner";
const ADMIN_KEY = "security.login_2fa.admin";

const api = new Api();
after(() => cleanup(api));

// The policy rows are global: remove them whatever happens (they never exist outside this run).
trackCleanup(async () => {
  await prisma.platformSetting.deleteMany({ where: { key: { in: [OWNER_KEY, ADMIN_KEY] } } });
});

async function setPolicy(key, value) {
  if (value === undefined) return prisma.platformSetting.deleteMany({ where: { key } });
  return prisma.platformSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}
const relaxed = (until = null) => ({ required: false, until });
const enforced = { required: true };
const inSeconds = (s) => new Date(Date.now() + s * 1000).toISOString();

const login = (user, password = PW) => api.call("POST", "/platform/auth/login", { body: { email: user.email, password } });
const me = (token) => api.call("GET", "/platform/auth/me", { token });
const gotToken = (r) => r.status === 200 && typeof r.data?.token === "string" && r.data.passwordOnly === true && !r.data.ticket;
const gotStep = (r, step) => r.status === 200 && r.data?.step === step && !r.data.token;

/** Everything second-factor related for an account, to prove nothing here changes it. */
async function factorSnapshot(userId) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { totp_secret_enc: true, totp_enabled_at: true } });
  const codes = await prisma.recoveryCode.findMany({ where: { user_id: userId }, select: { code_hash: true, used_at: true }, orderBy: { code_hash: "asc" } });
  const keys = await prisma.webAuthnCredential.findMany({ where: { user_id: userId }, select: { id: true, revoked_at: true }, orderBy: { id: "asc" } });
  return JSON.stringify({ u, codes, keys });
}

test("role-wide sign-in two-factor policies", async (t) => {
  await prepareDatabase();
  await setPolicy(OWNER_KEY, undefined);
  await setPolicy(ADMIN_KEY, undefined);
  await api.start();

  const owner = await makeUser("p-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  const admin = await makeAdmin("p-admin");
  const adminKey = await enrolDirectly(admin);
  const notEnrolled = await makeAdmin("p-noauth");
  const onboarding = await makeAdmin("p-onboard", { status: "PENDING_ONBOARDING" });
  await enrolDirectly(onboarding);
  remember(ownerKey, adminKey);

  // Recovery codes for the owner and the admin, so their preservation can be checked.
  for (const u of [owner, admin]) {
    const codes = totp.newRecoveryCodes(3);
    await prisma.recoveryCode.createMany({ data: codes.map((c) => ({ user_id: u.id, code_hash: totp.hashRecoveryCode(u.id, c) })) });
  }
  const before = { owner: await factorSnapshot(owner.id), admin: await factorSnapshot(admin.id) };

  // ── Default: no policy rows → a code is required for both roles ──
  await check(t, gotStep(await login(owner), "verify"), "default (no policy row): Owner sign-in asks for the authenticator code");
  await check(t, gotStep(await login(admin), "verify"), "default (no policy row): Admin sign-in asks for the authenticator code");
  const ownerFull = await signIn(api, owner, ownerKey);
  {
    const r = await me(ownerFull);
    await check(
      t,
      r.status === 200 && r.data.sessionAssurance === "two_factor" && typeof r.data.verifiedAt === "string" && !r.data.verifiedAt.startsWith("1970") && r.data.loginTwoFactor?.required === true && r.data.loginTwoFactor.relaxedUntil === null,
      "/auth/me on a two-factor session: sessionAssurance two_factor, real verifiedAt, policy required",
      r.data,
    );
  }

  // ── The four combinations, Owner and Admin independent ──
  for (const [ownerOn, adminOn] of [[true, true], [true, false], [false, true], [false, false]]) {
    await setPolicy(OWNER_KEY, ownerOn ? enforced : relaxed());
    await setPolicy(ADMIN_KEY, adminOn ? enforced : relaxed());
    const label = `Owner 2FA ${ownerOn ? "ON" : "OFF"} / Admin 2FA ${adminOn ? "ON" : "OFF"}`;
    const o = await login(owner);
    const a = await login(admin);
    await check(t, ownerOn ? gotStep(o, "verify") : gotToken(o), `${label}: Owner ${ownerOn ? "needs the code" : "signs in with the password alone"}`, o.data);
    await check(t, adminOn ? gotStep(a, "verify") : gotToken(a), `${label}: Admin ${adminOn ? "needs the code" : "signs in with the password alone"}`, a.data);
    if (!ownerOn) await check(t, o.data.destination === "/owner", `${label}: Owner password-only destination /owner`, o.data);
    if (!adminOn) await check(t, a.data.destination === "/admin", `${label}: Admin password-only destination /admin`, a.data);
  }

  // Both relaxed from here on unless a check says otherwise.
  await setPolicy(OWNER_KEY, relaxed());
  await setPolicy(ADMIN_KEY, relaxed());

  // ── Passwords are still checked ──
  {
    const r = await login(owner, "Wrong-Password-123");
    await check(t, r.status === 401 && r.data?.code === "PLATFORM_LOGIN_FAILED" && !r.data.token, "relaxed: a wrong password is still refused (no session)", r.data);
  }

  // ── Password-only session: what /auth/me reports, and the audit record ──
  const ownerPw = (await login(owner)).data.token;
  {
    const r = await me(ownerPw);
    await check(
      t,
      r.status === 200 && r.data.sessionAssurance === "password" && r.data.verifiedAt === null && r.data.loginTwoFactor?.required === false && r.data.loginTwoFactor.indefinite === true,
      "/auth/me on a password-only session: sessionAssurance password, verifiedAt null (not 1970), policy relaxed indefinitely",
      r.data,
    );
    const rec = await prisma.auditLog.findFirst({ where: { action: "platform.login.success", target_type: "User", target_id: String(owner.id) }, orderBy: { id: "desc" } });
    await check(t, rec?.details?.method === "password_only_policy", "audit: password-only sign-in recorded as method password_only_policy", rec?.details);
  }

  // ── Step-up is never skipped by a password-only session (D2) ──
  await prisma.user.update({ where: { id: owner.id }, data: { action_2fa_required: false } });
  {
    const probe = (token) => api.call("POST", "/platform/website/check", { token });
    const setting = (token) => api.call("PUT", "/platform/settings/support.contact_email", { token, body: { value: "not-an-email", reason: "Stage 1 step-up probe" } });
    let r = await probe(ownerPw);
    await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED", "password-only + 'no repeated prompts': requireStepUp still asks for a code", r.data);
    r = await setting(ownerPw);
    await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED", "password-only + 'no repeated prompts': requireUnlock (settings.change) still asks for a code", r.data);
    // Control: a two-factor session of the same account keeps the existing preference.
    r = await probe(ownerFull);
    await check(t, r.status === 200 && r.data?.ok === true, "control: a two-factor session with 'no repeated prompts' passes requireStepUp as before", r.data);
    r = await setting(ownerFull);
    await check(t, r.status === 400 && r.data?.code === "VALIDATION", "control: a two-factor session with 'no repeated prompts' passes requireUnlock as before (reaches validation)", r.data);
    // A wrong code at step-up does not unlock anything.
    r = await api.call("POST", "/platform/auth/step-up", { token: ownerPw, body: { code: "000000", kind: "settings.change" } });
    await check(t, r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID" && !r.data.token, "password-only: a wrong step-up code is refused", r.data);
    // A correct code turns it into a two-factor session.
    r = await api.call("POST", "/platform/auth/step-up", { token: ownerPw, body: { code: await fresh(owner.id, ownerKey), kind: "settings.change" } });
    await check(t, r.status === 200 && typeof r.data?.token === "string", "password-only: a correct step-up code is accepted", r.data);
    const stepped = r.data.token;
    const m = await me(stepped);
    await check(t, m.data?.sessionAssurance === "two_factor" && typeof m.data.verifiedAt === "string", "after step-up the session is a two-factor session", m.data);
    r = await setting(stepped);
    await check(t, r.status === 400 && r.data?.code === "VALIDATION", "after step-up the sensitive route is reachable (reaches validation)", r.data);

    // ── Restoring enforcement ends password-only sessions on the very next request ──
    const adminPw = (await login(admin)).data.token;
    await check(t, (await me(adminPw)).status === 200, "admin password-only session works while Admin 2FA is OFF");
    await setPolicy(OWNER_KEY, enforced);
    r = await me(ownerPw);
    await check(t, r.status === 401 && r.data?.code === "PLATFORM_SESSION_INVALID", "Owner 2FA back ON: the Owner's password-only session ends at once", r.data);
    await check(t, (await me(stepped)).status === 200, "Owner 2FA back ON: the stepped-up (two-factor) session keeps working");
    await check(t, (await me(ownerFull)).status === 200, "Owner 2FA back ON: an ordinary two-factor session keeps working");
    await check(t, (await me(adminPw)).status === 200, "independence: Admin password-only session unaffected by the Owner policy");
    await setPolicy(ADMIN_KEY, enforced);
    r = await me(adminPw);
    await check(t, r.status === 401 && r.data?.code === "PLATFORM_SESSION_INVALID", "Admin 2FA back ON: the Admin's password-only session ends at once", r.data);
  }
  await prisma.user.update({ where: { id: owner.id }, data: { action_2fa_required: true } });

  // ── Timed relaxation: expiry by the database clock, no worker involved ──
  await setPolicy(ADMIN_KEY, relaxed(inSeconds(4)));
  {
    const r = await login(admin);
    await check(t, gotToken(r), "timed relaxation: password-only sign-in before expiry", r.data);
    const m = await me(r.data.token);
    await check(t, m.data?.loginTwoFactor?.required === false && m.data.loginTwoFactor.indefinite === false && typeof m.data.loginTwoFactor.relaxedUntil === "string", "/auth/me shows the relaxation end time", m.data);
    await sleep(5000);
    const after = await me(r.data.token);
    await check(t, after.status === 401 && after.data?.code === "PLATFORM_SESSION_INVALID", "timed relaxation expired: the password-only session ends", after.data);
    await check(t, gotStep(await login(admin), "verify"), "timed relaxation expired: sign-in asks for the code again");
  }
  // ── API restarts: the policy lives in the database, not in the process ──
  {
    await setPolicy(ADMIN_KEY, relaxed());
    const pw = (await login(admin)).data.token;
    await api.start(); // stop + start
    await check(t, (await me(pw)).status === 200, "restart: a password-only session still works while the policy stays relaxed");
    await check(t, gotToken(await login(admin)), "restart: password-only sign-in still allowed after a restart");
    await setPolicy(ADMIN_KEY, relaxed(inSeconds(3)));
    await api.stop();
    await sleep(4000); // the relaxation ends while no API process is running
    await api.start();
    const r = await me(pw);
    await check(t, r.status === 401 && r.data?.code === "PLATFORM_SESSION_INVALID", "restart: a relaxation that expired while the API was down is enforced at once", r.data);
    await check(t, gotStep(await login(admin), "verify"), "restart: sign-in asks for the code after the expired relaxation");
  }
  await setPolicy(ADMIN_KEY, relaxed(inSeconds(-60)));
  await check(t, gotStep(await login(admin), "verify"), "a relaxation whose end time is already past is not applied");

  // ── Unreadable values fail closed ──
  for (const [label, value] of [
    ["required as the string \"false\"", { required: "false" }],
    ["an unparseable end time", { required: false, until: "tomorrow" }],
    ["an end time of the wrong type", { required: false, until: 12345 }],
    ["not an object", false],
    ["an array", [{ required: false }]],
  ]) {
    await setPolicy(ADMIN_KEY, value);
    const r = await login(admin);
    await check(t, gotStep(r, "verify"), `fail closed: ${label} → code required`, r.data);
  }
  await check(t, (await me(ownerFull)).status === 200, "fail closed: a bad policy value does not break existing two-factor sessions");

  // ── Accounts that never get a password-only session ──
  await setPolicy(ADMIN_KEY, relaxed());
  {
    const r = await login(notEnrolled);
    await check(t, gotStep(r, "setup"), "Admin 2FA OFF: an admin without an authenticator must still set it up (no session)", r.data);
    const forged = await me(platformToken({ typ: "platform", id: notEnrolled.id, tv: notEnrolled.token_version, mfa: 0 }));
    await check(t, forged.status === 401, "a password-only token for an account without an authenticator is refused", forged.data);
    const o = await login(onboarding);
    await check(t, o.status === 200 && !o.data?.token, "Admin 2FA OFF: an onboarding administrator gets no session", o.data);
  }

  // ── 24 hours after a password reset, a code is required whatever the policy (D2) ──
  {
    // A real reset through the existing public flow: authenticator code → reset ticket → new password.
    const ticket = await api.call("POST", "/platform/auth/password-reset/totp", { body: { identifier: admin.email, code: await fresh(admin.id, adminKey) } });
    await check(t, ticket.status === 200 && typeof ticket.data?.resetToken === "string", "password reset ticket issued with the authenticator", ticket.data);
    const NEW_PW = "Platform-Test-Pass-2";
    const reset = await api.call("POST", "/auth/reset-password", { body: { resetToken: ticket.data.resetToken, password: NEW_PW } });
    await check(t, reset.status === 200, "password reset completed", reset.data);
    const r = await login(admin, NEW_PW);
    await check(t, gotStep(r, "verify"), "Admin 2FA OFF but password reset < 24 h ago: the code is required", r.data);
    const rec = await prisma.auditLog.findFirst({ where: { action: "platform.login.two_factor_required", target_id: String(admin.id) }, orderBy: { id: "desc" } });
    await check(t, rec?.details?.reason === "recent_password_reset", "audit: code required because of the recent reset", rec?.details);
    await prisma.user.update({ where: { id: admin.id }, data: { password_hash: await (await import("bcryptjs")).default.hash(PW, 12) } });
  }
  {
    // The 24-hour window's edges. The audit log is append-only (rows can't be back-dated), so
    // two more administrators get a reset record written 23.5 h and 24.5 h ago, the way
    // audit.record writes created_at (UTC). A 2-hour time-zone error would flip one of them.
    const recent = await makeAdmin("p-reset-23h");
    await enrolDirectly(recent);
    const older = await makeAdmin("p-reset-25h");
    await enrolDirectly(older);
    const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000);
    for (const [u, h] of [[recent, 23.5], [older, 24.5]]) {
      await prisma.auditLog.create({ data: { actor_id: u.id, actor_role: "PLATFORM_ADMIN", action: "platform.password.reset", target_type: "User", target_id: String(u.id), created_at: hoursAgo(h) } });
    }
    await check(t, gotStep(await login(recent), "verify"), "password reset 23.5 h ago: the code is still required");
    await check(t, gotToken(await login(older)), "password reset 24.5 h ago: password-only sign-in allowed again");
    for (const action of ["owner.password_reset", "platform.owner.recovered"]) {
      const u = await makeAdmin(`p-${action.replace(/\W/g, "-")}`);
      await enrolDirectly(u);
      await prisma.auditLog.create({ data: { actor_role: "SYSTEM", action, target_type: "User", target_id: String(u.id), created_at: hoursAgo(1) } });
      await check(t, gotStep(await login(u), "verify"), `a recent '${action}' also requires the code`);
    }
  }

  // ── The per-account temporary suspension keeps its read-only limit ──
  {
    // Written exactly as temporaryTwoFactor.suspend() writes it: with the database clock.
    await prisma.$executeRaw`
      INSERT INTO "PlatformAuthState" ("user_id", "two_factor_suspended_at", "two_factor_suspended_until", "two_factor_suspension_reason", "updated_at")
      VALUES (${admin.id}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '1 hour', 'Stage 1 test', CURRENT_TIMESTAMP)
      ON CONFLICT ("user_id") DO UPDATE SET "two_factor_suspended_at" = CURRENT_TIMESTAMP, "two_factor_suspended_until" = CURRENT_TIMESTAMP + INTERVAL '1 hour',
        "two_factor_suspension_reason" = 'Stage 1 test', "two_factor_restored_at" = NULL, "updated_at" = CURRENT_TIMESTAMP`;
    const write = (token) => api.call("POST", "/platform/website/check", { token });
    await setPolicy(ADMIN_KEY, enforced);
    let r = await login(admin);
    await check(t, r.status === 200 && r.data?.temporaryTwoFactorSuspension === true && typeof r.data.token === "string", "Admin 2FA ON + per-account suspension: existing read-only sign-in unchanged", r.data);
    let w = await write(r.data.token);
    await check(t, w.status === 403 && w.data?.code === "PLATFORM_2FA_SUSPENDED", "per-account suspension: writes still refused", w.data);
    await setPolicy(ADMIN_KEY, relaxed());
    r = await login(admin);
    w = await write(r.data?.token);
    await check(t, typeof r.data?.token === "string" && w.status === 403 && w.data?.code === "PLATFORM_2FA_SUSPENDED", "Admin 2FA OFF + per-account suspension: writes still refused (suspension keeps its limit)", { login: r.data, write: w.data });
    await prisma.platformAuthState.update({ where: { user_id: admin.id }, data: { two_factor_restored_at: new Date() } });
  }

  // ── Admins can't touch the policy rows through the general settings route ──
  {
    const adminFull = await signIn(api, admin, adminKey);
    const r1 = await api.call("PUT", `/platform/settings/${ADMIN_KEY}`, { token: adminFull, body: { value: false, reason: "not allowed here" } });
    await check(t, r1.status === 403 && r1.data?.code === "PLATFORM_OWNER_ONLY", "an admin can't change a sign-in policy (owner only)", r1.data);
    const ownerNow = await signIn(api, owner, ownerKey);
    const up = await api.call("POST", "/platform/auth/step-up", { token: ownerNow, body: { code: await fresh(owner.id, ownerKey), kind: "settings.change" } });
    const r2 = await api.call("PUT", `/platform/settings/${OWNER_KEY}`, { token: up.data?.token, body: { value: false, reason: "not through this route" } });
    await check(t, r2.status === 404, "the general settings route doesn't know the policy keys (owner gets 404)", r2.data);
  }

  // ── Nothing second-factor related was changed ──
  await check(t, (await factorSnapshot(owner.id)) === before.owner, "Owner authenticator, recovery codes and security keys unchanged");
  await check(t, (await factorSnapshot(admin.id)) === before.admin, "Admin authenticator, recovery codes and security keys unchanged (also across a password reset)");
});
