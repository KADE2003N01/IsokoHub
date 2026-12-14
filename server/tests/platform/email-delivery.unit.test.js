import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { EmailDeliveryError, sendWithBrevo } from "../../src/services/email/brevoClient.js";

const configEnv = (overrides = {}) => ({
  ...process.env,
  NODE_ENV: "production",
  PORT: "3001",
  DATABASE_URL: "postgresql://user:pass@ep-prod-pooler.eu-west-2.aws.neon.tech/IsokoHub?sslmode=require",
  DIRECT_URL: "postgresql://user:pass@ep-prod.eu-west-2.aws.neon.tech/IsokoHub?sslmode=require",
  JWT_SECRET: "j".repeat(40),
  PLATFORM_SECRET_KEY: "p".repeat(40),
  PLATFORM_JWT_SECRET: "q".repeat(40),
  BREVO_API_KEY: "unit-test-key",
  BREVO_SENDER_EMAIL: "sender@example.test",
  CLIENT_URL: "https://frontend.example.test",
  ...overrides,
});

test("Brevo success returns its provider message id and sends the expected message", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => ({ messageId: "provider-message-123" }) };
  };
  try {
    const messageId = await sendWithBrevo({
      apiKey: "test-key",
      sender: { email: "sender@example.test", name: "IsokoHub" },
      to: { email: "recipient@example.test", name: "Recipient" },
      subject: "Invitation",
      html: "<p>Invitation</p>",
      text: "Invitation",
    });
    assert.equal(messageId, "provider-message-123");
    assert.equal(request.url, "https://api.brevo.com/v3/smtp/email");
    assert.equal(request.options.headers["api-key"], "test-key");
    assert.equal(JSON.parse(request.options.body).to[0].email, "recipient@example.test");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Brevo failures expose a safe code, not provider response details", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ code: "invalid_parameter", message: "provider-internal-detail" }),
  });
  try {
    await assert.rejects(
      sendWithBrevo({ apiKey: "test-key", sender: {}, to: {}, subject: "", html: "", text: "" }),
      (error) => error instanceof EmailDeliveryError
        && error.code === "BREVO_INVALID_PARAMETER"
        && !error.message.includes("provider-internal-detail")
        && !error.message.includes("test-key"),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("production email URLs and sender addresses are validated without printing values", () => {
  const run = (overrides) => spawnSync(
    process.execPath,
    ["--input-type=module", "-e", "await import('./src/config/env.js'); console.log('CONFIG_OK')"],
    { cwd: new URL("../..", import.meta.url), env: configEnv(overrides), encoding: "utf8" },
  );
  let result = run({});
  assert.match(result.stdout, /CONFIG_OK/);

  result = run({ CLIENT_URL: "http://frontend.example.test" });
  assert.match(`${result.stdout}${result.stderr}`, /Every CLIENT_URL origin must use HTTPS/);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /frontend\.example\.test/);

  result = run({ CLIENT_URL: "https://frontend.example.test/path" });
  assert.match(`${result.stdout}${result.stderr}`, /plain HTTP\(S\) origins/);

  result = run({ BREVO_SENDER_EMAIL: "not-an-email" });
  assert.match(`${result.stdout}${result.stderr}`, /BREVO_SENDER_EMAIL must be a valid email address/);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /not-an-email/);
});
