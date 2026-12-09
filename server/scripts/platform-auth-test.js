/**
 * Security test for Admin Portal sign-in and account isolation (Stage A).
 *
 *   PLATFORM_TEST_DATABASE_URL=<isolated test database URL> npm run test:platform
 *
 * SAFETY: it runs ONLY against the database given in PLATFORM_TEST_DATABASE_URL (for
 * example a Neon test branch) and refuses to start if that is the same host as the
 * DATABASE_URL in server/.env (the shared database). It never reads PLATFORM_SECRET_KEY
 * from .env: it uses a random key of its own.
 *
 * It starts its own API on a spare port (emails printed, nothing sent), creates throwaway
 * accounts (platformtest+...@example.test), including a temporary PLATFORM_OWNER, and
 * deletes them at the end. Audit-log rows it caused are kept (the log is append-only);
 * their actor becomes empty when the test account is deleted.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const here = path.dirname(fileURLToPath(import.meta.url));

// ── Isolation guard (before anything touches a database) ──
const TEST_URL = process.env.PLATFORM_TEST_DATABASE_URL;
if (!TEST_URL) {
  console.error("✗ Set PLATFORM_TEST_DATABASE_URL to an isolated test database (e.g. a Neon branch). Refusing to run.");
  process.exit(1);
}
const shared = dotenv.parse(fs.readFileSync(path.join(here, "../.env")));
const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace("-pooler", "");
  } catch {
    return "";
  }
};
const testHost = hostOf(TEST_URL);
if (!testHost || testHost === hostOf(shared.DATABASE_URL) || testHost === hostOf(shared.DIRECT_URL)) {
  console.error(`✗ PLATFORM_TEST_DATABASE_URL points at the shared database (${testHost}). Refusing to run.`);
  process.exit(1);
}
// Everything below (this process and the API it starts) uses only the test database.
Object.assign(process.env, {
  ...shared,
  DATABASE_URL: TEST_URL,
  DIRECT_URL: TEST_URL,
  PLATFORM_SECRET_KEY: crypto.randomBytes(32).toString("base64url"),
  BREVO_API_KEY: "",
  BREVO_SENDER_EMAIL: "",
  GOOGLE_CLIENT_ID: "",
  GOOGLE_CLIENT_SECRET: "",
});

const { PrismaClient } = await import("@prisma/client");
const bcrypt = (await import("bcryptjs")).default;
const jwt = (await import("jsonwebtoken")).default;
const totp = await import("../src/platform/totp.js");
const guard = await import("../src/platform/guard.js");
const authService = await import("../src/services/authService.js");

const prisma = new PrismaClient({ datasourceUrl: TEST_URL, log: [] });
const [{ db }] = await prisma.$queryRawUnsafe("select current_database() as db");
console.log(`Test database: ${testHost} / ${db}`);

let passed = 0;
let failed = 0;
// Failure details never print secrets: setup keys, QR payloads, tokens, tickets, codes.
const SECRET_FIELDS = new Set(["qrDataUrl", "otpauthUrl", "manualKey", "recoveryCodes", "token", "ticket", "resetToken"]);
const redact = (v) => JSON.stringify(v, (k, x) => (SECRET_FIELDS.has(k) ? "[redacted]" : x));
function check(ok, label, detail) {
  if (ok) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ ${label}${detail !== undefined ? `\n      got: ${String(redact(detail)).slice(0, 300)}` : ""}`);
  }
}
/** Every secret value this run handles, to prove none of it reaches the audit log. */
const secretsSeen = new Set();
const remember = (...values) => values.flat().forEach((v) => v && secretsSeen.add(String(v).replace(/\s/g, "")));

// ── API on a spare port ──
const PORT = 3990 + Math.floor(Math.random() * 9);
const out = { text: "" };
// All requests come from one IP, so the per-IP sign-in limits would trip after a few
// sections: the API is restarted (fresh in-memory limits) between groups of checks.
let child;
async function startApi() {
  if (child) {
    const gone = new Promise((r) => child.once("exit", r));
    child.kill();
    await gone;
  }
  const mark = out.text.length;
  child = spawn(process.execPath, [path.join(here, "../src/index.js")], { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => (out.text += d));
  child.stderr.on("data", (d) => (out.text += d));
  for (let i = 0; i < 150 && !out.text.slice(mark).includes("Server running"); i++) await new Promise((r) => setTimeout(r, 100));
  if (!out.text.slice(mark).includes("Server running")) {
    console.error(out.text.slice(mark));
    process.exit(1);
  }
}
await startApi();
const BASE = `http://localhost:${PORT}/api/v1`;
async function call(method, route, { body, token } = {}) {
  const headers = {};
  if (body) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + route, { method, headers, body: body && JSON.stringify(body) });
  return { status: res.status, cache: res.headers.get("cache-control"), data: await res.json().catch(() => null) };
}

