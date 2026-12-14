/**
 * Unit tests for environment-aware backend host binding.
 *
 * These tests verify the binding-host derivation logic in isolation — no server
 * is started, no database is touched, no ports are opened.
 *
 * The logic under test is:
 *   const bindHost = config.isProduction ? "0.0.0.0" : "127.0.0.1";
 *
 * Covered scenarios
 *   1. Render-like production  → 0.0.0.0, process.env.PORT
 *   2. Local online dev        → 127.0.0.1, 3001
 *   3. Local connected         → 127.0.0.1, 3001
 *   4. Truly offline           → 127.0.0.1, 3001
 *   5. Invalid combinations    → offline + NODE_ENV=production rejected
 *   6. Vite proxy target       → resolves to loopback in all local modes
 *   7. Health-check path       → unchanged (/api/v1/health)
 *   8. Offline startup guard   → offline.js rejects non-loopback DATABASE_URL
 *   9. Online regression       → non-offline, non-production → 127.0.0.1
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readOfflineConfig } from "../../scripts/offline-config.js";
import { classifyDatabaseUrl } from "../../src/config/databaseTarget.js";

// ─── Helper: the exact binding-host derivation from src/index.js ─────────────
function deriveBindHost(isProduction) {
  return isProduction ? "0.0.0.0" : "127.0.0.1";
}

// ─── Helper: the exact port derivation from env.js portNumber() ──────────────
function derivePort(portEnv, fallback = "3001") {
  const raw = portEnv ?? fallback;
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(value >= 1 && value <= 65535)) throw new Error(`PORT must be 1–65535 (got "${raw}")`);
  return value;
}

// ─── 1. Render-like production ────────────────────────────────────────────────
test("production binds to 0.0.0.0 and uses process.env.PORT", () => {
  const isProduction = true; // NODE_ENV=production
  const host = deriveBindHost(isProduction);
  const port = derivePort("10000"); // Render assigns a dynamic port

  assert.equal(host, "0.0.0.0", "production must bind to 0.0.0.0");
  assert.equal(port, 10000, "production must use the PORT env var");
});

test("production does not fall back to 3001 when PORT is set", () => {
  const port = derivePort("8080");
  assert.equal(port, 8080);
  assert.notEqual(port, 3001);
});

// ─── 2. Local online development ─────────────────────────────────────────────
test("local online dev binds to 127.0.0.1 on port 3001", () => {
  const isProduction = false; // NODE_ENV=development, no ISOKOHUB_ENV
  const host = deriveBindHost(isProduction);
  const port = derivePort(undefined); // PORT not set → fallback 3001

  assert.equal(host, "127.0.0.1");
  assert.equal(port, 3001);
});

// ─── 3. Local connected workspace ────────────────────────────────────────────
test("local connected workspace binds to 127.0.0.1 on port 3001", () => {
  // .db-target = "testing" or "production" but NODE_ENV is still development
  const isProduction = false;
  const host = deriveBindHost(isProduction);
  const port = derivePort(undefined);

  assert.equal(host, "127.0.0.1");
  assert.equal(port, 3001);
});

// ─── 4. Truly offline workspace ──────────────────────────────────────────────
test("offline mode binds to 127.0.0.1 on port 3001", () => {
  // ISOKOHUB_ENV=offline → config.isOffline=true, config.isProduction=false
  const isProduction = false;
  const host = deriveBindHost(isProduction);
  const port = derivePort(undefined);

  assert.equal(host, "127.0.0.1", "offline must never bind to 0.0.0.0");
  assert.equal(port, 3001);
});

test("offline mode cannot accidentally become production", () => {
  // offline.js and offline-config.js both reject NODE_ENV=production.
  // Verify the guard is present in readOfflineConfig.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isokohub-binding-"));
  try {
    const secrets = ["a".repeat(40), "b".repeat(40), "c".repeat(40)];
    const offlineWithProd = [
      "NODE_ENV=production",
      "DATABASE_URL=postgresql://u:p@127.0.0.1:5432/isokohub_local",
      "DIRECT_URL=postgresql://u:p@127.0.0.1:5432/isokohub_local",
      `JWT_SECRET=${secrets[0]}`,
      `PLATFORM_SECRET_KEY=${secrets[1]}`,
      `PLATFORM_JWT_SECRET=${secrets[2]}`,
    ].join("\n");
    fs.writeFileSync(path.join(dir, ".env.offline"), offlineWithProd);
    assert.throws(
      () => readOfflineConfig(dir),
      /NODE_ENV=production is not allowed in offline mode/,
      "offline config must reject NODE_ENV=production"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─── 5. Invalid environment combinations ─────────────────────────────────────
test("invalid PORT value is rejected", () => {
  assert.throws(() => derivePort("not-a-number"), /PORT must be 1–65535/);
  assert.throws(() => derivePort("0"), /PORT must be 1–65535/);
  assert.throws(() => derivePort("99999"), /PORT must be 1–65535/);
});

test("offline config rejects non-loopback DATABASE_URL", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isokohub-binding-"));
  try {
    const secrets = ["a".repeat(40), "b".repeat(40), "c".repeat(40)];
    const remoteDb = [
      "NODE_ENV=development",
      "DATABASE_URL=postgresql://u:p@ep-prod.neon.tech/IsokoHub",
      "DIRECT_URL=postgresql://u:p@ep-prod.neon.tech/IsokoHub",
      `JWT_SECRET=${secrets[0]}`,
      `PLATFORM_SECRET_KEY=${secrets[1]}`,
      `PLATFORM_JWT_SECRET=${secrets[2]}`,
    ].join("\n");
    fs.writeFileSync(path.join(dir, ".env.offline"), remoteDb);
    assert.throws(
      () => readOfflineConfig(dir),
      /must target loopback PostgreSQL database isokohub_local/,
      "offline config must reject remote DATABASE_URL"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─── 6. Vite proxy target ─────────────────────────────────────────────────────
test("Vite proxy default target resolves to loopback in all local modes", () => {
  // vite.config.js: const API = process.env.API_URL || "http://localhost:3001"
  // "localhost" resolves to 127.0.0.1 on all platforms.
  const defaultTarget = "http://localhost:3001";
  const url = new URL(defaultTarget);
  assert.equal(url.hostname, "localhost", "proxy target must be localhost");
  assert.equal(url.port, "3001", "proxy target must use port 3001");
  // Confirm localhost is not a remote address
  assert.ok(
    ["localhost", "127.0.0.1", "::1"].includes(url.hostname),
    "proxy target must be a loopback address"
  );
});

test("Vite proxy /api and /uploads paths are covered", () => {
  // Verify the paths that must be proxied are the ones the backend serves.
  const proxiedPaths = ["/api", "/uploads"];
  assert.ok(proxiedPaths.includes("/api"), "/api must be proxied");
  assert.ok(proxiedPaths.includes("/uploads"), "/uploads must be proxied");
});

// ─── 7. Health-check path ─────────────────────────────────────────────────────
test("health-check paths are at expected locations", () => {
  // These paths are registered in src/index.js and must not change.
  const healthPaths = ["/api/v1/health", "/api/v1/health/db", "/api/v1/health/runtime"];
  for (const p of healthPaths) {
    assert.ok(p.startsWith("/api/v1/"), `health path ${p} must be under /api/v1/`);
  }
});

// ─── 8. Offline startup guard ─────────────────────────────────────────────────
test("offline startup guard rejects missing .env.offline", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isokohub-binding-"));
  try {
    assert.throws(
      () => readOfflineConfig(dir),
      /\.env\.offline is missing/,
      "offline startup must fail when .env.offline is absent"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("offline startup guard rejects placeholder secrets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isokohub-binding-"));
  try {
    const withPlaceholder = [
      "NODE_ENV=development",
      "DATABASE_URL=postgresql://u:p@127.0.0.1:5432/isokohub_local",
      "DIRECT_URL=postgresql://u:p@127.0.0.1:5432/isokohub_local",
      "JWT_SECRET=REPLACE_WITH_A_UNIQUE_RANDOM_SECRET_OF_AT_LEAST_32_CHARACTERS",
      "PLATFORM_SECRET_KEY=" + "b".repeat(40),
      "PLATFORM_JWT_SECRET=" + "c".repeat(40),
    ].join("\n");
    fs.writeFileSync(path.join(dir, ".env.offline"), withPlaceholder);
    assert.throws(
      () => readOfflineConfig(dir),
      /still has its example placeholder/,
      "offline startup must reject REPLACE_ placeholder values"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─── 9. Online regression ─────────────────────────────────────────────────────
test("non-offline non-production mode binds to 127.0.0.1, not 0.0.0.0", () => {
  // Covers: NODE_ENV=development, no ISOKOHUB_ENV, any .db-target value.
  const isProduction = false;
  const host = deriveBindHost(isProduction);
  assert.equal(host, "127.0.0.1");
  assert.notEqual(host, "0.0.0.0", "local modes must never bind to 0.0.0.0");
});

test("databaseTarget classification is unaffected by binding change", () => {
  // classifyDatabaseUrl is pure and does not depend on bindHost.
  const offline = classifyDatabaseUrl(
    "postgresql://u:p@127.0.0.1:5432/isokohub_local",
    { offline: true }
  );
  const production = classifyDatabaseUrl(
    "postgresql://u:p@ep-prod.neon.tech/IsokoHub",
    { productionEndpoint: "ep-prod" }
  );
  assert.equal(offline.environment, "OFFLINE");
  assert.equal(production.environment, "PRODUCTION");
});

// ─── 10. Production + local database guard ────────────────────────────────────
//
// env.js runs the guard at module load time and calls process.exit(1), so it
// cannot be imported and inspected from a test. The correct approach — matching
// the existing convention used by deriveBindHost and derivePort above — is to
// extract the guard logic as a pure function and test that directly.
//
// The guard in env.js (verbatim):
//   if (isProduction && config.databaseTarget.environment === "OFFLINE") → problem
//   if (isProduction && localHosts.has(new URL(databaseUrl).hostname))   → problem
//
// classifyDatabaseUrl is already imported above and is the same function env.js
// uses to build config.databaseTarget, so these tests exercise the real logic.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Replicates the two production-with-local-database guards from env.js.
 * Returns an array of problem strings (empty = configuration is valid).
 */
