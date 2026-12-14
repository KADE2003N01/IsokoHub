import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { classifyDatabaseUrl } from "../../src/config/databaseTarget.js";
import { readOfflineConfig } from "../../scripts/offline-config.js";

test("database identity classifies only configured Neon endpoints and explicit offline mode", () => {
  const production = classifyDatabaseUrl("postgresql://hidden:secret@ep-prod.neon.tech/IsokoHub", {
    productionEndpoint: "ep-prod",
    testingUrls: ["postgresql://test:hidden@ep-test-pooler.neon.tech/IsokoHub"],
  });
  const testing = classifyDatabaseUrl("postgresql://hidden:secret@ep-test.neon.tech/IsokoHub", {
    productionEndpoint: "ep-prod",
    testingUrls: ["postgresql://test:hidden@ep-test-pooler.neon.tech/IsokoHub"],
  });
  const offline = classifyDatabaseUrl("postgresql://local:hidden@127.0.0.1:5432/isokohub_local", { offline: true });
  const unselectedLocal = classifyDatabaseUrl("postgresql://local:hidden@127.0.0.1:5432/isokohub_local");

  assert.equal(production.environment, "PRODUCTION");
  assert.equal(testing.environment, "TESTING");
  assert.equal(offline.environment, "OFFLINE");
  assert.equal(unselectedLocal.environment, "UNKNOWN");
  assert.equal(offline.databaseName, "isokohub_local");
  assert.equal(JSON.stringify({ production, testing, offline }).includes("secret"), false);
});

test("offline target reads .env.offline only and rejects remote database URLs", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isokohub-env-select-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const secrets = ["a".repeat(40), "b".repeat(40), "c".repeat(40)];
  const valid = [
    "NODE_ENV=development",
    "DATABASE_URL=postgresql://local_user:local_password@127.0.0.1:5432/isokohub_local",
    "DIRECT_URL=postgresql://local_user:local_password@127.0.0.1:5432/isokohub_local",
    `JWT_SECRET=${secrets[0]}`,
    `PLATFORM_SECRET_KEY=${secrets[1]}`,
    `PLATFORM_JWT_SECRET=${secrets[2]}`,
  ].join("\n");
  fs.writeFileSync(path.join(dir, ".env"), "DATABASE_URL=postgresql://hidden:secret@ep-prod.neon.tech/IsokoHub\n");
  assert.throws(() => readOfflineConfig(dir), /\.env\.offline is missing/);

  fs.writeFileSync(path.join(dir, ".env.offline"), valid);
  assert.equal(readOfflineConfig(dir).target.databaseName, "isokohub_local");
  fs.writeFileSync(path.join(dir, ".env.offline"), valid.replace("127.0.0.1:5432/isokohub_local", "ep-prod.neon.tech/IsokoHub"));
  assert.throws(() => readOfflineConfig(dir), /must target loopback PostgreSQL database isokohub_local/);
});

test("a NODE_ENV=production process is PRODUCTION on a remote database without needing PRODUCTION_DB_ENDPOINT, and fails safe otherwise", () => {
  const remote = "postgresql://hidden:secret@ep-prod-pooler.neon.tech/IsokoHub";
  assert.equal(classifyDatabaseUrl(remote, { production: true }).environment, "PRODUCTION");
  assert.equal(classifyDatabaseUrl(remote, { production: true, productionEndpoint: "ep-prod" }).environment, "PRODUCTION");
  assert.equal(classifyDatabaseUrl(remote, { production: true, productionEndpoint: "ep-other" }).environment, "UNKNOWN", "mismatched endpoint");
  assert.equal(classifyDatabaseUrl(remote, { production: true, testingUrls: ["postgresql://t:h@ep-prod.neon.tech/x"] }).environment, "UNKNOWN", "a production process never becomes TESTING");
  assert.equal(classifyDatabaseUrl("postgresql://u:p@127.0.0.1:5432/isokohub_dev", { production: true }).environment, "UNKNOWN", "loopback");
  assert.equal(classifyDatabaseUrl("postgresql://u:p@db.example.com:5432/isokohub_local_test_x", { production: true }).environment, "UNKNOWN", "test-named");
  assert.equal(classifyDatabaseUrl(remote).environment, "UNKNOWN", "not production, no endpoint: unchanged");
});
