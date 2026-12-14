// D-2 Option A: offline mode is fully independent of external services.
// Every startup check runs src/config/env.js in a separate process with a throw-away
// .env.offline (ISOKOHUB_OFFLINE_ENV_FILE) and a cwd without any .env, so the real
// server/.env and server/.env.offline are never read. No database is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readOfflineConfig } from "../../scripts/offline-config.js";
import { disableExternalProviders, offlineSecretProblems, OFFLINE_EXTERNAL_KEYS } from "../../src/config/offlineProviders.js";
import { imageKitConfigured, storeImage, uploadImageKitFile, deleteImageKitFile } from "../../src/services/imageKit.js";

const serverDir = fileURLToPath(new URL("../..", import.meta.url));
const moduleUrl = (rel) => pathToFileURL(path.join(serverDir, rel)).href;

const SECRETS = {
  JWT_SECRET: "offline-jwt-secret-aaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  PLATFORM_SECRET_KEY: "offline-platform-key-bbbbbbbbbbbbbbbbbbbbbbbbbb",
  PLATFORM_JWT_SECRET: "offline-platform-jwt-cccccccccccccccccccccccccc",
};
const LOCAL_DB = "postgresql://isokohub_local_user:localpw@127.0.0.1:5432/isokohub_local";
const BASE_OFFLINE = { NODE_ENV: "development", DATABASE_URL: LOCAL_DB, DIRECT_URL: LOCAL_DB, CLIENT_URL: "http://localhost:5173", ...SECRETS };
// Distinctive fake values: tests assert none of them is ever printed.
const EXTERNAL = {
  BREVO_API_KEY: "fake-brevo-key-value-0001",
  BREVO_SENDER_EMAIL: "fake-sender-0002@example.test",
  BREVO_SENDER_NAME: "FakeSenderName0003",
  GOOGLE_CLIENT_ID: "fake-google-id-0004.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "fake-google-secret-0005",
  GOOGLE_CALLBACK_URL: "http://localhost:3001/api/v1/auth/google/callback",
  IMAGEKIT_PUBLIC_KEY: "fake-ik-public-0006",
  IMAGEKIT_PRIVATE_KEY: "fake-ik-private-0007",
  IMAGEKIT_URL_ENDPOINT: "https://ik.imagekit.io/fake0008",
};
const without = (obj, prefix) => Object.fromEntries(Object.entries(obj).filter(([k]) => !k.startsWith(prefix)));

// Child process: block every network path, load config and the provider modules, use them.
const PROBE = `
import http from "node:http"; import https from "node:https"; import net from "node:net"; import tls from "node:tls";
import fs from "node:fs/promises"; import path from "node:path"; import os from "node:os";
const contacts = [];
globalThis.fetch = async (url) => { contacts.push("fetch " + String(url)); throw new Error("network blocked by test"); };
for (const [mod, name, fns] of [[http, "http", ["request", "get"]], [https, "https", ["request", "get"]], [net, "net", ["connect", "createConnection"]], [tls, "tls", ["connect"]]]) {
  for (const fn of fns) mod[fn] = () => { contacts.push(name + "." + fn); throw new Error("network blocked by test"); };
}
const { config } = await import(process.env.T_ENV_URL);
const result = { providers: config.providers, isOffline: config.isOffline, brevo: config.brevo.enabled, google: config.google.enabled };
if (process.env.T_USE_PROVIDERS === "1") {
  const email = await import(process.env.T_EMAIL_URL);
  const ik = await import(process.env.T_IK_URL);
  await import(process.env.T_GOOGLE_URL);
  result.imageKit = ik.imageKitConfigured();
  result.leftover = ${JSON.stringify(OFFLINE_EXTERNAL_KEYS)}.filter((k) => process.env[k] !== undefined);
  result.verification = await email.sendVerificationCode({ id: 1, email: "user@example.test", name: "User" }, "482913");
  result.reset = await email.sendPasswordResetCode({ id: 1, email: "user@example.test", name: "User" }, "771204");
  result.notice = await email.sendNotice({ email: "user@example.test", name: "User" }, { kind: "notice", subject: "Notice", heading: "Notice", lines: ["Hello"] });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "isokohub-offline-"));
  const file = path.join(dir, "photo.png"); await fs.writeFile(file, "x");
  result.stored = await ik.storeImage({ path: file, filename: "local-photo.png", originalname: "photo.png", mimetype: "image/png" }, "profiles");
  result.deleted = await ik.deleteImageKitFile("ik-file-from-earlier");
  await fs.rm(dir, { recursive: true, force: true });
}
result.contacts = contacts;
console.log("RESULT " + JSON.stringify(result));
`;

