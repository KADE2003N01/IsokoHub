/**
 * End-to-end test of authentication and email handling.
 *
 *   npm run test:auth
 *
 * Starts its own API on a spare port with emails printed to the console (no real
 * email is sent), reads codes and links from that output, and checks every flow.
 * It uses only throwaway accounts (authtest+...@example.test) and deletes them at the end.
 * Existing users are never touched.
 */
import "dotenv/config";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

// Never use real email or Google credentials from .env in tests: emails go to the console.
for (const key of ["BREVO_API_KEY", "BREVO_SENDER_EMAIL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) process.env[key] = "";

const here = path.dirname(fileURLToPath(import.meta.url));
const prisma = new PrismaClient();
const RUN = Date.now().toString(36);
const testEmail = (name) => `authtest+${RUN}-${name}@example.test`;

let passed = 0;
let failed = 0;
function check(condition, label, detail) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ ${label}${detail !== undefined ? `\n      got: ${JSON.stringify(detail).slice(0, 300)}` : ""}`);
  }
}

// ── A private API instance whose console output we can read ──────────────

async function startServer(port, extraEnv = {}) {
  const env = { ...process.env, PORT: String(port), BREVO_API_KEY: "", BREVO_SENDER_EMAIL: "", GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "", ...extraEnv };
  const child = spawn(process.execPath, [path.join(here, "../src/index.js")], { env, stdio: ["ignore", "pipe", "pipe"] });
  const server = { port, output: "", child, base: `http://localhost:${port}/api/v1` };
  child.stdout.on("data", (d) => (server.output += d));
  child.stderr.on("data", (d) => (server.output += d));
  for (let i = 0; i < 100 && !server.output.includes("Server running"); i++) await new Promise((r) => setTimeout(r, 100));
  if (!server.output.includes("Server running")) throw new Error(`API did not start:\n${server.output}`);
  return server;
}

async function call(server, method, route, { body, token, redirect = "follow" } = {}) {
  const headers = {};
  if (body) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(server.base + route, { method, headers, body: body && JSON.stringify(body), redirect });
  const data = await res.json().catch(() => null);
  return { status: res.status, data, headers: res.headers };
}

/** Waits for the next printed email to `to` after `fromIndex` and returns its text. */
async function emailTo(server, to, fromIndex, subjectPart = "") {
  for (let i = 0; i < 50; i++) {
    const chunk = server.output.slice(fromIndex);
    const at = chunk.indexOf(`To: ${to}\nSubject: `);
    if (at !== -1 && chunk.slice(at).split("\n")[1].includes(subjectPart)) return chunk.slice(at, at + 1500);
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}
const codeIn = (email) => /verification code is: (\d{6})/.exec(email || "")?.[1];
const resetCodeIn = (email) => /password reset code is: (\d{6})/.exec(email || "")?.[1];
/** Lets the test skip the 60 s resend cooldown by ageing the user's existing codes. */
const ageCodes = (email, extra = {}) =>
  prisma.authToken.updateMany({ where: { user: { email } }, data: { created_at: new Date(Date.now() - 120_000), ...extra } });

// ── Tests ─────────────────────────────────────────────────────────────────

async function emailPasswordFlows(api) {
  console.log("\nRegistration");
  const email = testEmail("main");
  let r = await call(api, "POST", "/auth/register", { body: { name: "Test Customer", email: "not-an-email", password: "longenough1", role: "CUSTOMER" } });
  check(r.status === 400, "rejects an invalid email", r.data);
  r = await call(api, "POST", "/auth/register", { body: { name: "Test Customer", email, password: "short", role: "CUSTOMER" } });
  check(r.status === 400 && /8 characters/.test(r.data?.error), "rejects a password under 8 characters", r.data);
  r = await call(api, "POST", "/auth/register", { body: { name: "Test Customer", email, password: "x".repeat(73), role: "CUSTOMER" } });
  check(r.status === 400, "rejects a password over 72 bytes", r.data);

  let mark = api.output.length;
  r = await call(api, "POST", "/auth/register", { body: { name: "Test Customer", email, password: "firstPass123", role: "CUSTOMER" } });
  check(r.status === 201 && r.data?.status === "VERIFICATION_REQUIRED" && !r.data.token, "creates the account without signing in", r.data);
  check(r.data?.emailVia === "console", "reports the email as console-only, not as sent", r.data);
  const firstCode = codeIn(await emailTo(api, email, mark, "verification code"));
  check(!!firstCode, "verification email contains a 6-digit code");

  const stored = await prisma.user.findUnique({ where: { email } });
  check(stored?.password_hash?.startsWith("$2") && stored.password_hash !== "firstPass123", "password is stored as a bcrypt hash");
  const tokenRow = await prisma.authToken.findFirst({ where: { user_id: stored.id } });
  check(tokenRow && tokenRow.token_hash !== firstCode && tokenRow.token_hash.length === 64, "only an HMAC of the code is stored");

  r = await call(api, "POST", "/auth/register", { body: { name: "Again", email: email.toUpperCase(), password: "firstPass123", role: "CUSTOMER" } });
  check(r.status === 409 && r.data?.code === "EMAIL_TAKEN", "duplicate email (any letter case) is refused", r.data);

  console.log("\nSign-in before confirming");
  mark = api.output.length;
  r = await call(api, "POST", "/auth/login", { body: { email, password: "firstPass123" } });
  check(r.status === 403 && r.data?.code === "EMAIL_NOT_VERIFIED" && !r.data.token, "unconfirmed account cannot sign in", r.data);
  check(r.data?.codeSent === false, "a still-valid code is kept (no automatic new code)", r.data);
  check(!(await emailTo(api, email, mark, "verification code")), "signing in does not replace a still-valid code");
  r = await call(api, "POST", "/auth/login", { body: { email, password: "wrongPass123" } });
  check(r.status === 401 && r.data?.code === "INVALID_PASSWORD" && !r.data.token, "wrong password is refused before the unconfirmed check", r.data);

  console.log("\nEmail verification");
  r = await call(api, "POST", "/auth/verify-email", { body: { email, code: firstCode === "000000" ? "000001" : "000000" } });
  check(r.status === 400 && r.data?.code === "CODE_INCORRECT" && /4 attempts left/.test(r.data.error), "wrong code is refused and counts down", r.data);
  r = await call(api, "POST", "/auth/verify-email/resend", { body: { email } });
  check(r.status === 200 && /If that account/.test(r.data?.message), "resend answers generically", r.data);
  r = await call(api, "POST", "/auth/verify-email", { body: { email, code: firstCode } });
  check(r.status === 200 && r.data?.token && r.data.user?.email_verified === true, "correct code confirms the email and signs in", r.data);
  check(!!(await emailTo(api, email, mark, "Welcome")), "welcome email is sent after confirming");
  r = await call(api, "POST", "/auth/verify-email", { body: { email, code: firstCode } });
  check(r.status === 409 && r.data?.code === "ALREADY_VERIFIED", "the same code cannot be used again", r.data);

  console.log("\nSessions and protected routes");
  r = await call(api, "POST", "/auth/login", { body: { email, password: "firstPass123" } });
  check(r.status === 200 && r.data?.token && !("password_hash" in r.data.user), "confirmed account signs in; no hash in the response", r.data);
  const session1 = r.data.token;
  r = await call(api, "GET", "/auth/me", { token: session1 });
  check(r.status === 200 && r.data.user.email === email && r.data.user.has_password === true, "/auth/me returns the account", r.data);
  r = await call(api, "GET", "/auth/me");
  check(r.status === 401, "/auth/me without a token is refused", r.data);
  r = await call(api, "GET", "/auth/me", { token: "not.a.jwt" });
  check(r.status === 401 && /expired/.test(r.data?.error), "a forged token is refused", r.data);
  r = await call(api, "GET", "/orders", { token: session1 });
  check(r.status === 200, "a customer-only route accepts the session", r.status);
  r = await call(api, "GET", "/vendor/profile", { token: session1 });
  check(r.status === 403, "a vendor-only route refuses a customer", r.status);

  console.log("\nForgotten password (6-digit code)");
  mark = api.output.length;
  const unknown = await call(api, "POST", "/auth/forgot-password", { body: { email: testEmail("nobody") } });
  const known = await call(api, "POST", "/auth/forgot-password", { body: { email } });
  check(unknown.status === 200 && JSON.stringify(unknown.data) === JSON.stringify(known.data), "same answer for known and unknown emails", [unknown.data, known.data]);
  const resetEmail = await emailTo(api, email, mark, "password reset code");
  const code1 = resetCodeIn(resetEmail);
  check(!!code1, "reset email contains a 6-digit code");
  check(/Never share this code/.test(resetEmail) && /expires in \d+ minutes/.test(resetEmail), "email warns not to share and states the expiry");
  check(!(await emailTo(api, testEmail("nobody"), mark)), "no email is sent for an unknown address");
  check(!JSON.stringify(known.data).includes(code1) && !api.output.replace(resetEmail, "").includes(code1), "the code is in no API response or log line (only the email)");
  const storedReset = await prisma.authToken.findFirst({ where: { user: { email }, purpose: "RESET_PASSWORD" }, orderBy: { id: "desc" } });
  check(storedReset && storedReset.token_hash.length === 64 && storedReset.token_hash !== code1, "only an HMAC of the code is stored");

  mark = api.output.length;
  r = await call(api, "POST", "/auth/forgot-password", { body: { email } });
  check(r.status === 200 && !(await emailTo(api, email, mark, "password reset code")), "resend within 60 s: same answer, no new email (cooldown)");

  r = await call(api, "POST", "/auth/reset-password", { body: { resetToken: "", password: "secondPass456" } });
  check(r.status === 400 && r.data?.code === "RESET_SESSION_EXPIRED", "password can't be changed without a verified code", r.data);
  r = await call(api, "POST", "/auth/reset-password", { body: { resetToken: session1, password: "secondPass456" } });
  check(r.status === 400 && r.data?.code === "RESET_SESSION_EXPIRED", "a login token can't be used as a reset token", r.data);

  const wrongCode = code1 === "000000" ? "000001" : "000000";
  const wrong = await call(api, "POST", "/auth/reset-password/verify", { body: { email, code: wrongCode } });
  check(wrong.status === 400 && wrong.data?.code === "RESET_CODE_INVALID", "an incorrect code is refused", wrong.data);
  r = await call(api, "POST", "/auth/reset-password/verify", { body: { email: testEmail("nobody"), code: wrongCode } });
  check(JSON.stringify(r.data) === JSON.stringify(wrong.data), "unknown email gets the identical answer", r.data);

  // Expire the code (and age it so a new one may be sent straight away).
  await ageCodes(email, { expires_at: new Date(Date.now() - 1000) });
  r = await call(api, "POST", "/auth/reset-password/verify", { body: { email, code: code1 } });
  check(r.status === 400 && r.data?.code === "RESET_CODE_INVALID", "an expired code is refused, even if correct", r.data);

  mark = api.output.length;
  await call(api, "POST", "/auth/forgot-password", { body: { email } });
  const code2 = resetCodeIn(await emailTo(api, email, mark, "password reset code"));
  check(!!code2, "a new code can be requested after the cooldown");
  r = await call(api, "POST", "/auth/reset-password/verify", { body: { email, code: code2 } });
  check(r.status === 200 && r.data?.resetToken && r.data.expiresInMinutes === 10, "correct code returns a 10-minute reset token", r.data);
  const resetToken = r.data.resetToken;
  r = await call(api, "POST", "/auth/reset-password/verify", { body: { email, code: code2 } });
  check(r.status === 400 && r.data?.code === "RESET_CODE_INVALID", "the same code can't be used twice", r.data);
  r = await call(api, "GET", "/auth/me", { token: resetToken });
  check(r.status === 401, "the reset token is not a login token", r.status);

  r = await call(api, "POST", "/auth/reset-password", { body: { resetToken, password: "short" } });
  check(r.status === 400 && /8 characters/.test(r.data?.error), "a weak new password is refused", r.data);
  mark = api.output.length;
  r = await call(api, "POST", "/auth/reset-password", { body: { resetToken, password: "secondPass456" } });
  check(r.status === 200 && r.data?.token, "password is reset and a new session issued", r.data);
  const session2 = r.data.token;
  const savedHash = (await prisma.user.findUnique({ where: { email } })).password_hash;
  check(savedHash.startsWith("$2") && !savedHash.includes("secondPass456"), "the new password is stored as a bcrypt hash");
  check(!!(await emailTo(api, email, mark, "password was changed")), "a security notice is emailed");
  r = await call(api, "GET", "/auth/me", { token: session1 });
  check(r.status === 401, "sessions from before the reset are signed out", r.status);
  r = await call(api, "POST", "/auth/reset-password", { body: { resetToken, password: "thirdPass789" } });
  check(r.status === 400 && r.data?.code === "RESET_SESSION_EXPIRED", "the reset token works only once", r.data);
  const openCodes = await prisma.authToken.count({ where: { user: { email }, purpose: "RESET_PASSWORD", used_at: null } });
  check(openCodes === 0, "no reset code is left usable after the reset", openCodes);
  r = await call(api, "POST", "/auth/login", { body: { email, password: "firstPass123" } });
  check(r.status === 401, "old password no longer works", r.status);
  r = await call(api, "POST", "/auth/login", { body: { email, password: "secondPass456" } });
  check(r.status === 200, "new password works", r.status);

  console.log("\nReset code attempt limit");
  await ageCodes(email);
  mark = api.output.length;
  await call(api, "POST", "/auth/forgot-password", { body: { email } });
  const code3 = resetCodeIn(await emailTo(api, email, mark, "password reset code"));
  const bad = code3 === "111111" ? "222222" : "111111";
  for (let i = 0; i < 5; i++) await call(api, "POST", "/auth/reset-password/verify", { body: { email, code: bad } });
  r = await call(api, "POST", "/auth/reset-password/verify", { body: { email, code: code3 } });
  check(r.status === 400 && r.data?.code === "RESET_CODE_INVALID", "after 5 wrong tries even the right code is refused", r.data);

  console.log("\nChange password and sign out everywhere");
  r = await call(api, "POST", "/auth/me/password", { token: session2, body: { current_password: "nope", new_password: "fourthPass000" } });
  check(r.status === 400 && r.data?.code === "WRONG_PASSWORD", "wrong current password is refused", r.data);
  r = await call(api, "POST", "/auth/me/password", { token: session2, body: { current_password: "secondPass456", new_password: "fourthPass000" } });
  check(r.status === 200 && r.data?.token, "password change returns a fresh session", r.data);
  const session3 = r.data.token;
  r = await call(api, "GET", "/auth/me", { token: session2 });
  check(r.status === 401, "the previous session is signed out", r.status);
  r = await call(api, "POST", "/auth/logout-all", { token: session3 });
  check(r.status === 200, "sign out everywhere succeeds", r.data);
  r = await call(api, "GET", "/auth/me", { token: session3 });
  check(r.status === 401, "after signing out everywhere, the session no longer works", r.status);
}

async function codeAttemptLimit(api) {
  console.log("\nCode attempt limit");
  const email = testEmail("guess");
  const mark = api.output.length;
  await call(api, "POST", "/auth/register", { body: { name: "Guesser", email, password: "guessPass123", role: "VENDOR" } });
  const realCode = codeIn(await emailTo(api, email, mark, "verification code"));
  const wrong = realCode === "111111" ? "222222" : "111111";
  let r;
  for (let i = 0; i < 5; i++) r = await call(api, "POST", "/auth/verify-email", { body: { email, code: wrong } });
  check(r.status === 400 && r.data?.code === "CODE_EXPIRED", "five wrong guesses cancel the code", r.data);
  r = await call(api, "POST", "/auth/verify-email", { body: { email, code: realCode } });
  check(r.status === 400 && r.data?.code === "CODE_EXPIRED", "even the right code fails after that", r.data);
}

async function googleRoutes(api) {
  console.log("\nGoogle routes (Google not configured)");
  let r = await call(api, "GET", "/auth/providers");
  check(r.status === 200 && r.data?.google === false, "providers reports Google off", r.data);
  r = await call(api, "GET", "/auth/google", { redirect: "manual" });
  check(r.status === 302 && /\/auth\/google#error=/.test(r.headers.get("location")), "start route explains it isn't set up", r.headers.get("location"));

  console.log("\nGoogle routes (configured with test values)");
  const g = await startServer(api.port + 1, {
    GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "test-secret",
    GOOGLE_CALLBACK_URL: "http://localhost:5173/api/v1/auth/google/callback",
  });
  try {
    r = await call(g, "GET", "/auth/providers");
    check(r.data?.google === true, "providers reports Google on", r.data);
    r = await call(g, "GET", "/auth/google?role=VENDOR&redirect=//evil.example", { redirect: "manual" });
    const location = new URL(r.headers.get("location"));
    const cookie = r.headers.get("set-cookie") || "";
    check(location.host === "accounts.google.com" && location.searchParams.get("client_id") === "test-client.apps.googleusercontent.com", "redirects to Google with our client id", location.href);
    check(location.searchParams.get("redirect_uri") === "http://localhost:5173/api/v1/auth/google/callback" && !location.href.includes("test-secret"), "uses the callback URL and never exposes the secret");
    check(/HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie), "state cookie is HttpOnly and SameSite=Lax", cookie);
    const saved = JSON.parse(Buffer.from(cookie.split(";")[0].split("=")[1], "base64url").toString());
    check(saved.role === "VENDOR" && saved.redirect === "", "role kept, off-site redirect dropped", saved);

    r = await call(g, "GET", `/auth/google/callback?code=x&state=forged`, { redirect: "manual" });
    check(/#error=/.test(r.headers.get("location")) && !/token=/.test(r.headers.get("location")), "callback without the state cookie is refused", r.headers.get("location"));
    r = await call(g, "GET", `/auth/google/callback?error=access_denied`, { redirect: "manual" });
    check(/cancelled/.test(decodeURIComponent(r.headers.get("location"))), "pressing Cancel on Google is reported as cancelled");
  } finally {
    g.child.kill();
  }
}

async function googleAccountRules() {
  console.log("\nGoogle account matching (service level, fake verified profiles)");
  const auth = await import("../src/services/authService.js");
  const id = (n) => `test-google-${RUN}-${n}`;

  const fresh = await auth.signInWithGoogle({ googleId: id(1), email: testEmail("g-new"), emailVerified: true, name: "Google New" }, "VENDOR");
  check(fresh.isNew && fresh.user.role === "VENDOR" && fresh.user.email_verified && !fresh.user.has_password, "new Google user is created verified, with the chosen role, no password");
  const again = await auth.signInWithGoogle({ googleId: id(1), email: testEmail("g-new"), emailVerified: true, name: "Google New" }, "CUSTOMER");
  check(again.user.id === fresh.user.id && !again.isNew && again.user.role === "VENDOR", "signing in again finds the same account (no duplicate)");

  let refused = null;
  try {
    await auth.signInWithGoogle({ googleId: id(2), email: testEmail("g-unverified"), emailVerified: false, name: "X" });
  } catch (e) {
    refused = e;
  }
  check(refused?.code === "GOOGLE_EMAIL_UNVERIFIED", "a Google account with an unverified email is refused");

  // Someone registered this email with a password but never confirmed it.
  const squatted = await prisma.user.create({ data: { name: "Squatter", email: testEmail("g-squat"), password_hash: "$2a$12$abcdefghijklmnopqrstuv", role: "CUSTOMER" } });
  const linked = await auth.signInWithGoogle({ googleId: id(3), email: squatted.email, emailVerified: true, name: "Real Owner" });
  const after = await prisma.user.findUnique({ where: { id: squatted.id } });
  check(linked.user.id === squatted.id && after.password_hash === null && after.token_version === 1 && after.email_verified_at, "linking an UNconfirmed account removes its unproven password");

  const owner = await prisma.user.create({ data: { name: "Owner", email: testEmail("g-owner"), password_hash: "$2a$12$abcdefghijklmnopqrstuv", role: "CUSTOMER", email_verified_at: new Date() } });
  await auth.signInWithGoogle({ googleId: id(4), email: owner.email, emailVerified: true, name: "Owner" });
  const ownerAfter = await prisma.user.findUnique({ where: { id: owner.id } });
  check(ownerAfter.google_id === id(4) && ownerAfter.password_hash !== null, "linking a confirmed account keeps its password");
  try {
    refused = null;
    await auth.signInWithGoogle({ googleId: id(5), email: owner.email, emailVerified: true, name: "Other" });
  } catch (e) {
    refused = e;
  }
  check(refused?.code === "GOOGLE_CONFLICT", "a different Google account can't take over a linked email");
}

async function brevoFailures(port) {
  console.log("\nBrevo HTTP API failures");
  const { sendWithBrevo, EmailDeliveryError } = await import("../src/services/email/brevoClient.js");
  const message = { sender: { name: "IsokoHub", email: "noreply@example.test" }, to: { email: "nobody@example.test" }, subject: "test", html: "<p>t</p>", text: "t" };

  let err = null;
  try {
    await sendWithBrevo({ apiKey: "xkeysib-invalid-test-key", ...message });
  } catch (e) {
    err = e;
  }
  if (/unreachable/.test(err?.message)) {
    console.log(`  - skipped: real Brevo API check (${err.message})`);
  } else {
    check(err instanceof EmailDeliveryError && /HTTP 401/.test(err.message) && !err.message.includes("invalid-test-key"), "real Brevo API rejects a bad key; error names the status, not the key", err?.message);
  }

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  try {
    err = null;
    await sendWithBrevo({ apiKey: "k", ...message });
  } catch (e) {
    err = e;
  } finally {
    globalThis.fetch = realFetch;
  }
  check(err instanceof EmailDeliveryError && /unreachable/.test(err.message), "network failure becomes a clear EmailDeliveryError", err?.message);

  // A server whose Brevo key is wrong: sign-up still works and says the email failed.
  const b = await startServer(port, { BREVO_API_KEY: "xkeysib-invalid-test-key", BREVO_SENDER_EMAIL: "noreply@example.test" });
  try {
    const r = await call(b, "POST", "/auth/register", { body: { name: "Brevo Down", email: testEmail("brevo"), password: "brevoPass123", role: "CUSTOMER" } });
    check(r.status === 201 && r.data?.emailVia === null, "sign-up succeeds and reports the email as NOT sent", r.data);
    check(/Email "verify-email" to user #\d+ failed: Brevo (rejected the email \(HTTP 401|unreachable)/.test(b.output) && !b.output.includes("invalid-test-key"), "failure is logged without the API key", b.output.slice(-300));
  } finally {
    b.child.kill();
  }
}

async function signInRules(port) {
  // Its own API instance, so these requests have their own per-IP rate-limit budget.
  const srv = await startServer(port);
  try {
    console.log("\nSign-up validation and duplicates");
    const normal = testEmail("norm");
    let r = await call(srv, "POST", "/auth/register", { body: { name: "Norm", email: `  ${normal.toUpperCase()}  `, password: "normPass123", role: "CUSTOMER" } });
    check(r.status === 201 && r.data?.email === normal, "email is trimmed and lower-cased before saving", r.data);
    const saved = await prisma.user.findMany({ where: { email: { equals: normal, mode: "insensitive" } }, select: { email: true } });
    check(saved.length === 1 && saved[0].email === normal, "the database holds the normalised email once", saved);

    r = await call(srv, "POST", "/auth/register", { body: { name: "No Email", email: "  ", password: "normPass123", role: "CUSTOMER" } });
    check(r.status === 400 && r.data?.code === "EMAIL_REQUIRED" && r.data.error === "Email is required", "missing email: clear message", r.data);
    r = await call(srv, "POST", "/auth/register", { body: { name: "No Password", email: testEmail("nopw"), role: "CUSTOMER" } });
    check(r.status === 400 && r.data?.code === "PASSWORD_REQUIRED" && r.data.error === "Password is required", "missing password: clear message", r.data);

    const racer = testEmail("race");
    const answers = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => call(srv, "POST", "/auth/register", { body: { name: `Racer ${n}`, email: n % 2 ? racer : racer.toUpperCase(), password: "racePass123", role: "CUSTOMER" } })),
    );
    const statuses = answers.map((x) => x.status).sort();
    check(statuses.filter((x) => x === 201).length === 1 && statuses.filter((x) => x === 409).length === 4, "5 simultaneous sign-ups: exactly one succeeds, four get 409", statuses);
    check(answers.every((x) => x.status === 201 || (x.data?.code === "EMAIL_TAKEN" && /Please sign in instead/.test(x.data.error))), "every refusal says the account exists (never a server error)", answers.map((x) => x.data));
    check((await prisma.user.count({ where: { email: racer } })) === 1, "only one account row exists for the raced email");

    console.log("\nSign-in messages");
    await prisma.user.update({ where: { email: normal }, data: { email_verified_at: new Date() } });
    r = await call(srv, "POST", "/auth/login", { body: { email: testEmail("nobody-here"), password: "whatever123" } });
    check(r.status === 401 && r.data?.code === "ACCOUNT_NOT_FOUND" && /create an account/i.test(r.data.error), "unknown email: 'no account, create one'", r.data);
    const unknownMsg = r.data?.error;
    r = await call(srv, "POST", "/auth/login", { body: { email: normal, password: "wrongPass999" } });
    check(r.status === 401 && r.data?.code === "INVALID_PASSWORD" && r.data.error !== unknownMsg, "wrong password: its own message", r.data);
    r = await call(srv, "POST", "/auth/login", { body: { email: normal, password: "" } });
    check(r.status === 400 && r.data?.code === "PASSWORD_REQUIRED", "empty password: 'Enter your password'", r.data);
    r = await call(srv, "POST", "/auth/login", { body: { email: "", password: "x" } });
    check(r.status === 400 && r.data?.code === "EMAIL_REQUIRED", "empty email: 'Email is required'", r.data);
    r = await call(srv, "POST", "/auth/login", { body: { email: ` ${normal.toUpperCase()} `, password: "normPass123" } });
    check(r.status === 200 && r.data?.token, "sign-in works with any letter case and spaces", r.data);

    const googleOnly = testEmail("gonly");
    await prisma.user.create({ data: { name: "G Only", email: googleOnly, role: "CUSTOMER", google_id: `test-${RUN}`, email_verified_at: new Date() } });
    r = await call(srv, "POST", "/auth/login", { body: { email: googleOnly, password: "anything123" } });
    check(r.status === 401 && r.data?.code === "GOOGLE_ACCOUNT", "Google-only account is told to use Google", r.data);

    console.log("\nFailed sign-in limit per email");
    const target = testEmail("lock");
    await call(srv, "POST", "/auth/register", { body: { name: "Lock", email: target, password: "lockPass123", role: "CUSTOMER" } });
    await prisma.user.update({ where: { email: target }, data: { email_verified_at: new Date() } });
    const fails = [];
    for (let i = 0; i < 10; i++) fails.push((await call(srv, "POST", "/auth/login", { body: { email: i % 2 ? target.toUpperCase() : target, password: `bad-${i}-pass` } })).status);
    check(fails.every((x) => x === 401), "10 wrong passwords are answered normally", fails);
    r = await call(srv, "POST", "/auth/login", { body: { email: target, password: "lockPass123" } });
    check(r.status === 429 && r.data?.code === "TOO_MANY_FAILED_LOGINS" && !r.data.token, "11th try is blocked, even with the right password", r.data);
    r = await call(srv, "POST", "/auth/login", { body: { email: normal, password: "normPass123" } });
    check(r.status === 200, "other accounts are not affected", r.data);
  } finally {
    srv.child.kill();
  }
}

async function cleanup() {
  const { count } = await prisma.user.deleteMany({ where: { email: { startsWith: `authtest+${RUN}-` } } });
  console.log(`\nCleanup: removed ${count} test accounts (and their codes).`);
}

// ── Run ───────────────────────────────────────────────────────────────────
const PORT = 3200 + Math.floor(Math.random() * 500);
console.log(`Auth test run ${RUN}`);
const api = await startServer(PORT);
try {
  await emailPasswordFlows(api);
  await codeAttemptLimit(api);
  await googleRoutes(api);
  await googleAccountRules();
  await brevoFailures(PORT + 2);
  await signInRules(PORT + 4);
} catch (err) {
  failed++;
  console.error("\nTest run crashed:", err);
} finally {
  api.child.kill();
  await cleanup();
  await prisma.$disconnect();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
