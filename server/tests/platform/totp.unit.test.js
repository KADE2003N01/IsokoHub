// Unit tests (no database, no API): TOTP maths against RFC 6238, the drift window,
// otpauth URL, secret encryption, recovery-code and enrolment-PIN hashing.
import crypto from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.PLATFORM_SECRET_KEY = crypto.randomBytes(32).toString("base64url");
process.env.PLATFORM_JWT_SECRET = crypto.randomBytes(32).toString("base64url");
// Never a real database: these tests make no queries, and must not be able to.
process.env.DATABASE_URL = "postgresql://unit:unit@localhost:5432/unit";
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.JWT_SECRET = crypto.randomBytes(32).toString("base64url");

const totp = await import("../../src/platform/auth/totp.js");
const pins = await import("../../src/platform/auth/enrollmentPin.js");
const { parseDurationHours } = await import("../../src/platform/auth/temporaryTwoFactor.js");
const { COMMANDS, masked, helpText, run } = await import("../../scripts/ops/cli.js");

test("RFC 6238 test vectors (SHA1, 8 digits)", () => {
  const secret = Buffer.from("12345678901234567890");
  for (const [time, code] of [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"], [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"]]) {
    assert.equal(totp.codeAt(secret, Math.floor(time / 30), 8), code, `t=${time}`);
  }
});

test("verifyCode accepts the current step and ±1 only, and returns the step", () => {
  const secret = totp.newSecret();
  const now = Date.UTC(2026, 11, 9, 12, 0, 15);
  const step = totp.currentStep(now);
  for (const d of [-1, 0, 1]) assert.equal(totp.verifyCode(secret, totp.codeAt(secret, step + d), now), step + d);
  for (const d of [-3, -2, 2, 3]) assert.equal(totp.verifyCode(secret, totp.codeAt(secret, step + d), now), null);
  for (const bad of ["", "12345", "1234567", "abcdef", null, undefined, 123456]) assert.equal(totp.verifyCode(secret, bad, now), null);
});

test("secrets: 160-bit, base32 round trip, encrypted at rest with integrity", () => {
  const secret = totp.newSecret();
  assert.equal(secret.length, 20);
  assert.deepEqual(totp.base32Decode(totp.base32Encode(secret)), secret);
  const stored = totp.encryptSecret(secret);
  assert.match(stored, /^v1\./);
  assert.ok(!stored.includes(totp.base32Encode(secret)));
  assert.deepEqual(totp.decryptSecret(stored), secret);
  const parts = stored.split(".");
  parts[3] = Buffer.from("tampered").toString("base64url");
  assert.throws(() => totp.decryptSecret(parts.join(".")));
});

test("otpauth URL: issuer IsokoHub, role label, standard parameters", () => {
  const u = new URL(totp.otpauthUrl(totp.newSecret(), "Platform Owner"));
  assert.equal(u.protocol, "otpauth:");
  assert.equal(decodeURIComponent(u.pathname.slice(1)), "IsokoHub:Platform Owner");
  assert.equal(u.searchParams.get("issuer"), "IsokoHub");
  assert.equal(u.searchParams.get("algorithm"), "SHA1");
  assert.equal(u.searchParams.get("digits"), "6");
  assert.equal(u.searchParams.get("period"), "30");
});