function runConfig({ offlineFile, env = {}, useProviders = false, offlineFileName = ".env.offline" } = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "isokohub-d2-"));
  const cfgDir = path.join(work, "cfg");
  const cwd = path.join(work, "cwd"); // no .env here, so dotenv's default load finds nothing
  fs.mkdirSync(cfgDir); fs.mkdirSync(cwd);
  const childEnv = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: os.tmpdir(), TMP: os.tmpdir(),
    T_ENV_URL: moduleUrl("src/config/env.js"),
    T_EMAIL_URL: moduleUrl("src/services/email/emailService.js"),
    T_IK_URL: moduleUrl("src/services/imageKit.js"),
    T_GOOGLE_URL: moduleUrl("src/services/googleOAuth.js"),
    T_USE_PROVIDERS: useProviders ? "1" : "0",
    ...env,
  };
  if (offlineFile) {
    const file = path.join(cfgDir, offlineFileName);
    fs.writeFileSync(file, Object.entries(offlineFile).map(([k, v]) => `${k}=${v}`).join("\n"));
    childEnv.ISOKOHUB_ENV = "offline";
    childEnv.ISOKOHUB_OFFLINE_ENV_FILE = file;
  }
  try {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", PROBE], { cwd, env: childEnv, encoding: "utf8", timeout: 30_000 });
    const output = `${r.stdout}${r.stderr}`;
    const line = r.stdout.split(/\r?\n/).find((l) => l.startsWith("RESULT "));
    return { status: r.status, output, result: line ? JSON.parse(line.slice(7)) : null };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function assertNoValuesPrinted(output) {
  for (const value of [...Object.values(EXTERNAL).filter((v) => !v.startsWith("http://localhost")), ...Object.values(SECRETS), "localpw"]) {
    assert.ok(!output.includes(value), "a secret or external-service value was printed");
  }
}

const OFFLINE_PROVIDERS = { email: "local-console", storage: "local-disk", googleSignIn: "disabled" };

test("1. offline startup succeeds without Brevo credentials", () => {
  const r = runConfig({ offlineFile: { ...BASE_OFFLINE, ...without(EXTERNAL, "BREVO_") } });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.result.providers, OFFLINE_PROVIDERS);
  assert.equal(r.result.brevo, false);
});

test("2. offline startup succeeds without Google credentials", () => {
  const r = runConfig({ offlineFile: { ...BASE_OFFLINE, ...without(EXTERNAL, "GOOGLE_") } });
  assert.equal(r.status, 0, r.output);
  assert.equal(r.result.google, false);
});

test("3. offline startup succeeds without ImageKit credentials (and with no external settings at all)", () => {
  let r = runConfig({ offlineFile: { ...BASE_OFFLINE, ...without(EXTERNAL, "IMAGEKIT_") } });
  assert.equal(r.status, 0, r.output);
  r = runConfig({ offlineFile: BASE_OFFLINE, useProviders: true });
  assert.equal(r.status, 0, r.output);
  assert.equal(r.result.imageKit, false);
  assert.doesNotMatch(r.output, /ignoring external-service settings/);
});

test("offline ignores external settings that are present: local providers are selected on purpose, names only are reported", () => {
  const r = runConfig({ offlineFile: { ...BASE_OFFLINE, ...EXTERNAL }, useProviders: true });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.result.providers, OFFLINE_PROVIDERS);
  assert.equal(r.result.brevo, false);
  assert.equal(r.result.google, false);
  assert.equal(r.result.imageKit, false);
  assert.deepEqual(r.result.leftover, [], "external settings must be removed from the process environment");
  assert.match(r.output, /Offline mode: ignoring external-service settings in \.env\.offline \(BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_CALLBACK_URL, IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY, IMAGEKIT_URL_ENDPOINT\)/);
  assertNoValuesPrinted(r.output);
});