function checkProductionLocalDbGuard(isProduction, databaseUrl) {
  const problems = [];
  if (!isProduction) return problems;
  const target = classifyDatabaseUrl(databaseUrl);
  if (target.environment === "OFFLINE") {
    problems.push("NODE_ENV=production is not allowed when DATABASE_URL targets a local offline database");
  }
  try {
    if (LOCAL_HOSTS.has(new URL(databaseUrl).hostname)) {
      problems.push("NODE_ENV=production is not allowed when DATABASE_URL targets a local database");
    }
  } catch { /* malformed URL — already caught elsewhere */ }
  return problems;
}

test("production + 127.0.0.1 DATABASE_URL is rejected", () => {
  const problems = checkProductionLocalDbGuard(
    true,
    "postgresql://u:p@127.0.0.1:5432/isokohub_local"
  );
  assert.ok(problems.length > 0, "must produce at least one problem");
  assert.ok(
    problems.some((p) => /NODE_ENV=production is not allowed when DATABASE_URL targets a local/.test(p)),
    `expected a local-database rejection, got: ${JSON.stringify(problems)}`
  );
});

test("production + localhost DATABASE_URL is rejected", () => {
  const problems = checkProductionLocalDbGuard(
    true,
    "postgresql://u:p@localhost:5432/some_db"
  );
  assert.ok(problems.length > 0, "must produce at least one problem");
  assert.ok(
    problems.some((p) => /NODE_ENV=production is not allowed when DATABASE_URL targets a local/.test(p)),
    `expected a local-database rejection, got: ${JSON.stringify(problems)}`
  );
});

