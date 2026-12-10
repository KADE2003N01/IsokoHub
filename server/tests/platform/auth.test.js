/**
 * Admin Portal sign-in and account isolation: the Stage A checks (118), on node:test.
 * Run with: PLATFORM_TEST_DATABASE_URL=<isolated test database> npm run test:platform
 * (see harness.js for the safety rules).
 */
import path from "node:path";
import { test, after } from "node:test";
import { createRequire } from "node:module";
import {
  Api, randomIp, prisma, totp, jwt, check, remember, secretsSeen, prepareDatabase, makeUser, makeAdmin, createdIds,
  fresh, atOffset, throwaway, lastStepOf, PW, mail, TEST_RUN_ID, trackUser, ordinaryToken, expiredTicket, cleanup,
} from "./harness.js";

const guard = await import("../../src/platform/guard.js");
const { PERMISSIONS } = await import("../../src/platform/permissions.js");
const authService = await import("../../src/services/authService.js");

// Optional: decode the QR image the way a phone scanner would. Point PLATFORM_TEST_QR_TOOLS at a
// folder (outside the project) holding the jsqr and pngjs packages; without it, those checks are skipped.
let decodeQr = null;
if (process.env.PLATFORM_TEST_QR_TOOLS) {
  const req = createRequire(path.join(process.env.PLATFORM_TEST_QR_TOOLS, "package.json"));
  const jsQR = req("jsqr");
  const { PNG } = req("pngjs");
  decodeQr = (dataUrl) => {
    const png = PNG.sync.read(Buffer.from(dataUrl.split(",")[1], "base64"));
    return jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data ?? null;
  };
}