test("4. local email works offline: codes and notices are captured and reported as NOT sent", () => {
  const r = runConfig({ offlineFile: { ...BASE_OFFLINE, ...EXTERNAL }, useProviders: true });
  assert.equal(r.status, 0, r.output);
  for (const key of ["verification", "reset", "notice"]) {
    assert.equal(r.result[key].via, "console", `${key} must be captured locally`);
    assert.equal(r.result[key].providerMessageId, null);
  }
  assert.match(r.output, /\[email: offline local capture, NOT sent\] To: user@example\.test/);
  assert.match(r.output, /482913/, "the verification code is readable in the local capture");
  assert.match(r.output, /771204/, "the password-reset code is readable in the local capture");
});

test("5. local file storage works offline and never reaches ImageKit", () => {
  const r = runConfig({ offlineFile: { ...BASE_OFFLINE, ...EXTERNAL }, useProviders: true });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.result.stored, { url: "/uploads/local-photo.png", fileId: null, provider: "LOCAL" });
  assert.deepEqual(r.result.deleted, { deleted: false, reason: "OFFLINE" });
  assert.match(r.output, /\[storage: offline\] An ImageKit file was NOT deleted/);
});

test("9. no external service is contacted when offline starts and uses its providers", () => {
  const r = runConfig({ offlineFile: { ...BASE_OFFLINE, ...EXTERNAL }, useProviders: true });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(r.result.contacts, []);
});

