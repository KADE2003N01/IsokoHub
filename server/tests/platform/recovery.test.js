// Owner emergency recovery: terminal only (no HTTP route), interactive terminal required,
// one-time 30-minute PIN stored as a hash, password still required, every owner session
// ended, old recovery codes gone, fresh enrolment required, audit-logged.
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test, after } from "node:test";
import {
  Api, prisma, totp, check, remember, secretsSeen, prepareDatabase, makeUser, enrolDirectly, signIn, fresh, PW, SERVER_DIR, cleanup,
} from "./harness.js";

const { recoverOwner } = await import("../../src/platform/auth/ownerRecovery.js");

const api = new Api();
after(() => cleanup(api));

test("owner emergency recovery", async (t) => {
  await prepareDatabase();
  await api.start();
  const owner = await makeUser("r-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  const oldCodes = totp.newRecoveryCodes(4);
  remember(oldCodes);
  await prisma.recoveryCode.createMany({ data: oldCodes.map((c) => ({ user_id: owner.id, code_hash: totp.hashRecoveryCode(owner.id, c) })) });
  const session = await signIn(api, owner, ownerKey);
  const before = await prisma.user.findUnique({ where: { id: owner.id } });

  // ── Terminal only ──
  for (const route of ["/platform/auth/owner/recover", "/platform/owner/recover", "/platform/recovery/owner", "/platform/admins/" + owner.id + "/2fa/reset"]) {
    const r = await api.call("POST", route, { token: session, body: { email: owner.email, reason: "test" } });
    await check(t, r.status === 404 || r.status === 403 || r.status === 400, `no HTTP recovery: POST ${route.replace(/\d+/, ":id")} → ${r.status}`, r.status);
  }
  {
    const res = spawnSync(process.execPath, [path.join(SERVER_DIR, "scripts/platform/recover-owner.js"), "--email", owner.email], {
      cwd: SERVER_DIR,
      env: process.env,
      input: `${owner.email}\nTest Operator\nA long enough reason\nI VERIFIED THE OWNER\n`,
      encoding: "utf8",
    });
    const u = await prisma.user.findUnique({ where: { id: owner.id } });
    await check(t, res.status === 1 && /interactive terminal/.test(res.stderr) && u.totp_secret_enc === before.totp_secret_enc && u.token_version === before.token_version, "the command refuses piped/scripted input and changes nothing", { status: res.status });
  }

  // ── Identity checks before any change ──
  let refused = await recoverOwner({ email: "someone-else@example.test", operator: "Test Operator", reason: "testing refusal" }).then(() => "ran", (e) => e.message);
  await check(t, /not the platform owner's email/.test(refused), "a wrong email is refused", refused);
  {
    const u = await prisma.user.findUnique({ where: { id: owner.id } });
    await check(t, u.totp_secret_enc === before.totp_secret_enc && (await prisma.recoveryCode.count({ where: { user_id: owner.id } })) === 4, "…and nothing changed");
  }

  // ── Recovery ──
  const first = await recoverOwner({ email: owner.email.toUpperCase(), operator: "Test Operator", reason: "Owner lost phone and codes", host: "test" });
  remember(first.pin);
  await check(t, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(first.pin) && first.recoveryCodesInvalidated === 4, "recovery → a PIN; 4 recovery codes invalidated", { invalidated: first.recoveryCodesInvalidated });
  {
    const u = await prisma.user.findUnique({ where: { id: owner.id } });
    const st = await prisma.platformAuthState.findUnique({ where: { user_id: owner.id } });
    await check(t, u.totp_secret_enc === null && u.totp_enabled_at === null && u.token_version === before.token_version + 1, "owner 2FA off, secret removed, token_version bumped");
    await check(t, u.password_hash === before.password_hash && u.email === before.email && u.role === "PLATFORM_OWNER", "password, email and role unchanged");
    await check(t, (await prisma.recoveryCode.count({ where: { user_id: owner.id } })) === 0, "every recovery code deleted");
    await check(t, /^[0-9a-f]{64}$/.test(st.enrollment_pin_hash) && (st.enrollment_pin_expires_at - Date.now()) / 60000 > 29, "PIN stored only as a hash, valid 30 minutes");
  }
  let r = await api.call("GET", "/platform/auth/me", { token: session });
  await check(t, r.status === 401, "the owner's existing session ended", r.status);
  {
    const a = await prisma.auditLog.findFirst({ where: { action: "platform.owner.recovered", target_id: String(owner.id) }, orderBy: { id: "desc" } });
    await check(
      t,
      a && a.actor_id === null && a.actor_role === "SYSTEM" && a.actor_label === "terminal: Test Operator" && a.reason === "Owner lost phone and codes" && a.details.recovery_codes_invalidated === 4 && a.details.via === "terminal",
      "audited: platform.owner.recovered with operator, reason and counts",
      a,
    );
  }

  // ── Enrolment needs the password AND the PIN ──
  r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: "Wrong-Password-9" } });
  await check(t, r.status === 401, "wrong password → refused (the PIN alone is not enough)", r.status);
  r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
  await check(t, r.data?.step === "setup" && r.data.pinRequired === true, "right password → setup with pinRequired", r.data);
  let ticket = r.data.ticket;
  r = await api.call("POST", "/platform/auth/recovery", { body: { ticket, code: oldCodes[0] } });
  await check(t, r.status === 401, "no recovery-code sign-in during re-enrolment (an old code doesn't skip it)", r.status);

  // A second recovery replaces the first PIN.
  const second = await recoverOwner({ email: owner.email, operator: "Test Operator", reason: "PIN not received in time" });
  remember(second.pin);
  r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
  ticket = r.data.ticket;
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket, pin: first.pin } });
  await check(t, r.status === 400 && r.data?.code === "PLATFORM_PIN_INVALID", "the previous PIN no longer works", r.data);

  // Expiry.
  await prisma.platformAuthState.update({ where: { user_id: owner.id }, data: { enrollment_pin_expires_at: new Date(Date.now() - 1000) } });
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket, pin: second.pin } });
  await check(t, r.status === 400 && r.data?.code === "PLATFORM_PIN_EXPIRED", "an expired PIN → refused", r.data);

  // Five wrong PINs end it (and lock the account's codes for 15 minutes).
  const third = await recoverOwner({ email: owner.email, operator: "Test Operator", reason: "Testing wrong PIN entries" });
  remember(third.pin);
  r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
  ticket = r.data.ticket;
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket, pin: `ZZZZ-ZZZZ-ZZZ${i + 2}` } })).data?.code);
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket, pin: third.pin } });
  await check(t, statuses.every((c) => c === "PLATFORM_PIN_INVALID") && r.status === 429 && r.data?.code === "PLATFORM_CODE_LOCKED", "5 wrong PINs → codes locked, even the right PIN refused", { statuses, last: r.data });
  await prisma.platformAuthState.update({ where: { user_id: owner.id }, data: { locked_until: null, failed_count: 0 } });
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket, pin: third.pin } });
  await check(t, r.status === 400 && r.data?.code === "PLATFORM_PIN_EXPIRED", "…and after the lock, that PIN stays dead (5 failures)", r.data);

  // A recovery also clears the code lock; the owner enrols.
  await prisma.platformAuthState.update({ where: { user_id: owner.id }, data: { locked_until: new Date(Date.now() + 10 * 60000), failed_count: 5 } });
  const last = await recoverOwner({ email: owner.email, operator: "Test Operator", reason: "Final enrolment test" });
  remember(last.pin);
  r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
  ticket = r.data.ticket;
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket, pin: last.pin } });
  await check(t, r.status === 200 && r.data.accountLabel === "Platform Owner", "recovery clears the code lock; the new PIN opens setup", r.status);
  const newKey = r.data.manualKey;
  remember(newKey, r.data.otpauthUrl);
  await check(t, newKey.replace(/\s/g, "") !== ownerKey.replace(/\s/g, ""), "a brand-new authenticator secret");
  r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket, pin: last.pin, code: totp.codeAt(totp.base32Decode(ownerKey), totp.currentStep()) } });
  await check(t, r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID", "a code from the OLD authenticator is refused", r.data);
  r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket, pin: last.pin, code: await fresh(owner.id, newKey) } });
  await check(t, r.status === 200 && r.data.destination === "/owner" && r.data.recoveryCodes?.length === 10, "PIN + new authenticator code → enrolled, signed in, 10 new recovery codes", r.status);
  remember(r.data?.recoveryCodes);
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket, pin: last.pin } });
  await check(t, r.status === 409, "the PIN can't be used again", r.status);

  {
    const rows = await prisma.auditLog.findMany({ where: { target_id: String(owner.id) } });
    const text = JSON.stringify(rows).replace(/[\s-]/g, "").toUpperCase();
    const leaks = [...secretsSeen].filter((s) => s.length >= 8 && text.includes(s.replace(/-/g, "").toUpperCase()));
    await check(t, rows.filter((x) => x.action === "platform.owner.recovered").length === 4 && leaks.length === 0, "4 recoveries audited; no PIN or code in the audit log", { leaks: leaks.length });
  }
});