test("recovery codes and PINs: random, normalised, keyed hashes bound to the account", () => {
  const codes = totp.newRecoveryCodes(10);
  assert.equal(new Set(codes).size, 10);
  assert.equal(totp.hashRecoveryCode(1, codes[0]), totp.hashRecoveryCode(1, codes[0].toUpperCase().replace("-", " ")));
  assert.notEqual(totp.hashRecoveryCode(1, codes[0]), totp.hashRecoveryCode(2, codes[0]));

  const pin = pins.newPin();
  assert.match(pin, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(pins.hashPin(7, pin), pins.hashPin(7, pin.toLowerCase().replace(/-/g, " ")));
  assert.notEqual(pins.hashPin(7, pin), pins.hashPin(8, pin));
  assert.match(pins.hashPin(7, pin), /^[0-9a-f]{64}$/);
  const many = new Set(Array.from({ length: 2000 }, () => pins.newPin()));
  assert.equal(many.size, 2000);
});

test("temporary 2FA duration is limited to whole hours from 1 through 72", () => {
  assert.equal(parseDurationHours("1"), 1);
  assert.equal(parseDurationHours("72"), 72);
  for (const bad of [0, -1, 73, 1.5, "1.5", "abc", undefined]) {
    assert.throws(() => parseDurationHours(bad), { code: "INVALID_2FA_SUSPENSION_DURATION" });
  }
});

test("CLI redacts credentials and recovery codes while preserving order identifiers", () => {
  const result = masked({
    email: "owner@example.test",
    token: "jwt-secret",
    totp_secret_enc: "encrypted-secret",
    manualKey: "authenticator-secret",
    recoveryCodes: ["recovery-secret"],
    enrollmentPin: "one-time-pin",
    order: { code: "ISO-123" },
  }, true);
  assert.equal(result.email, "owner@example.test");
  assert.equal(result.token, "[redacted]");
  assert.equal(result.totp_secret_enc, "[redacted]");
  assert.equal(result.manualKey, "[redacted]");
  assert.equal(result.recoveryCodes, "[redacted]");
  assert.equal(result.enrollmentPin, "one-time-pin");
  assert.equal(result.order.code, "ISO-123");
});

test("CLI registry contains the requested management command groups and area help", () => {
  const required = [
    "customer:list", "customer:search", "customer:suspend",
    "vendor:application:review", "vendor:approve", "vendor:reject",
    "admin:appoint", "admin:permissions:update", "owner:2fa:temporary-disable",
    "admin:2fa:temporary-disable", "recruitment:vacancy:create", "recruitment:offers",
    "support:respond", "review:hide", "category:disable", "settings:update",
    "staff:invite", "staff:sessions:revoke",
  ];
  assert.deepEqual(required.filter((name) => !COMMANDS[name]), []);
  assert.match(helpText("Business staff"), /staff:permissions:update/);
  assert.match(helpText("Business staff"), /staff:suspend.*\[Owner code\]/);
  assert.match(helpText("admin"), /admin:list/);
  assert.doesNotMatch(helpText("admin"), /customer:list/);
});

test("Owner-authorized removal commands require the Owner code before invoking the service", async () => {
  const prompts = [];
  const errors = [];
  const answers = ["SUSPEND", "Test Operator", "security review"];
  let preflight;
  let ownerReady = 0;
  let invoked = false;
  let actor;
  const io = {
    isTTY: true,
    print() {},
    error: (message) => errors.push(message),
    ask: async (question) => (prompts.push(question), answers.shift()),
    askHidden: async (question) => (prompts.push(question), "owner-code"),
  };
  const deps = {
    svc: { staff: { suspend: async (receivedActor) => { invoked = true; actor = receivedActor; return { ok: true }; } } },
    hostLabel: () => "unit-test",
    preflight: async (options) => { preflight = options; },
    assertOwnerReady: async () => { ownerReady++; },
    ownerTerminalActor: async ({ ownerCode }) => ({ kind: "owner", ownerCode }),
    verifyReadOnly: async () => true,
  };

  const code = await run(["staff:suspend", "--business-id", "12", "--id", "3"], io, deps);
  assert.equal(code, 0, errors.join("\n"));
  assert.deepEqual(preflight, { needKeys: true });
  assert.equal(ownerReady, 1);
  assert.equal(invoked, true);
  assert.deepEqual(actor, { kind: "owner", ownerCode: "owner-code" });
  assert.ok(prompts.some((question) => question.includes("authenticator code")));
});

test("one-time Owner recovery codes cannot be emitted in JSON mode", async () => {
  const errors = [];
  let preflightCalled = false;
  const io = { isTTY: true, print() {}, error: (message) => errors.push(message) };
  const result = await run(["owner:recovery-codes:regenerate", "--json"], io, {
    preflight: async () => { preflightCalled = true; },
  });
  assert.equal(result, 1);
  assert.equal(preflightCalled, false);
  assert.match(errors.join("\n"), /cannot use --json/);

  const generatedCodes = ["ABCDE-FGHIJ", "KLMNP-QRSTU"];
  const answers = ["RECOVERY-CODES REGENERATE", "Test Operator", "replace compromised codes"];
  const output = [];
  const terminal = {
    isTTY: true,
    print: (message) => output.push(message),
    error: (message) => errors.push(message),
    ask: async () => answers.shift(),
    askHidden: async () => "owner-code",
  };
  await run(["owner:recovery-codes:regenerate"], terminal, {
    svc: { owner: { regenerateRecoveryCodes: async () => ({ recoveryCodes: generatedCodes, invalidated: 1 }) } },
    hostLabel: () => "unit-test",
    preflight: async () => {},
    assertOwnerReady: async () => {},
    ownerTerminalActor: async () => ({ kind: "owner" }),
  });
  assert.ok(generatedCodes.every((code) => output.join("\n").includes(code)));
});