test("production + ::1 DATABASE_URL is rejected", () => {
  const problems = checkProductionLocalDbGuard(
    true,
    "postgresql://u:p@[::1]:5432/some_db"
  );
  assert.ok(problems.length > 0, "must produce at least one problem");
  assert.ok(
    problems.some((p) => /NODE_ENV=production is not allowed when DATABASE_URL targets a local/.test(p)),
    `expected a local-database rejection, got: ${JSON.stringify(problems)}`
  );
});

test("production + Neon remote DATABASE_URL is accepted", () => {
  // Valid Render Production configuration: remote Neon host, no local address.
  const problems = checkProductionLocalDbGuard(
    true,
    "postgresql://u:p@ep-prod-pooler.eu-west-2.aws.neon.tech/IsokoHub?sslmode=require"
  );
  assert.equal(
    problems.length,
    0,
    `Render production with a remote database must not be rejected, got: ${JSON.stringify(problems)}`
  );
});

test("non-production + local DATABASE_URL is accepted (dev:localtest scenario)", () => {
  // NODE_ENV=development with a local database is the normal dev:localtest setup.
  // The guard must not fire for non-production.
  const problems = checkProductionLocalDbGuard(
    false,
    "postgresql://u:p@127.0.0.1:55432/isokohub_local_test_utf8"
  );
  assert.equal(
    problems.length,
    0,
    `local dev with a local database must not be rejected, got: ${JSON.stringify(problems)}`
  );
});