test("6. a missing, placeholder or short offline security secret stops startup with a clear message", () => {
  for (const name of Object.keys(SECRETS)) {
    const missing = { ...BASE_OFFLINE }; delete missing[name];
    let r = runConfig({ offlineFile: missing });
    assert.equal(r.status, 1, `${name} missing must fail`);
    assert.equal(r.result, null);
    assert.match(r.output, /Configuration error in server\/\.env\.offline:/);
    assert.match(r.output, new RegExp(`${name} is required in \\.env\\.offline \\(offline security secret\\)`));
    assertNoValuesPrinted(r.output);

    r = runConfig({ offlineFile: { ...BASE_OFFLINE, [name]: "REPLACE_WITH_A_SECRET_OF_AT_LEAST_32_CHARACTERS" } });
    assert.equal(r.status, 1);
    assert.match(r.output, new RegExp(`${name} in \\.env\\.offline still has its template placeholder`));

    r = runConfig({ offlineFile: { ...BASE_OFFLINE, [name]: "short-secret" } });
    assert.equal(r.status, 1);
    assert.match(r.output, new RegExp(`${name} in \\.env\\.offline must be at least 32 characters`));
  }
  // The launcher's own check (npm run dev:offline) refuses the same file before starting.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isokohub-d2-launcher-"));
  try {
    const missing = { ...BASE_OFFLINE }; delete missing.PLATFORM_JWT_SECRET;
    fs.writeFileSync(path.join(dir, ".env.offline"), Object.entries(missing).map(([k, v]) => `${k}=${v}`).join("\n"));
    assert.throws(() => readOfflineConfig(dir), /PLATFORM_JWT_SECRET/);
    fs.writeFileSync(path.join(dir, ".env.offline"), Object.entries(BASE_OFFLINE).map(([k, v]) => `${k}=${v}`).join("\n"));
    assert.doesNotThrow(() => readOfflineConfig(dir), "the launcher needs no Brevo, Google or ImageKit settings");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("offline configuration must come from a file named .env.offline", () => {
  const r = runConfig({ offlineFile: BASE_OFFLINE, offlineFileName: ".env" });
  assert.equal(r.status, 1);
  assert.match(r.output, /ISOKOHUB_OFFLINE_ENV_FILE must name a file called \.env\.offline/);
});

test("7. production still enforces its provider configuration and can never run offline", () => {
  const prod = {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://user:pass@ep-prod-pooler.eu-west-2.aws.neon.tech/IsokoHub?sslmode=require",
    DIRECT_URL: "postgresql://user:pass@ep-prod.eu-west-2.aws.neon.tech/IsokoHub?sslmode=require",
    CLIENT_URL: "https://frontend.example.test",
    ...SECRETS,
  };
  let r = runConfig({ env: prod });
  assert.equal(r.status, 1);
  assert.match(r.output, /BREVO_API_KEY and BREVO_SENDER_EMAIL are required in production/);

  r = runConfig({ env: { ...prod, BREVO_API_KEY: EXTERNAL.BREVO_API_KEY, BREVO_SENDER_EMAIL: EXTERNAL.BREVO_SENDER_EMAIL } });
  assert.equal(r.status, 0, r.output);
  assert.equal(r.result.isOffline, false);
  assert.equal(r.result.providers.email, "brevo");

  r = runConfig({ offlineFile: { ...BASE_OFFLINE, NODE_ENV: "production" } });
  assert.equal(r.status, 1);
  assert.match(r.output, /ISOKOHUB_ENV=offline cannot be combined with NODE_ENV=production/);
});

test("8. online development behaviour is unchanged: external providers are used when configured", () => {
  const dev = { NODE_ENV: "development", DATABASE_URL: "postgresql://dev:pw@127.0.0.1:5432/isokohub_dev", CLIENT_URL: "http://localhost:5173", JWT_SECRET: SECRETS.JWT_SECRET };
  let r = runConfig({ env: { ...dev, ...EXTERNAL } });
  assert.equal(r.status, 0, r.output);
  assert.equal(r.result.isOffline, false);
  assert.equal(r.result.brevo, true);
  assert.equal(r.result.google, true);
  assert.deepEqual(r.result.providers, { email: "brevo", storage: "imagekit-or-local", googleSignIn: "enabled" });
  assert.doesNotMatch(r.output, /Offline mode/);

  r = runConfig({ env: dev });
  assert.equal(r.status, 0, r.output);
  assert.equal(r.result.brevo, false);
  assert.equal(r.result.providers.email, "console");
});

test("offline provider helpers: names only, secrets checked by name", () => {
  const env = { ...EXTERNAL, BREVO_SENDER_NAME: "   ", OTHER: "kept" };
  const ignored = disableExternalProviders(env);
  assert.ok(!ignored.includes("BREVO_SENDER_NAME"), "blank values are not reported as set");
  assert.equal(ignored.length, OFFLINE_EXTERNAL_KEYS.length - 1);
  assert.deepEqual(Object.keys(env), ["OTHER"]);
  assert.deepEqual(offlineSecretProblems(SECRETS), []);
  assert.equal(offlineSecretProblems({}).length, 3);
});

test("in-process: ImageKit stays off in offline mode even if its keys are present", async (t) => {
  const keys = ["ISOKOHUB_ENV", "NODE_ENV", "IMAGEKIT_PUBLIC_KEY", "IMAGEKIT_PRIVATE_KEY", "IMAGEKIT_URL_ENDPOINT"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const originalFetch = globalThis.fetch;
  const calls = [];
  t.after(() => {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async (url) => { calls.push(String(url)); throw new Error("blocked"); };
  Object.assign(process.env, { ISOKOHUB_ENV: "offline", NODE_ENV: "development", IMAGEKIT_PUBLIC_KEY: "p", IMAGEKIT_PRIVATE_KEY: "k", IMAGEKIT_URL_ENDPOINT: "https://ik.imagekit.io/x" });
  assert.equal(imageKitConfigured(), false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isokohub-d2-ik-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = { path: path.join(dir, "a.png"), filename: "a.png", originalname: "a.png", mimetype: "image/png" };
  fs.writeFileSync(file.path, "x");
  assert.deepEqual(await storeImage(file, "profiles"), { url: "/uploads/a.png", fileId: null, provider: "LOCAL" });
  assert.ok(fs.existsSync(file.path), "the local file is kept, not deleted");
  await assert.rejects(() => uploadImageKitFile(file, "profiles"), { code: "IMAGEKIT_DISABLED_OFFLINE" });
  assert.deepEqual(await deleteImageKitFile("ik-1"), { deleted: false, reason: "OFFLINE" });
  assert.deepEqual(calls, []);
});
