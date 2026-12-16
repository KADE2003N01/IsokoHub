/**
 * Shared harness for the Admin Portal security tests (node:test + the real API).
 *
 *   PLATFORM_TEST_DATABASE_URL=<direct isolated test database URL> npm run test:platform
 *
 * SAFETY: everything runs ONLY against a direct PLATFORM_TEST_DATABASE_URL (e.g. a verified Neon test branch).
 * Importing this file refuses to continue if that host is the DATABASE_URL / DIRECT_URL host
 * in server/.env (the shared database). URL checks do not prove Neon branch identity; verify that separately.
 * It never reads PLATFORM_SECRET_KEY or
 * PLATFORM_JWT_SECRET from .env: each test file gets random keys of its own.
 *
 * It starts the API on a spare port (emails printed, nothing sent; TRUST_PROXY=1 so each
 * request can come from its own X-Forwarded-For address), creates run-scoped throwaway accounts
 * (platformtest+<run-id>-...@example.test) and removes only explicitly tracked records. Audit
 * rows are kept (the log is append-only); their actor_id becomes empty when a test account is deleted.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createRunScope } from "./runScope.js";
import { validateTestDatabaseUrl } from "./testDatabaseConfig.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_DIR = path.join(here, "../..");

// ── Isolation guard (before anything touches a database) ──
const envFile = path.join(SERVER_DIR, ".env");
const shared = fs.existsSync(envFile) ? dotenv.parse(fs.readFileSync(envFile)) : {};

export const TEST_URL = process.env.PLATFORM_TEST_DATABASE_URL || shared.PLATFORM_TEST_DATABASE_URL;
const testDatabaseName = process.env.PLATFORM_TEST_DATABASE_NAME || "IsokoHub";
let testDatabase;
try {
  testDatabase = validateTestDatabaseUrl({
    testUrl: TEST_URL,
    normalUrls: [shared.DATABASE_URL, shared.DIRECT_URL],
    databaseName: testDatabaseName,
  });
} catch (error) {
  console.error(`✗ ${error.message} Refusing to run.`);
  process.exit(1);
}
export const testHost = testDatabase.host;
// This process and every API it starts use only the test database, throwaway keys and NO
// external service. server/.env is read above for the isolation check only; from it, only these
// non-secret settings are copied. Every other key it holds is set to "" here, explicitly:
// src/config/env.js runs dotenv on start-up and would otherwise fill any UNSET variable from
// server/.env inside the API process (ImageKit, the shop JWT secret, production URLs, ...).
const SHARED_NON_SECRET = ["CLIENT_URL", "TZ", "BREVO_SENDER_NAME", "EMAIL_VERIFICATION_EXPIRES_IN", "PASSWORD_RESET_EXPIRES_IN", "OTP_EXPIRES_IN"];
/** Credentials of external services: always blank in tests (checked again below and by local-api.js). */
export const EXTERNAL_SERVICE_KEYS = ["IMAGEKIT_PUBLIC_KEY", "IMAGEKIT_PRIVATE_KEY", "IMAGEKIT_URL_ENDPOINT", "BREVO_API_KEY", "BREVO_SENDER_EMAIL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];
Object.assign(process.env, {
  ...Object.fromEntries(Object.keys(shared).map((k) => [k, ""])),
  ...Object.fromEntries(SHARED_NON_SECRET.filter((k) => shared[k] !== undefined).map((k) => [k, shared[k]])),
  ...Object.fromEntries(EXTERNAL_SERVICE_KEYS.map((k) => [k, ""])),
  CLIENT_URL: shared.CLIENT_URL || process.env.CLIENT_URL || "http://localhost:5173",
  DATABASE_URL: TEST_URL,
  DIRECT_URL: TEST_URL,
  PLATFORM_TEST_DATABASE_URL: TEST_URL,
  JWT_SECRET: crypto.randomBytes(48).toString("base64url"),
  PLATFORM_SECRET_KEY: crypto.randomBytes(32).toString("base64url"),
  PLATFORM_JWT_SECRET: crypto.randomBytes(32).toString("base64url"),
  TRUST_PROXY: "1",
});
{
  const leaked = EXTERNAL_SERVICE_KEYS.filter((k) => process.env[k]);
  if (leaked.length) {
    console.error(`✗ External service credentials are set in the test environment (${leaked.join(", ")}). Refusing to run.`);
    process.exit(1);
  }
}

const { PrismaClient } = await import("@prisma/client");
export const bcrypt = (await import("bcryptjs")).default;
export const jwt = (await import("jsonwebtoken")).default;
export const totp = await import("../../src/platform/auth/totp.js");

export const prisma = new PrismaClient({ datasourceUrl: TEST_URL, log: [] });

// ── Output that never prints secrets ──
const SECRET_FIELDS = new Set(["qrDataUrl", "otpauthUrl", "manualKey", "recoveryCodes", "token", "ticket", "resetToken", "enrollmentPin", "pin"]);
export const redact = (v) => JSON.stringify(v, (k, x) => (SECRET_FIELDS.has(k) ? "[redacted]" : x));

/** One check = one node:test subtest. `await check(t, ok, label, detail)`. */
export function check(t, ok, label, detail) {
  return t.test(label, () => {
    if (!ok) assert.fail(`got: ${String(redact(detail)).slice(0, 300)}`);
  });
}

/** Every secret value a test handles, to prove none of it reaches the audit log or the API output. */
export const secretsSeen = new Set();
export const remember = (...values) => values.flat().forEach((v) => v && secretsSeen.add(String(v).replace(/\s/g, "")));

// ── API on a spare port ──
// Rate-limit counters persist for 15 minutes by design, also across test runs: addresses come
// from a 16-million-address range (10/8), so one run never inherits another run's counters.
export const randomIp = () => `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.${1 + crypto.randomInt(254)}`;

/**
 * Test-only API entry for the loopback test cluster (see fixtures/local-api.js). src/index.js
 * refuses every loopback database outside offline mode, so on loopback the harness starts this
 * entry instead; on a remote test database it starts src/index.js as before.
 */
export const LOCAL_API = path.join(here, "fixtures/local-api.js");
const TEST_ON_LOOPBACK = ["127.0.0.1", "localhost", "::1"].includes(testHost);

export class Api {
  /** `entry`: the API script to start (default: LOCAL_API on loopback, src/index.js otherwise). */
  constructor(port = 3990 + crypto.randomInt(9), { entry = TEST_ON_LOOPBACK ? LOCAL_API : path.join(SERVER_DIR, "src/index.js") } = {}) {
    this.port = port;
    this.entry = entry;
    this.output = "";
    this.child = null;
    this.base = `http://localhost:${port}/api/v1`;
  }
  async start() {
    await this.stop();
    const mark = this.output.length;
    this.child = spawn(process.execPath, [this.entry], { env: { ...process.env, PORT: String(this.port) }, stdio: ["ignore", "pipe", "pipe"] });
    this.child.stdout.on("data", (d) => (this.output += d));
    this.child.stderr.on("data", (d) => (this.output += d));
    for (let i = 0; i < 200 && !this.output.slice(mark).includes("Server running"); i++) await sleep(100);
    if (!this.output.slice(mark).includes("Server running")) throw new Error(`API did not start:\n${this.output.slice(mark, mark + 2000)}`);
    return this;
  }
  async stop() {
    // A killed process has exitCode null and signalCode set: both mean it is already gone
    // (otherwise a second stop() would wait forever for an "exit" that already happened).
    if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null) return;
    const gone = new Promise((r) => this.child.once("exit", r));
    this.child.kill();
    await gone;
  }
  /** `ip`: the client address (X-Forwarded-For). Default: a new random one per request. */
  async call(method, route, { body, token, ip } = {}) {
    const headers = { "x-forwarded-for": ip || randomIp() };
    if (body) headers["content-type"] = "application/json";
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(this.base + route, { method, headers, body: body && JSON.stringify(body) });
    return { status: res.status, cache: res.headers.get("cache-control"), data: await res.json().catch(() => null) };
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── TOTP codes that respect the server's per-account, monotonic replay protection ──
// The server accepts a code only for a 30-second step newer than the last one it accepted
// for that ACCOUNT. `fresh` picks such a step (waiting for the next one when needed);
// `throwaway` gives a current code without using up a step (for requests refused before
// the code is even checked).
const lastStep = new Map(); // userId -> last step handed out by `fresh`/`atOffset`
const secretOf = (key) => totp.base32Decode(String(key).replace(/\s/g, ""));
const untilNextStep = () => (30 - (Math.floor(Date.now() / 1000) % 30) + 1) * 1000;

export async function fresh(userId, key) {
  for (;;) {
    const now = totp.currentStep();
    const step = Math.max(now, (lastStep.get(userId) ?? -Infinity) + 1);
    if (step <= now + 1) {
      lastStep.set(userId, step);
      return totp.codeAt(secretOf(key), step);
    }
    await sleep(untilNextStep());
  }
}
/** The code for (current step + offset) for an account, e.g. -1 = a phone clock 30 s behind. */
export async function atOffset(userId, key, offset) {
  for (;;) {
    // A code from the past must not cross a 30-second boundary on its way to the server
    // (step -1 would become -2): don't start one in the last 5 seconds of a step.
    const secondsLeft = 30 - (Math.floor(Date.now() / 1000) % 30);
    if (offset < 0 && secondsLeft <= 5) {
      await sleep(untilNextStep());
      continue;
    }
    const step = totp.currentStep() + offset;
    if (step > (lastStep.get(userId) ?? -Infinity)) {
      lastStep.set(userId, step);
      return totp.codeAt(secretOf(key), step);
    }
    await sleep(untilNextStep());
  }
}
export const lastStepOf = (userId) => lastStep.get(userId);
export const throwaway = (key) => totp.codeAt(secretOf(key), totp.currentStep());

// ── Throwaway accounts ──
export const PW = "Platform-Test-Pass-1";
const runScope = createRunScope();
export const TEST_RUN_ID = runScope.runId;
export const mail = (n) => `platformtest+${TEST_RUN_ID}-${n}@example.test`;
export const trackUser = (user) => runScope.trackUser(user);
export const trackCleanup = (task) => runScope.trackCleanup(task);
let hashCache;

/** Refuses to run beside a pre-existing Owner; it never sweeps records from another run. */
export async function prepareDatabase() {
  const [{ db }] = await prisma.$queryRawUnsafe("select current_database() as db");
  const otherOwner = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" } });
  if (otherOwner) throw new Error("The test database already has a platform owner. Refusing to continue.");
  return { host: testHost, db, runId: TEST_RUN_ID };
}

/** Read-only target check for migration tests that make all changes in owned side databases. */
export async function prepareMigrationDatabase() {
  const [{ db }] = await prisma.$queryRawUnsafe("select current_database() as db");
  return { host: testHost, db, runId: TEST_RUN_ID };
}

export async function makeUser(n, data = {}) {
  hashCache ||= await bcrypt.hash(PW, 12);
  const u = await prisma.user.create({ data: { name: `Test ${n}`, email: mail(n), password_hash: hashCache, email_verified_at: new Date(), role: "CUSTOMER", ...data } });
  return trackUser(u);
}
export async function makeAdmin(n, { permissions = ["customers.view", "orders.view"], status = "ACTIVE", ...data } = {}) {
  const u = await makeUser(n, { role: "PLATFORM_ADMIN", ...data });
  await prisma.platformAdmin.create({ data: { user_id: u.id, permissions, status } });
  return u;
}
export const createdIds = () => runScope.createdUserIds();

/** Turns 2FA on directly in the database (the secret encrypted with this run's key). Returns the base32 key. */
export async function enrolDirectly(user) {
  const secret = totp.newSecret();
  await prisma.user.update({ where: { id: user.id }, data: { totp_secret_enc: totp.encryptSecret(secret), totp_enabled_at: new Date() } });
  return totp.base32Encode(secret);
}

/** Password + fresh code -> a platform session token. */
export async function signIn(api, user, key, password = PW) {
  const r = await api.call("POST", "/platform/auth/login", { body: { email: user.email, password } });
  if (r.data?.step !== "verify") throw new Error(`signIn: unexpected ${redact(r)}`);
  const v = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: r.data.ticket, code: await fresh(user.id, key) } });
  if (!v.data?.token) throw new Error(`signIn verify: ${redact(v)}`);
  return v.data.token;
}

/** An ordinary shop session token, as /auth/login issues. */
export const ordinaryToken = (u) => jwt.sign({ id: u.id, role: u.role, tv: u.token_version }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "7d" });

/** A platform token signed like the real ones, with overrides (for negative tests). */
export function platformToken(payload, { secret = process.env.PLATFORM_JWT_SECRET, issuer = "isokohub-platform", audience = "isokohub-platform-api", algorithm = "HS256", expiresIn = "1h" } = {}) {
  return jwt.sign(payload, secret, { issuer, audience, algorithm, ...(payload.exp ? {} : { expiresIn }) });
}
export const expiredTicket = (u, step) => platformToken({ typ: "platform_mfa", id: u.id, tv: u.token_version, step, exp: Math.floor(Date.now() / 1000) - 60 });

export async function cleanup(api) {
  let failure;
  try {
    await runScope.cleanup(prisma);
  } catch (error) {
    failure = error;
  }
  try {
    await api?.stop();
  } catch (error) {
    failure ||= error;
  }
  try {
    await prisma.$disconnect();
  } catch (error) {
    failure ||= error;
  }
  if (failure) throw failure;
}