/** Parses an otpauth:// URL into its parts (never printed). */
function parseOtpauth(url) {
  const u = new URL(url);
  return {
    protocol: u.protocol,
    type: u.host,
    label: decodeURIComponent(u.pathname.replace(/^\//, "")),
    secret: u.searchParams.get("secret"),
    issuer: u.searchParams.get("issuer"),
    algorithm: u.searchParams.get("algorithm"),
    digits: u.searchParams.get("digits"),
    period: u.searchParams.get("period"),
  };
}

const api = new Api();
after(() => cleanup(api));

test("Stage A: Admin Portal sign-in and account isolation", async (t) => {
  const where = await prepareDatabase();
  t.diagnostic(`test database: ${where.host} / ${where.db}`);
  await api.start();

  const now = new Date();
  const owner = await makeUser("owner", { role: "PLATFORM_OWNER" });
  const admin = await makeAdmin("admin", { google_id: `test-google-${Date.now()}` });
  const adminSusp = await makeAdmin("admin-suspended", { permissions: ["orders.view"], status: "SUSPENDED" });
  const adminRev = await makeAdmin("admin-revoked", { permissions: ["orders.view"], status: "REVOKED" });
  const customer = await makeUser("customer");
  const vendor = await makeUser("vendor", { role: "VENDOR" });
  const suspended = await makeUser("customer-suspended", { suspended_at: now, suspended_reason: "test" });
  const testIds = createdIds();
  const RUN = TEST_RUN_ID;
  const GENERIC = "PLATFORM_LOGIN_FAILED";
  let sec = "";
  const ok = (cond, label, detail) => check(t, cond, `${sec} ${label}`, detail);

    sec = "1."; // Only platform accounts can start a portal sign-in (same answer for everyone else)
    for (const [label, email, pw] of [["unknown email", mail("nobody"), PW], ["customer", customer.email, PW], ["vendor", vendor.email, PW], ["owner, wrong password", owner.email, "wrong-password-1"]]) {
      const r = await api.call("POST", "/platform/auth/login", { body: { email, password: pw } });
      await ok(r.status === 401 && r.data?.code === GENERIC, `${label} → 401 generic`, r);
    }
    for (const [label, u] of [["suspended admin", adminSusp], ["revoked admin", adminRev]]) {
      const r = await api.call("POST", "/platform/auth/login", { body: { email: u.email, password: PW } });
      await ok(r.status === 403 && r.data?.code === "PLATFORM_ACCESS_DISABLED", `${label} → 403 access disabled`, r);
    }

    sec = "2."; // First sign-in: restricted two-factor enrolment
    let r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
    await ok(r.status === 200 && r.data.step === "setup" && r.data.ticket && !r.data.token, "owner without 2FA → step 'setup', a ticket and NO session", r.data);
    const setupTicket = r.data.ticket;
    r = await api.call("GET", "/platform/auth/me", { token: setupTicket });
    await ok(r.status === 401, "the setup ticket can't open protected platform APIs", r.status);
    r = await api.call("GET", "/auth/me", { token: setupTicket });
    await ok(r.status === 401, "the setup ticket can't open the shop API either", r.status);
    r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket: setupTicket } });
    await ok(r.status === 200 && r.data.qrDataUrl?.startsWith("data:image/png;base64,") && r.data.manualKey, "setup returns a QR code (qrcode package) and a manual key", Object.keys(r.data || {}));
    await ok(r.cache === "no-store", "setup answer is Cache-Control: no-store", r.cache);
    const ownerKey = r.data.manualKey;
    remember(ownerKey, r.data.otpauthUrl);
    {
      const o = parseOtpauth(r.data.otpauthUrl);
      await ok(o.protocol === "otpauth:" && o.type === "totp", "QR payload is a standard otpauth://totp/ URL");
      await ok(o.label === "IsokoHub:Platform Owner" && o.issuer === "IsokoHub" && r.data.issuer === "IsokoHub" && r.data.accountLabel === "Platform Owner", "label 'IsokoHub:Platform Owner', issuer 'IsokoHub' (no email in the label)", { label: o.label, issuer: o.issuer });
      await ok(o.algorithm === "SHA1" && o.digits === "6" && o.period === "30", "SHA1 / 6 digits / 30 seconds (what Google & Microsoft Authenticator support)", { algorithm: o.algorithm, digits: o.digits, period: o.period });
      await ok(o.secret === ownerKey.replace(/\s/g, "") && totp.base32Decode(o.secret).length === 20, "manual key = the QR secret (160-bit, base32)");
      if (decodeQr) {
        await ok(decodeQr(r.data.qrDataUrl) === r.data.otpauthUrl, "the QR image decodes (jsQR scanner) to exactly that otpauth URL");
      } else console.log("  - QR image decoding skipped (set PLATFORM_TEST_QR_TOOLS)");
    }
    let row = await prisma.user.findUnique({ where: { id: owner.id } });
    await ok(row.totp_secret_enc?.startsWith("v1.") && !row.totp_secret_enc.includes(ownerKey.replace(/ /g, "")) && row.totp_enabled_at === null, "secret stored encrypted (no plain key in the database), 2FA not yet on");
    r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket: setupTicket, code: "000000" } });
    await ok(r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID", "wrong first code → refused", r.data);
    r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket: setupTicket, code: await fresh(owner.id, ownerKey) } });
    await ok(r.status === 200 && r.data.token && r.data.destination === "/owner", "correct code → platform session, destination /owner", r.data?.destination);
    const recovery = r.data.recoveryCodes || [];
    remember(recovery);
    await ok(recovery.length === 10 && new Set(recovery).size === 10 && recovery.every((c) => /^[a-z2-9]{5}-[a-z2-9]{5}$/.test(c)), "10 distinct recovery codes (xxxxx-xxxxx) returned once", recovery.length);
    await ok(r.cache === "no-store", "confirm answer (with recovery codes) is Cache-Control: no-store", r.cache);
    let ownerSession = r.data.token;
    const rc = await prisma.recoveryCode.findMany({ where: { user_id: owner.id } });
    await ok(rc.length === 10 && rc.every((x) => /^[0-9a-f]{64}$/.test(x.code_hash) && !recovery.some((c) => x.code_hash.includes(c.replace("-", "")))), "only 64-char keyed hashes stored, never the codes");
    r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket: setupTicket, code: throwaway(ownerKey) } });
    await ok(r.status === 409, "the setup ticket can't enrol again (no second set of codes)", r.status);
    r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket: setupTicket } });
    await ok(r.status === 409, "a confirmed secret can't be replaced through setup", r.status);

    sec = "3."; // Platform session
    r = await api.call("GET", "/platform/auth/me", { token: ownerSession });
    await ok(r.status === 200 && r.data.isOwner && r.data.permissions.length === Object.keys(PERMISSIONS).length && r.data.recoveryCodesLeft === 10, `owner /me: isOwner, all ${Object.keys(PERMISSIONS).length} permissions, 10 recovery codes`, r.data);
    r = await api.call("GET", "/auth/me", { token: ownerSession });
    await ok(r.status === 401, "platform session refused by the shop API (/auth/me)", r.status);
    r = await api.call("GET", "/orders", { token: ownerSession });
    await ok(r.status === 401, "platform session refused by customer routes", r.status);
    r = await api.call("GET", "/vendor/profile", { token: ownerSession });
    await ok(r.status === 401, "platform session refused by vendor routes", r.status);

    sec = "4."; // Ordinary login, ordinary sessions and Google refuse platform accounts
    r = await api.call("GET", "/auth/me", { token: ordinaryToken(owner) });
    await ok(r.status === 401, "an existing ordinary session of the owner no longer works", r.status);
    r = await api.call("GET", "/auth/me", { token: ordinaryToken(admin) });
    await ok(r.status === 401, "an existing ordinary session of an admin no longer works", r.status);
    r = await api.call("POST", "/auth/me/password", { token: ordinaryToken(owner), body: { current_password: PW, new_password: "Changed-Pass-123" } });
    await ok(r.status === 401, "…so it can't change the password without 2FA", r.status);
    r = await api.call("POST", "/auth/login", { body: { email: owner.email, password: PW } });
    await ok(r.status === 403 && r.data?.code === "PLATFORM_ACCOUNT" && !r.data.token, "shop login, right password → 403 PLATFORM_ACCOUNT, no session", r.data);
    r = await api.call("POST", "/auth/login", { body: { email: owner.email, password: "wrong-password-1" } });
    await ok(r.status === 401 && r.data?.code === "INVALID_PASSWORD", "shop login, wrong password → ordinary 401 (reveals nothing)", r.data);
    r = await api.call("POST", "/auth/login", { body: { email: admin.email, password: PW } });
    await ok(r.status === 403 && r.data?.code === "PLATFORM_ACCOUNT", "shop login refuses admins too", r.data);
    const unexpectedEmail = mail("other-google");
    for (const [label, profile] of [
      ["owner's email (would link)", { googleId: `g-${RUN}-1`, email: owner.email, emailVerified: true, name: "x" }],
      ["admin's linked Google id", { googleId: admin.google_id, email: unexpectedEmail, emailVerified: true, name: "x" }],
    ]) {
      const res = await authService.signInWithGoogle(profile, "CUSTOMER").then((s) => ({ token: s.token }), (e) => ({ code: e.code }));
      await ok(res.code === "GOOGLE_NOT_ALLOWED" && !res.token, `Google sign-in refused: ${label}`, res);
    }
    row = await prisma.user.findUnique({ where: { id: owner.id } });
    await ok(row.google_id === null, "Google was NOT linked to the owner account");
    const unexpectedAccount = await prisma.user.findUnique({ where: { email: unexpectedEmail } });
    if (unexpectedAccount) trackUser(unexpectedAccount);
    await ok(!unexpectedAccount, "no new account was created on refusal");

    sec = "5."; // Suspension on every path
    r = await api.call("POST", "/auth/login", { body: { email: suspended.email, password: PW } });
    await ok(r.status === 403 && r.data?.code === "ACCOUNT_SUSPENDED", "suspended customer: shop login → 403", r.data);
    r = await api.call("GET", "/auth/me", { token: ordinaryToken(suspended) });
    await ok(r.status === 403 && r.data?.code === "ACCOUNT_SUSPENDED", "suspended customer: existing session → 403", r.data);
    r = await api.call("GET", "/vendors", { token: ordinaryToken(suspended) });
    await ok(r.status === 200, "suspended customer can still browse publicly as a visitor", r.status);
    const gs = await authService.signInWithGoogle({ googleId: `g-${RUN}-2`, email: suspended.email, emailVerified: true, name: "x" }, "CUSTOMER").then(() => "signed in", (e) => e.code);
    await ok(gs === "ACCOUNT_SUSPENDED", "suspended customer: Google → refused", gs);

    // Admin enrols, then gets suspended / revoked while signed in.
    sec = "5b."; // Admin enrolment: interrupted setup, expired ticket, bad input, QR-based enrolment
    // First attempt is abandoned after the QR code was shown (e.g. the tab was closed).
    r = await api.call("POST", "/platform/auth/login", { body: { email: admin.email, password: PW } });
    const abandoned = (await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket: r.data.ticket } })).data;
    remember(abandoned.manualKey, abandoned.otpauthUrl);
    await ok(parseOtpauth(abandoned.otpauthUrl).label === "IsokoHub:Platform Admin", "admin's label is 'IsokoHub:Platform Admin'");
    await ok((await prisma.user.findUnique({ where: { id: admin.id } })).totp_enabled_at === null, "showing the QR code did NOT turn 2FA on");
    // Second attempt: a new sign-in gives a new secret; the abandoned one is dead.
    r = await api.call("POST", "/platform/auth/login", { body: { email: admin.email, password: PW } });
    await ok(r.data?.step === "setup", "unfinished setup → next sign-in goes to setup again", r.data?.step);
    const adminTicket = r.data.ticket;
    const adminSetupRes = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket: adminTicket } });
    const adminSetup = adminSetupRes.data;
    remember(adminSetup.manualKey, adminSetup.otpauthUrl);
    await ok(adminSetup.manualKey !== abandoned.manualKey, "each setup creates a new, different secret");
    for (const [label, bad] of [["5 digits", "12345"], ["letters", "abcdef"], ["empty", ""]]) {
      r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket: adminTicket, code: bad } });
      await ok(r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID" && /30 seconds/.test(r.data.error), `malformed code (${label}) → 400 with a helpful message`, r.data);
    }
    r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket: adminTicket, code: throwaway(abandoned.manualKey) } });
    await ok(r.status === 400, "a code from the abandoned QR code is refused", r.status);
    r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket: expiredTicket(admin, "setup"), code: throwaway(adminSetup.manualKey) } });
    await ok(r.status === 401 && r.data?.code === "PLATFORM_TICKET_EXPIRED" && /10 minutes/.test(r.data.error), "expired setup ticket → 401 'sign in again'", r.data);
    r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket: "not-a-ticket" } });
    await ok(r.status === 401 && r.data?.code === "PLATFORM_TICKET_EXPIRED", "invalid ticket → 401", r.data);
    // Enrol exactly as a phone would: from the secret inside the QR image (or the URL if no decoder).
    const scanned = decodeQr ? decodeQr(adminSetup.qrDataUrl) : adminSetup.otpauthUrl;
    const scannedKey = parseOtpauth(scanned).secret;
    await ok(scannedKey === adminSetup.manualKey.replace(/\s/g, ""), `secret ${decodeQr ? "scanned from the QR image" : "read from the otpauth URL"} = the manual key`);
    // Phone clock 30 s behind: one step of drift is accepted (first code of this account).
    r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket: adminTicket, code: await atOffset(admin.id, scannedKey, -1) } });
    await ok(r.status === 200 && r.data.destination === "/admin", `admin enrols with a code from the ${decodeQr ? "scanned QR" : "QR secret"}, phone clock 30 s behind → destination /admin`, r.data?.destination);
    remember(r.data?.recoveryCodes);
    const adminSession = r.data.token;
    r = await api.call("GET", "/platform/auth/me", { token: adminSession });
    await ok(r.status === 200 && !r.data.isOwner && JSON.stringify(r.data.permissions) === JSON.stringify(["customers.view", "orders.view"]), "admin /me: not owner, only assigned permissions", r.data?.permissions);
    for (const [label, change, undo] of [
      ["account suspended", () => prisma.user.update({ where: { id: admin.id }, data: { suspended_at: new Date() } }), () => prisma.user.update({ where: { id: admin.id }, data: { suspended_at: null } })],
      ["admin record SUSPENDED", () => prisma.platformAdmin.update({ where: { user_id: admin.id }, data: { status: "SUSPENDED" } }), () => prisma.platformAdmin.update({ where: { user_id: admin.id }, data: { status: "ACTIVE" } })],
      ["admin record REVOKED", () => prisma.platformAdmin.update({ where: { user_id: admin.id }, data: { status: "REVOKED" } }), () => prisma.platformAdmin.update({ where: { user_id: admin.id }, data: { status: "ACTIVE" } })],
    ]) {
      await change();
      r = await api.call("GET", "/platform/auth/me", { token: adminSession });
      await ok(r.status === 403 && r.data?.code === "PLATFORM_ACCESS_DISABLED", `${label} → the live session stops on the next request`, r.data);
      await undo();
    }
    r = await api.call("GET", "/platform/auth/me", { token: adminSession });
    await ok(r.status === 200, "reinstated → works again", r.status);

    sec = "6."; // Permission, owner and step-up checks (server-side guards)
    const run = (mw, platform) => new Promise((resolve) => mw({ platform }, {}, (err) => resolve(err ? err.code || err.statusCode : "allowed")));
    const adminCtx = { id: admin.id, isOwner: false, permissions: ["customers.view", "orders.view"], mfaAt: Math.floor(Date.now() / 1000) };
    const ownerCtx = { id: owner.id, isOwner: true, permissions: [], mfaAt: Math.floor(Date.now() / 1000) - 3600 };
    await ok((await run(guard.requirePermission("orders.view"), adminCtx)) === "allowed", "admin with orders.view → allowed");
    await ok((await run(guard.requirePermission("payments.view"), adminCtx)) === "PLATFORM_FORBIDDEN", "admin without payments.view → forbidden");
    await ok((await run(guard.requirePermission("payments.view"), ownerCtx)) === "allowed", "owner → every permission");
    await ok((await run(guard.requireOwner, adminCtx)) === "PLATFORM_OWNER_ONLY", "requireOwner refuses an admin");
    await ok((await run(guard.requireOwner, ownerCtx)) === "allowed", "requireOwner allows the owner");
    await ok((await run(guard.requireStepUp(10), ownerCtx)) === "STEP_UP_REQUIRED", "2FA older than 10 min → STEP_UP_REQUIRED");
    await ok((await run(guard.requireStepUp(10), adminCtx)) === "allowed", "fresh 2FA → allowed");
    r = await api.call("POST", "/platform/auth/step-up", { token: ownerSession, body: { code: "123456" } });
    await ok(r.status === 400, "step-up with a wrong code → refused", r.status);
    r = await api.call("POST", "/platform/auth/step-up", { token: ownerSession, body: { code: await fresh(owner.id, ownerKey) } });
    await ok(r.status === 200 && jwt.decode(r.data.token).mfa >= Math.floor(Date.now() / 1000) - 5, "step-up with a fresh code → new session with a fresh 2FA time", r.data);
    if (r.data?.token) ownerSession = r.data.token;

    sec = "7."; // Sign-in with the authenticator: replay and lock-out
    // Replay protection is persistent (database) and per account: see also persistence.test.js.
    r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
    await ok(r.data.step === "verify", "enrolled owner → step 'verify'", r.data.step);
    const goodCode = await fresh(owner.id, ownerKey);
    r = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: r.data.ticket, code: goodCode } });
    await ok(r.status === 200 && r.data.destination === "/owner", "valid code → signed in, destination /owner", r.status);
    r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
    const verifyTicket = r.data.ticket;
    r = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: verifyTicket, code: goodCode } });
    await ok(r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID", "the same code again (replay) → refused", r.data);
    r = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: verifyTicket, code: totp.codeAt(totp.base32Decode(ownerKey), totp.currentStep() - 2) } });
    await ok(r.status === 400, "an expired code (60 seconds old) → refused", r.status);
    r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
    r = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: r.data.ticket, code: totp.codeAt(totp.base32Decode(ownerKey), lastStepOf(owner.id) - 1) } });
    await ok(r.status === 400, "a code older than the last accepted one is refused, even inside the drift window (monotonic, per account)", r.status);
    r = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: expiredTicket(owner, "verify"), code: throwaway(ownerKey) } });
    await ok(r.status === 401 && r.data?.code === "PLATFORM_TICKET_EXPIRED", "expired sign-in ticket → 401", r.data);
    // Lock-out on the admin: 5 wrong codes, then even a correct one is refused.
    r = await api.call("POST", "/platform/auth/login", { body: { email: admin.email, password: PW } });
    const lockTicket = r.data.ticket;
    for (let i = 0; i < 5; i++) await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: lockTicket, code: String(100000 + i) } });
    r = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: lockTicket, code: throwaway(adminSetup.manualKey) } });
    await ok(r.status === 429 && r.data?.code === "PLATFORM_CODE_LOCKED", "5 wrong codes → account's codes locked (even a right one)", r.data);

    sec = "8."; // Recovery codes: single use, audited
    r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
    const recTicket = r.data.ticket;
    r = await api.call("POST", "/platform/auth/recovery", { body: { ticket: recTicket, code: "aaaaa-bbbbb" } });
    await ok(r.status === 400 && r.data?.code === "PLATFORM_RECOVERY_INVALID", "unknown recovery code → refused", r.data);
    r = await api.call("POST", "/platform/auth/recovery", { body: { ticket: recTicket, code: recovery[0].toUpperCase().replace("-", " ") } });
    await ok(r.status === 200 && r.data.recoveryCodesLeft === 9, "valid code (any case/spacing) → signed in, 9 left", r.data);
    r = await api.call("POST", "/platform/auth/recovery", { body: { ticket: recTicket, code: recovery[0] } });
    await ok(r.status === 400, "the same code can't be used twice", r.status);
    const used = await prisma.auditLog.count({ where: { action: "platform.recovery_code.used", target_id: String(owner.id) } });
    const failedRc = await prisma.auditLog.count({ where: { action: "platform.recovery_code.failed", target_id: String(owner.id) } });
    await ok(used === 1 && failedRc === 2, "recovery-code use (1) and failed attempts (2) are in the audit log", { used, failedRc });

    sec = "9."; // Password reset never bypasses or resets 2FA
    const before = await prisma.user.findUnique({ where: { id: owner.id } });
    const mark = api.output.length;
    await api.call("POST", "/auth/forgot-password", { body: { email: owner.email } });
    let resetCode;
    for (let i = 0; i < 50 && !resetCode; i++) {
      resetCode = /password reset code is: (\d{6})/.exec(api.output.slice(mark))?.[1];
      if (!resetCode) await new Promise((res) => setTimeout(res, 100));
    }
    await ok(!!resetCode, "forgot-password still works for the owner (code emailed)");
    r = await api.call("POST", "/auth/reset-password/verify", { body: { email: owner.email, code: resetCode } });
    r = await api.call("POST", "/auth/reset-password", { body: { resetToken: r.data?.resetToken, password: "New-Owner-Pass-2" } });
    await ok(r.status === 200 && !r.data.token && r.data.signIn === "/admin/login", "reset returns NO session, points to /admin/login", r.data);
    const after = await prisma.user.findUnique({ where: { id: owner.id } });
    await ok(after.totp_secret_enc === before.totp_secret_enc && +after.totp_enabled_at === +before.totp_enabled_at, "2FA secret and enrolment unchanged by the reset");
    await ok((await prisma.recoveryCode.count({ where: { user_id: owner.id, used_at: null } })) === 9, "recovery codes unchanged by the reset (9 left)");
    r = await api.call("GET", "/platform/auth/me", { token: ownerSession });
    await ok(r.status === 401, "the reset ended existing platform sessions", r.status);
    r = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: verifyTicket, code: throwaway(ownerKey) } });
    await ok(r.status === 401 && r.data?.code === "PLATFORM_TICKET_EXPIRED", "a sign-in ticket from before the reset no longer works", r.data);
    r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: "New-Owner-Pass-2" } });
    await ok(r.data?.step === "verify" && !r.data.token, "new password → still asked for the 2FA code", r.data);

    sec = "10."; // New recovery codes (signed in + current authenticator code), then sign-out
    // (no restart needed: every request comes from its own address; the ticket above is still valid)
    r = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: r.data.ticket, code: await fresh(owner.id, ownerKey) } });
    const sess = r.data?.token;
    r = await api.call("GET", "/platform/auth/me", { token: sess });
    await ok(r.status === 200, "signed in again", r.status);
    r = await api.call("POST", "/platform/auth/recovery-codes", { body: { code: "123456" } });
    await ok(r.status === 401, "new codes without a session → 401", r.status);
    r = await api.call("POST", "/platform/auth/recovery-codes", { token: sess, body: { code: "000000" } });
    await ok(r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID", "new codes with a wrong authenticator code → refused", r.data);
    r = await api.call("POST", "/platform/auth/recovery-codes", { token: sess, body: { code: recovery[1] } });
    await ok(r.status === 400, "a recovery code can't stand in for the authenticator here", r.status);
    await ok((await prisma.recoveryCode.count({ where: { user_id: owner.id, used_at: null } })) === 9, "…and the refused attempts changed nothing (9 old codes still valid)");
    const regenCode = await fresh(owner.id, ownerKey);
    r = await api.call("POST", "/platform/auth/recovery-codes", { token: sess, body: { code: regenCode } });
    const freshCodes = r.data?.recoveryCodes || [];
    remember(freshCodes);
    await ok(r.status === 200 && freshCodes.length === 10 && new Set(freshCodes).size === 10 && !freshCodes.some((c) => recovery.includes(c)), "current code → 10 new, distinct codes, none reused", r.status);
    await ok(r.cache === "no-store", "new-codes answer is Cache-Control: no-store", r.cache);
    r = await api.call("POST", "/platform/auth/recovery-codes", { token: sess, body: { code: regenCode } });
    await ok(r.status === 400, "the same authenticator code can't create codes twice (replay)", r.status);
    {
      const rows = await prisma.recoveryCode.findMany({ where: { user_id: owner.id } });
      const expected = new Set(freshCodes.map((c) => totp.hashRecoveryCode(owner.id, c)));
      await ok(rows.length === 10 && rows.every((x) => x.used_at === null && expected.has(x.code_hash)), "database: exactly the 10 new hashes, the old set is gone");
    }
    r = await api.call("GET", "/platform/auth/me", { token: sess });
    await ok(r.data?.recoveryCodesLeft === 10, "/me shows 10 codes left", r.data?.recoveryCodesLeft);
    {
      const a = await prisma.auditLog.findFirst({ where: { action: "platform.recovery_codes.regenerated", target_id: String(owner.id) } });
      await ok(a && a.details?.new_codes === 10 && a.details?.unused_codes_invalidated === 9 && Object.keys(a.details).length === 2, "audited as platform.recovery_codes.regenerated (counts only)", a?.details);
    }
    r = await api.call("POST", "/platform/auth/login", { body: { email: owner.email, password: "New-Owner-Pass-2" } });
    const rt = r.data.ticket;
    r = await api.call("POST", "/platform/auth/recovery", { body: { ticket: rt, code: recovery[2] } });
    await ok(r.status === 400, "an old (previously unused) recovery code no longer works", r.status);
    r = await api.call("POST", "/platform/auth/recovery", { body: { ticket: rt, code: freshCodes[0] } });
    await ok(r.status === 200 && r.data.recoveryCodesLeft === 9, "a new code works once → 9 left", r.data?.recoveryCodesLeft);
    r = await api.call("POST", "/platform/auth/logout", { token: sess });
    await ok(r.status === 200, "sign out", r.status);
    r = await api.call("GET", "/platform/auth/me", { token: sess });
    await ok(r.status === 401, "after sign-out the session no longer works", r.status);

    sec = "11."; // Customers and vendors still work normally
    r = await api.call("POST", "/auth/login", { body: { email: customer.email, password: PW } });
    await ok(r.status === 200 && r.data.token, "customer shop login works", r.status);
    await ok((await api.call("GET", "/orders", { token: r.data.token })).status === 200, "customer can use customer routes");
    r = await api.call("POST", "/auth/login", { body: { email: vendor.email, password: PW } });
    await ok(r.status === 200 && r.data.token, "vendor shop login works", r.status);
    const vp = await api.call("GET", "/vendor/profile", { token: r.data.token });
    await ok(vp.status !== 401 && vp.status !== 403, "vendor can use vendor routes", vp.status);
    r = await api.call("POST", "/platform/auth/login", { body: { email: customer.email, password: PW } });
    await ok(r.status === 401, "customer still can't enter the portal", r.status);

    sec = "12."; // Rate limit on portal sign-in
    const ip = randomIp(); // one address for this check
    let last;
    for (let i = 0; i < 6; i++) last = await api.call("POST", "/platform/auth/login", { body: { email: mail("ratelimit"), password: "x-wrong-pass" }, ip });
    await ok(last.status === 429, "6th failed attempt for one email from one address → 429", last.status);

    sec = "13."; // Audit trail
    const actions = await prisma.auditLog.groupBy({ by: ["action"], where: { target_id: { in: testIds.map(String) } }, _count: true });
    const has = (a) => actions.some((x) => x.action === a);
    for (const a of ["platform.login.failed", "platform.login.refused", "platform.2fa.enrolled", "platform.2fa.failed", "platform.login.success", "platform.step_up", "platform.recovery_code.used", "platform.recovery_codes.regenerated", "platform.codes.locked", "platform.logout"]) {
      await ok(has(a), `audit has ${a}`);
    }
    {
      // No secret this run handled may appear anywhere in the audit rows it caused.
      const rows = await prisma.auditLog.findMany({ where: { OR: [{ target_id: { in: testIds.map(String) } }, { actor_id: { in: testIds } }] } });
      const text = JSON.stringify(rows).replace(/\s/g, "");
      const leaks = [...secretsSeen, PW, "New-Owner-Pass-2"].filter((s) => s.length >= 8 && text.includes(s.replace(/\s/g, "")));
      await ok(rows.length > 0 && secretsSeen.size >= 25 && leaks.length === 0, `audit rows (${rows.length}) contain no setup key, QR payload, recovery code or password (${secretsSeen.size} secrets checked)`, { leaks: leaks.length });
    }
});