// Optional: decode the QR image the way a phone scanner would. Point PLATFORM_TEST_QR_TOOLS at a
// folder (outside the project) holding the jsqr and pngjs packages; without it, those checks are skipped.
let decodeQr = null;
if (process.env.PLATFORM_TEST_QR_TOOLS) {
  const { createRequire } = await import("node:module");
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

// ── Throwaway accounts ──
const RUN = Date.now().toString(36);
const mail = (n) => `platformtest+${RUN}-${n}@example.test`;
const PW = "Platform-Test-Pass-1";
const hash = await bcrypt.hash(PW, 12);
const now = new Date();

await prisma.user.deleteMany({ where: { email: { startsWith: "platformtest+" } } }); // leftovers of a crashed run
const otherOwner = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" } });
if (otherOwner) {
  console.error("✗ The test database already has a platform owner that isn't a test account. Refusing to continue.");
  process.exit(1);
}
const mk = (n, data) => prisma.user.create({ data: { name: `Test ${n}`, email: mail(n), password_hash: hash, email_verified_at: now, role: "CUSTOMER", ...data } });
const owner = await mk("owner", { role: "PLATFORM_OWNER" });
const admin = await mk("admin", { role: "PLATFORM_ADMIN", google_id: `test-google-${RUN}` });
await prisma.platformAdmin.create({ data: { user_id: admin.id, permissions: ["customers.view", "orders.view"] } });
const adminSusp = await mk("admin-suspended", { role: "PLATFORM_ADMIN" });
await prisma.platformAdmin.create({ data: { user_id: adminSusp.id, permissions: ["orders.view"], status: "SUSPENDED" } });
const adminRev = await mk("admin-revoked", { role: "PLATFORM_ADMIN" });
await prisma.platformAdmin.create({ data: { user_id: adminRev.id, permissions: ["orders.view"], status: "REVOKED" } });
const customer = await mk("customer");
const vendor = await mk("vendor", { role: "VENDOR" });
const suspended = await mk("customer-suspended", { suspended_at: now, suspended_reason: "test" });
const testIds = [owner, admin, adminSusp, adminRev, customer, vendor, suspended].map((u) => u.id);

/** An ordinary shop session token, as /auth/login would have issued before Stage A. */
const ordinaryToken = (u) => jwt.sign({ id: u.id, role: u.role, tv: u.token_version }, process.env.JWT_SECRET, { expiresIn: "7d" });
/** A valid code for a 30-second step this test has not used yet for that key (waits if both are used). */
const usedByTest = new Map(); // manualKey -> Set(step)
async function freshCode(manualKey) {
  if (!usedByTest.has(manualKey)) usedByTest.set(manualKey, new Set());
  const used = usedByTest.get(manualKey);
  for (;;) {
    const now = totp.currentStep();
    const step = [now, now + 1].find((x) => !used.has(x));
    if (step !== undefined) {
      used.add(step);
      return totp.codeAt(totp.base32Decode(manualKey), step);
    }
    await new Promise((r) => setTimeout(r, (30 - (Math.floor(Date.now() / 1000) % 30) + 1) * 1000));
  }
}
/** The code for (current step + offset), e.g. -1 = a phone clock 30 s behind, -2 = a code 60 s old. */
async function codeAtOffset(manualKey, offset) {
  if (!usedByTest.has(manualKey)) usedByTest.set(manualKey, new Set());
  const used = usedByTest.get(manualKey);
  for (;;) {
    const step = totp.currentStep() + offset;
    if (!used.has(step)) {
      used.add(step);
      return totp.codeAt(totp.base32Decode(manualKey), step);
    }
    await new Promise((r) => setTimeout(r, (30 - (Math.floor(Date.now() / 1000) % 30) + 1) * 1000));
  }
}
/** A sign-in ticket that expired a minute ago, signed exactly like a real one. */
const expiredTicket = (u, step) =>
  jwt.sign({ typ: "platform_mfa", id: u.id, tv: u.token_version, step, exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET, { issuer: "isokohub-platform" });
const GENERIC = "PLATFORM_LOGIN_FAILED";

try {
  console.log("\n1. Only platform accounts can start a portal sign-in (same answer for everyone else)");
  for (const [label, email, pw] of [["unknown email", mail("nobody"), PW], ["customer", customer.email, PW], ["vendor", vendor.email, PW], ["owner, wrong password", owner.email, "wrong-password-1"]]) {
    const r = await call("POST", "/platform/auth/login", { body: { email, password: pw } });
    check(r.status === 401 && r.data?.code === GENERIC, `${label} → 401 generic`, r);
  }
  for (const [label, u] of [["suspended admin", adminSusp], ["revoked admin", adminRev]]) {
    const r = await call("POST", "/platform/auth/login", { body: { email: u.email, password: PW } });
    check(r.status === 403 && r.data?.code === "PLATFORM_ACCESS_DISABLED", `${label} → 403 access disabled`, r);
  }

  console.log("\n2. First sign-in: restricted two-factor enrolment");
  let r = await call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
  check(r.status === 200 && r.data.step === "setup" && r.data.ticket && !r.data.token, "owner without 2FA → step 'setup', a ticket and NO session", r.data);
  const setupTicket = r.data.ticket;
  r = await call("GET", "/platform/auth/me", { token: setupTicket });
  check(r.status === 401, "the setup ticket can't open protected platform APIs", r.status);
  r = await call("GET", "/auth/me", { token: setupTicket });
  check(r.status === 401, "the setup ticket can't open the shop API either", r.status);
  r = await call("POST", "/platform/auth/2fa/setup", { body: { ticket: setupTicket } });
  check(r.status === 200 && r.data.qrDataUrl?.startsWith("data:image/png;base64,") && r.data.manualKey, "setup returns a QR code (qrcode package) and a manual key", Object.keys(r.data || {}));
  check(r.cache === "no-store", "setup answer is Cache-Control: no-store", r.cache);
  const ownerKey = r.data.manualKey;
  remember(ownerKey, r.data.otpauthUrl);
  {
    const o = parseOtpauth(r.data.otpauthUrl);
    check(o.protocol === "otpauth:" && o.type === "totp", "QR payload is a standard otpauth://totp/ URL");
    check(o.label === "IsokoHub:Platform Owner" && o.issuer === "IsokoHub" && r.data.issuer === "IsokoHub" && r.data.accountLabel === "Platform Owner", "label 'IsokoHub:Platform Owner', issuer 'IsokoHub' (no email in the label)", { label: o.label, issuer: o.issuer });
    check(o.algorithm === "SHA1" && o.digits === "6" && o.period === "30", "SHA1 / 6 digits / 30 seconds (what Google & Microsoft Authenticator support)", { algorithm: o.algorithm, digits: o.digits, period: o.period });
    check(o.secret === ownerKey.replace(/\s/g, "") && totp.base32Decode(o.secret).length === 20, "manual key = the QR secret (160-bit, base32)");
    if (decodeQr) {
      check(decodeQr(r.data.qrDataUrl) === r.data.otpauthUrl, "the QR image decodes (jsQR scanner) to exactly that otpauth URL");
    } else console.log("  - QR image decoding skipped (set PLATFORM_TEST_QR_TOOLS)");
  }
  let row = await prisma.user.findUnique({ where: { id: owner.id } });
  check(row.totp_secret_enc?.startsWith("v1.") && !row.totp_secret_enc.includes(ownerKey.replace(/ /g, "")) && row.totp_enabled_at === null, "secret stored encrypted (no plain key in the database), 2FA not yet on");
  r = await call("POST", "/platform/auth/2fa/confirm", { body: { ticket: setupTicket, code: "000000" } });
  check(r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID", "wrong first code → refused", r.data);
  r = await call("POST", "/platform/auth/2fa/confirm", { body: { ticket: setupTicket, code: await freshCode(ownerKey) } });
  check(r.status === 200 && r.data.token && r.data.destination === "/owner", "correct code → platform session, destination /owner", r.data?.destination);
  const recovery = r.data.recoveryCodes || [];
  remember(recovery);
  check(recovery.length === 10 && new Set(recovery).size === 10 && recovery.every((c) => /^[a-z2-9]{5}-[a-z2-9]{5}$/.test(c)), "10 distinct recovery codes (xxxxx-xxxxx) returned once", recovery.length);
  check(r.cache === "no-store", "confirm answer (with recovery codes) is Cache-Control: no-store", r.cache);
  let ownerSession = r.data.token;
  const rc = await prisma.recoveryCode.findMany({ where: { user_id: owner.id } });
  check(rc.length === 10 && rc.every((x) => /^[0-9a-f]{64}$/.test(x.code_hash) && !recovery.some((c) => x.code_hash.includes(c.replace("-", "")))), "only 64-char keyed hashes stored, never the codes");
  r = await call("POST", "/platform/auth/2fa/confirm", { body: { ticket: setupTicket, code: await freshCode(ownerKey) } });
  check(r.status === 409, "the setup ticket can't enrol again (no second set of codes)", r.status);
  r = await call("POST", "/platform/auth/2fa/setup", { body: { ticket: setupTicket } });
  check(r.status === 409, "a confirmed secret can't be replaced through setup", r.status);

  console.log("\n3. Platform session");
  r = await call("GET", "/platform/auth/me", { token: ownerSession });
  check(r.status === 200 && r.data.isOwner && r.data.permissions.length === 11 && r.data.recoveryCodesLeft === 10, "owner /me: isOwner, all 11 permissions, 10 recovery codes", r.data);
  r = await call("GET", "/auth/me", { token: ownerSession });
  check(r.status === 401, "platform session refused by the shop API (/auth/me)", r.status);
  r = await call("GET", "/orders", { token: ownerSession });
  check(r.status === 401, "platform session refused by customer routes", r.status);
  r = await call("GET", "/vendor/profile", { token: ownerSession });
  check(r.status === 401, "platform session refused by vendor routes", r.status);

  console.log("\n4. Ordinary login, ordinary sessions and Google refuse platform accounts");
  r = await call("GET", "/auth/me", { token: ordinaryToken(owner) });
  check(r.status === 401, "an existing ordinary session of the owner no longer works", r.status);
  r = await call("GET", "/auth/me", { token: ordinaryToken(admin) });
  check(r.status === 401, "an existing ordinary session of an admin no longer works", r.status);
  r = await call("POST", "/auth/me/password", { token: ordinaryToken(owner), body: { current_password: PW, new_password: "Changed-Pass-123" } });
  check(r.status === 401, "…so it can't change the password without 2FA", r.status);
  r = await call("POST", "/auth/login", { body: { email: owner.email, password: PW } });
  check(r.status === 403 && r.data?.code === "PLATFORM_ACCOUNT" && !r.data.token, "shop login, right password → 403 PLATFORM_ACCOUNT, no session", r.data);
  r = await call("POST", "/auth/login", { body: { email: owner.email, password: "wrong-password-1" } });
  check(r.status === 401 && r.data?.code === "INVALID_PASSWORD", "shop login, wrong password → ordinary 401 (reveals nothing)", r.data);
  r = await call("POST", "/auth/login", { body: { email: admin.email, password: PW } });
  check(r.status === 403 && r.data?.code === "PLATFORM_ACCOUNT", "shop login refuses admins too", r.data);
  for (const [label, profile] of [
    ["owner's email (would link)", { googleId: `g-${RUN}-1`, email: owner.email, emailVerified: true, name: "x" }],
    ["admin's linked Google id", { googleId: admin.google_id, email: `other-${RUN}@example.test`, emailVerified: true, name: "x" }],
  ]) {
    const res = await authService.signInWithGoogle(profile, "CUSTOMER").then((s) => ({ token: s.token }), (e) => ({ code: e.code }));
    check(res.code === "GOOGLE_NOT_ALLOWED" && !res.token, `Google sign-in refused: ${label}`, res);
  }
  row = await prisma.user.findUnique({ where: { id: owner.id } });
  check(row.google_id === null, "Google was NOT linked to the owner account");
  check(!(await prisma.user.findUnique({ where: { email: `other-${RUN}@example.test` } })), "no new account was created on refusal");

  console.log("\n5. Suspension on every path");
  r = await call("POST", "/auth/login", { body: { email: suspended.email, password: PW } });
  check(r.status === 403 && r.data?.code === "ACCOUNT_SUSPENDED", "suspended customer: shop login → 403", r.data);
  r = await call("GET", "/auth/me", { token: ordinaryToken(suspended) });
  check(r.status === 403 && r.data?.code === "ACCOUNT_SUSPENDED", "suspended customer: existing session → 403", r.data);
  r = await call("GET", "/vendors", { token: ordinaryToken(suspended) });
  check(r.status === 200, "suspended customer can still browse publicly as a visitor", r.status);
  const gs = await authService.signInWithGoogle({ googleId: `g-${RUN}-2`, email: suspended.email, emailVerified: true, name: "x" }, "CUSTOMER").then(() => "signed in", (e) => e.code);
  check(gs === "ACCOUNT_SUSPENDED", "suspended customer: Google → refused", gs);

  // Admin enrols, then gets suspended / revoked while signed in.
  console.log("\n5b. Admin enrolment: interrupted setup, expired ticket, bad input, QR-based enrolment");
  // First attempt is abandoned after the QR code was shown (e.g. the tab was closed).
  r = await call("POST", "/platform/auth/login", { body: { email: admin.email, password: PW } });
  const abandoned = (await call("POST", "/platform/auth/2fa/setup", { body: { ticket: r.data.ticket } })).data;
  remember(abandoned.manualKey, abandoned.otpauthUrl);
  check(parseOtpauth(abandoned.otpauthUrl).label === "IsokoHub:Platform Admin", "admin's label is 'IsokoHub:Platform Admin'");
  check((await prisma.user.findUnique({ where: { id: admin.id } })).totp_enabled_at === null, "showing the QR code did NOT turn 2FA on");
  // Second attempt: a new sign-in gives a new secret; the abandoned one is dead.
  r = await call("POST", "/platform/auth/login", { body: { email: admin.email, password: PW } });
  check(r.data?.step === "setup", "unfinished setup → next sign-in goes to setup again", r.data?.step);
  const adminTicket = r.data.ticket;
  const adminSetupRes = await call("POST", "/platform/auth/2fa/setup", { body: { ticket: adminTicket } });
  const adminSetup = adminSetupRes.data;
  remember(adminSetup.manualKey, adminSetup.otpauthUrl);
  check(adminSetup.manualKey !== abandoned.manualKey, "each setup creates a new, different secret");
  for (const [label, bad] of [["5 digits", "12345"], ["letters", "abcdef"], ["empty", ""]]) {
    r = await call("POST", "/platform/auth/2fa/confirm", { body: { ticket: adminTicket, code: bad } });
    check(r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID" && /30 seconds/.test(r.data.error), `malformed code (${label}) → 400 with a helpful message`, r.data);
  }
  r = await call("POST", "/platform/auth/2fa/confirm", { body: { ticket: adminTicket, code: await freshCode(abandoned.manualKey) } });
  check(r.status === 400, "a code from the abandoned QR code is refused", r.status);
  r = await call("POST", "/platform/auth/2fa/confirm", { body: { ticket: expiredTicket(admin, "setup"), code: await freshCode(adminSetup.manualKey) } });
  check(r.status === 401 && r.data?.code === "PLATFORM_TICKET_EXPIRED" && /10 minutes/.test(r.data.error), "expired setup ticket → 401 'sign in again'", r.data);
  r = await call("POST", "/platform/auth/2fa/setup", { body: { ticket: "not-a-ticket" } });
  check(r.status === 401 && r.data?.code === "PLATFORM_TICKET_EXPIRED", "invalid ticket → 401", r.data);
  // Enrol exactly as a phone would: from the secret inside the QR image (or the URL if no decoder).
  const scanned = decodeQr ? decodeQr(adminSetup.qrDataUrl) : adminSetup.otpauthUrl;
  const scannedKey = parseOtpauth(scanned).secret;
  check(scannedKey === adminSetup.manualKey.replace(/\s/g, ""), `secret ${decodeQr ? "scanned from the QR image" : "read from the otpauth URL"} = the manual key`);
  usedByTest.set(scannedKey, usedByTest.get(adminSetup.manualKey) || new Set());
  r = await call("POST", "/platform/auth/2fa/confirm", { body: { ticket: adminTicket, code: await freshCode(scannedKey) } });
  check(r.status === 200 && r.data.destination === "/admin", `admin enrols with a code from the ${decodeQr ? "scanned QR" : "QR secret"} → destination /admin`, r.data?.destination);
  remember(r.data?.recoveryCodes);
  const adminSession = r.data.token;
  r = await call("GET", "/platform/auth/me", { token: adminSession });
  check(r.status === 200 && !r.data.isOwner && JSON.stringify(r.data.permissions) === JSON.stringify(["customers.view", "orders.view"]), "admin /me: not owner, only assigned permissions", r.data?.permissions);
  for (const [label, change, undo] of [
    ["account suspended", () => prisma.user.update({ where: { id: admin.id }, data: { suspended_at: new Date() } }), () => prisma.user.update({ where: { id: admin.id }, data: { suspended_at: null } })],
    ["admin record SUSPENDED", () => prisma.platformAdmin.update({ where: { user_id: admin.id }, data: { status: "SUSPENDED" } }), () => prisma.platformAdmin.update({ where: { user_id: admin.id }, data: { status: "ACTIVE" } })],
    ["admin record REVOKED", () => prisma.platformAdmin.update({ where: { user_id: admin.id }, data: { status: "REVOKED" } }), () => prisma.platformAdmin.update({ where: { user_id: admin.id }, data: { status: "ACTIVE" } })],
  ]) {
    await change();
    r = await call("GET", "/platform/auth/me", { token: adminSession });
    check(r.status === 403 && r.data?.code === "PLATFORM_ACCESS_DISABLED", `${label} → the live session stops on the next request`, r.data);
    await undo();
  }
  r = await call("GET", "/platform/auth/me", { token: adminSession });
  check(r.status === 200, "reinstated → works again", r.status);

  console.log("\n6. Permission, owner and step-up checks (server-side guards)");
  const run = (mw, platform) => new Promise((resolve) => mw({ platform }, {}, (err) => resolve(err ? err.code || err.statusCode : "allowed")));
  const adminCtx = { id: admin.id, isOwner: false, permissions: ["customers.view", "orders.view"], mfaAt: Math.floor(Date.now() / 1000) };
  const ownerCtx = { id: owner.id, isOwner: true, permissions: [], mfaAt: Math.floor(Date.now() / 1000) - 3600 };
  check((await run(guard.requirePermission("orders.view"), adminCtx)) === "allowed", "admin with orders.view → allowed");
  check((await run(guard.requirePermission("payments.view"), adminCtx)) === "PLATFORM_FORBIDDEN", "admin without payments.view → forbidden");
  check((await run(guard.requirePermission("payments.view"), ownerCtx)) === "allowed", "owner → every permission");
  check((await run(guard.requireOwner, adminCtx)) === "PLATFORM_OWNER_ONLY", "requireOwner refuses an admin");
  check((await run(guard.requireOwner, ownerCtx)) === "allowed", "requireOwner allows the owner");
  check((await run(guard.requireStepUp(10), ownerCtx)) === "STEP_UP_REQUIRED", "2FA older than 10 min → STEP_UP_REQUIRED");
  check((await run(guard.requireStepUp(10), adminCtx)) === "allowed", "fresh 2FA → allowed");
  r = await call("POST", "/platform/auth/step-up", { token: ownerSession, body: { code: "123456" } });
  check(r.status === 400, "step-up with a wrong code → refused", r.status);
  r = await call("POST", "/platform/auth/step-up", { token: ownerSession, body: { code: await freshCode(ownerKey) } });
  check(r.status === 200 && jwt.decode(r.data.token).mfa >= Math.floor(Date.now() / 1000) - 5, "step-up with a fresh code → new session with a fresh 2FA time", r.data);
  if (r.data?.token) ownerSession = r.data.token;

  console.log("\n7. Sign-in with the authenticator: replay and lock-out");
  await startApi(); // fresh per-IP limits (also a fresh in-memory replay list, so replay is tested within this run)
  r = await call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
  check(r.data.step === "verify", "enrolled owner → step 'verify'", r.data.step);
  const goodCode = await freshCode(ownerKey);
  r = await call("POST", "/platform/auth/2fa/verify", { body: { ticket: r.data.ticket, code: goodCode } });
  check(r.status === 200 && r.data.destination === "/owner", "valid code → signed in, destination /owner", r.status);
  r = await call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
  const verifyTicket = r.data.ticket;
  r = await call("POST", "/platform/auth/2fa/verify", { body: { ticket: verifyTicket, code: goodCode } });
  check(r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID", "the same code again (replay) → refused", r.data);
  r = await call("POST", "/platform/auth/2fa/verify", { body: { ticket: verifyTicket, code: await codeAtOffset(ownerKey, -2) } });
  check(r.status === 400, "an expired code (60 seconds old) → refused", r.status);
  r = await call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
  r = await call("POST", "/platform/auth/2fa/verify", { body: { ticket: r.data.ticket, code: await codeAtOffset(ownerKey, -1) } });
  check(r.status === 200, "a phone clock up to 30 s off still works (one step of drift allowed)", r.status);
  r = await call("POST", "/platform/auth/2fa/verify", { body: { ticket: expiredTicket(owner, "verify"), code: await freshCode(ownerKey) } });
  check(r.status === 401 && r.data?.code === "PLATFORM_TICKET_EXPIRED", "expired sign-in ticket → 401", r.data);
  // Lock-out on the admin: 5 wrong codes, then even a correct one is refused.
  r = await call("POST", "/platform/auth/login", { body: { email: admin.email, password: PW } });
  const lockTicket = r.data.ticket;
  for (let i = 0; i < 5; i++) await call("POST", "/platform/auth/2fa/verify", { body: { ticket: lockTicket, code: String(100000 + i) } });
  r = await call("POST", "/platform/auth/2fa/verify", { body: { ticket: lockTicket, code: await freshCode(adminSetup.manualKey) } });
  check(r.status === 429 && r.data?.code === "PLATFORM_CODE_LOCKED", "5 wrong codes → account's codes locked (even a right one)", r.data);

  console.log("\n8. Recovery codes: single use, audited");
  r = await call("POST", "/platform/auth/login", { body: { email: owner.email, password: PW } });
  const recTicket = r.data.ticket;
  r = await call("POST", "/platform/auth/recovery", { body: { ticket: recTicket, code: "aaaaa-bbbbb" } });
  check(r.status === 400 && r.data?.code === "PLATFORM_RECOVERY_INVALID", "unknown recovery code → refused", r.data);
  r = await call("POST", "/platform/auth/recovery", { body: { ticket: recTicket, code: recovery[0].toUpperCase().replace("-", " ") } });
  check(r.status === 200 && r.data.recoveryCodesLeft === 9, "valid code (any case/spacing) → signed in, 9 left", r.data);
  r = await call("POST", "/platform/auth/recovery", { body: { ticket: recTicket, code: recovery[0] } });
  check(r.status === 400, "the same code can't be used twice", r.status);
  const used = await prisma.auditLog.count({ where: { action: "platform.recovery_code.used", target_id: String(owner.id) } });
  const failedRc = await prisma.auditLog.count({ where: { action: "platform.recovery_code.failed", target_id: String(owner.id) } });
  check(used === 1 && failedRc === 2, "recovery-code use (1) and failed attempts (2) are in the audit log", { used, failedRc });

  console.log("\n9. Password reset never bypasses or resets 2FA");
  const before = await prisma.user.findUnique({ where: { id: owner.id } });
  const mark = out.text.length;
  await call("POST", "/auth/forgot-password", { body: { email: owner.email } });
  let resetCode;
  for (let i = 0; i < 50 && !resetCode; i++) {
    resetCode = /password reset code is: (\d{6})/.exec(out.text.slice(mark))?.[1];
    if (!resetCode) await new Promise((res) => setTimeout(res, 100));
  }
  check(!!resetCode, "forgot-password still works for the owner (code emailed)");
  r = await call("POST", "/auth/reset-password/verify", { body: { email: owner.email, code: resetCode } });
  r = await call("POST", "/auth/reset-password", { body: { resetToken: r.data?.resetToken, password: "New-Owner-Pass-2" } });
  check(r.status === 200 && !r.data.token && r.data.signIn === "/admin/login", "reset returns NO session, points to /admin/login", r.data);
  const after = await prisma.user.findUnique({ where: { id: owner.id } });
  check(after.totp_secret_enc === before.totp_secret_enc && +after.totp_enabled_at === +before.totp_enabled_at, "2FA secret and enrolment unchanged by the reset");
  check((await prisma.recoveryCode.count({ where: { user_id: owner.id, used_at: null } })) === 9, "recovery codes unchanged by the reset (9 left)");
  r = await call("GET", "/platform/auth/me", { token: ownerSession });
  check(r.status === 401, "the reset ended existing platform sessions", r.status);
  r = await call("POST", "/platform/auth/2fa/verify", { body: { ticket: verifyTicket, code: await freshCode(ownerKey) } });
  check(r.status === 401 && r.data?.code === "PLATFORM_TICKET_EXPIRED", "a sign-in ticket from before the reset no longer works", r.data);
  r = await call("POST", "/platform/auth/login", { body: { email: owner.email, password: "New-Owner-Pass-2" } });
  check(r.data?.step === "verify" && !r.data.token, "new password → still asked for the 2FA code", r.data);

  console.log("\n10. New recovery codes (signed in + current authenticator code), then sign-out");
  await startApi(); // fresh per-IP limits; the ticket above is still valid (it isn't kept in memory)
  r = await call("POST", "/platform/auth/2fa/verify", { body: { ticket: r.data.ticket, code: await freshCode(ownerKey) } });
  const sess = r.data?.token;
  r = await call("GET", "/platform/auth/me", { token: sess });
  check(r.status === 200, "signed in again", r.status);
  r = await call("POST", "/platform/auth/recovery-codes", { body: { code: "123456" } });
  check(r.status === 401, "new codes without a session → 401", r.status);
  r = await call("POST", "/platform/auth/recovery-codes", { token: sess, body: { code: "000000" } });
  check(r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID", "new codes with a wrong authenticator code → refused", r.data);
  r = await call("POST", "/platform/auth/recovery-codes", { token: sess, body: { code: recovery[1] } });
  check(r.status === 400, "a recovery code can't stand in for the authenticator here", r.status);
  check((await prisma.recoveryCode.count({ where: { user_id: owner.id, used_at: null } })) === 9, "…and the refused attempts changed nothing (9 old codes still valid)");
  const regenCode = await freshCode(ownerKey);
  r = await call("POST", "/platform/auth/recovery-codes", { token: sess, body: { code: regenCode } });
  const fresh = r.data?.recoveryCodes || [];
  remember(fresh);
  check(r.status === 200 && fresh.length === 10 && new Set(fresh).size === 10 && !fresh.some((c) => recovery.includes(c)), "current code → 10 new, distinct codes, none reused", r.status);
  check(r.cache === "no-store", "new-codes answer is Cache-Control: no-store", r.cache);
  r = await call("POST", "/platform/auth/recovery-codes", { token: sess, body: { code: regenCode } });
  check(r.status === 400, "the same authenticator code can't create codes twice (replay)", r.status);
  {
    const rows = await prisma.recoveryCode.findMany({ where: { user_id: owner.id } });
    const expected = new Set(fresh.map((c) => totp.hashRecoveryCode(owner.id, c)));
    check(rows.length === 10 && rows.every((x) => x.used_at === null && expected.has(x.code_hash)), "database: exactly the 10 new hashes, the old set is gone");
  }
  r = await call("GET", "/platform/auth/me", { token: sess });
  check(r.data?.recoveryCodesLeft === 10, "/me shows 10 codes left", r.data?.recoveryCodesLeft);
  {
    const a = await prisma.auditLog.findFirst({ where: { action: "platform.recovery_codes.regenerated", target_id: String(owner.id) } });
    check(a && a.details?.new_codes === 10 && a.details?.unused_codes_invalidated === 9 && Object.keys(a.details).length === 2, "audited as platform.recovery_codes.regenerated (counts only)", a?.details);
  }
  r = await call("POST", "/platform/auth/login", { body: { email: owner.email, password: "New-Owner-Pass-2" } });
  const rt = r.data.ticket;
  r = await call("POST", "/platform/auth/recovery", { body: { ticket: rt, code: recovery[2] } });
  check(r.status === 400, "an old (previously unused) recovery code no longer works", r.status);
  r = await call("POST", "/platform/auth/recovery", { body: { ticket: rt, code: fresh[0] } });
  check(r.status === 200 && r.data.recoveryCodesLeft === 9, "a new code works once → 9 left", r.data?.recoveryCodesLeft);
  r = await call("POST", "/platform/auth/logout", { token: sess });
  check(r.status === 200, "sign out", r.status);
  r = await call("GET", "/platform/auth/me", { token: sess });
  check(r.status === 401, "after sign-out the session no longer works", r.status);

  console.log("\n11. Customers and vendors still work normally");
  r = await call("POST", "/auth/login", { body: { email: customer.email, password: PW } });
  check(r.status === 200 && r.data.token, "customer shop login works", r.status);
  check((await call("GET", "/orders", { token: r.data.token })).status === 200, "customer can use customer routes");
  r = await call("POST", "/auth/login", { body: { email: vendor.email, password: PW } });
  check(r.status === 200 && r.data.token, "vendor shop login works", r.status);
  const vp = await call("GET", "/vendor/profile", { token: r.data.token });
  check(vp.status !== 401 && vp.status !== 403, "vendor can use vendor routes", vp.status);
  r = await call("POST", "/platform/auth/login", { body: { email: customer.email, password: PW } });
  check(r.status === 401, "customer still can't enter the portal", r.status);

  console.log("\n12. Rate limit on portal sign-in");
  await startApi();
  let last;
  for (let i = 0; i < 6; i++) last = await call("POST", "/platform/auth/login", { body: { email: mail("ratelimit"), password: "x-wrong-pass" } });
  check(last.status === 429, "6th failed attempt for one email → 429", last.status);

  console.log("\n13. Audit trail");
  const actions = await prisma.auditLog.groupBy({ by: ["action"], where: { target_id: { in: testIds.map(String) } }, _count: true });
  const has = (a) => actions.some((x) => x.action === a);
  for (const a of ["platform.login.failed", "platform.login.refused", "platform.2fa.enrolled", "platform.2fa.failed", "platform.login.success", "platform.step_up", "platform.recovery_code.used", "platform.recovery_codes.regenerated", "platform.codes.locked", "platform.logout"]) {
    check(has(a), `audit has ${a}`);
  }
  {
    // No secret this run handled may appear anywhere in the audit rows it caused.
    const rows = await prisma.auditLog.findMany({ where: { OR: [{ target_id: { in: testIds.map(String) } }, { actor_id: { in: testIds } }] } });
    const text = JSON.stringify(rows).replace(/\s/g, "");
    const leaks = [...secretsSeen, PW, "New-Owner-Pass-2"].filter((s) => s.length >= 8 && text.includes(s.replace(/\s/g, "")));
    check(rows.length > 0 && secretsSeen.size >= 25 && leaks.length === 0, `audit rows (${rows.length}) contain no setup key, QR payload, recovery code or password (${secretsSeen.size} secrets checked)`, { leaks: leaks.length });
  }
} catch (err) {
  failed++;
  console.error("\nTest crashed:", err);
} finally {
  await prisma.user.deleteMany({ where: { id: { in: testIds } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: `other-${RUN}` } } });
  const left = await prisma.user.count({ where: { email: { startsWith: "platformtest+" } } });
  console.log(`\nCleanup: test accounts deleted (${left} left).`);
  child.kill();
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