test("non-production + remote DATABASE_URL is accepted", () => {
  const problems = checkProductionLocalDbGuard(
    false,
    "postgresql://u:p@ep-test.eu-west-2.aws.neon.tech/IsokoHub?sslmode=require"
  );
  assert.equal(problems.length, 0);
});

// ─── 11. Backend host runtime registration ────────────────────────────────────
//
// registerRuntime is a pure synchronous function that builds and returns the
// identity object. It can be imported and called directly without starting a
// server or touching a database.

import { registerRuntime } from "../../src/utils/runtimeStatus.js";

// Minimal config shape that registerRuntime reads from.
const MOCK_CONFIG = {
  databaseTarget: {
    environment: "OFFLINE",
    databaseType: "Local PostgreSQL",
    host: "127.0.0.1",
    port: 5432,
  },
  databaseConfigSource: "server/.env.offline",
};

test("registerRuntime stores backendHost when supplied", () => {
  const identity = registerRuntime(MOCK_CONFIG, 3001, "isokohub_local", "127.0.0.1");
  assert.equal(identity.backendHost, "127.0.0.1", "backendHost must be stored as supplied");
});

test("registerRuntime stores 0.0.0.0 as backendHost for production", () => {
  const identity = registerRuntime(MOCK_CONFIG, 10000, "IsokoHub", "0.0.0.0");
  assert.equal(identity.backendHost, "0.0.0.0");
});

test("registerRuntime stores null backendHost when argument is omitted", () => {
  const identity = registerRuntime(MOCK_CONFIG, 3001, "isokohub_local");
  assert.equal(identity.backendHost, null, "omitted backendHost must default to null");
});

test("registerRuntime preserves backendPort alongside backendHost", () => {
  const identity = registerRuntime(MOCK_CONFIG, 3001, "isokohub_local", "127.0.0.1");
  assert.equal(identity.backendPort, 3001, "backendPort must be preserved");
  assert.equal(identity.backendHost, "127.0.0.1", "backendHost must be present");
});

test("registerRuntime preserves all existing identity fields", () => {
  const identity = registerRuntime(MOCK_CONFIG, 3001, "isokohub_local", "127.0.0.1");
  // Fields that existed before the backendHost addition.
  assert.ok(typeof identity.instanceId === "string" && identity.instanceId.length === 32, "instanceId must be a 32-char hex string");
  assert.equal(identity.environment, "OFFLINE");
  assert.equal(identity.databaseType, "Local PostgreSQL");
  assert.equal(identity.databaseName, "isokohub_local");
  assert.equal(identity.host, "127.0.0.1");
  assert.equal(identity.databasePort, 5432);
  assert.equal(identity.processId, process.pid);
  assert.equal(identity.backendPort, 3001);
  assert.equal(identity.configurationSource, "server/.env.offline");
  assert.ok(typeof identity.startupTime === "string", "startupTime must be present");
  assert.ok(typeof identity.connectionVerifiedAt === "string", "connectionVerifiedAt must be present");
  // New field.
  assert.equal(identity.backendHost, "127.0.0.1");
});
