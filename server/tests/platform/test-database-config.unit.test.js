import assert from "node:assert/strict";
import { test } from "node:test";
import { validateTestDatabaseUrl } from "./testDatabaseConfig.js";

const directTestUrl = "postgresql://ep-test.c-1.aws.neon.tech/IsokoHub?sslmode=require";

test("requires an explicit direct test URL and never falls back to normal URLs", () => {
  assert.throws(
    () => validateTestDatabaseUrl({ normalUrls: ["postgresql://ep-app.c-1.aws.neon.tech/IsokoHub"] }),
    /PLATFORM_TEST_DATABASE_URL is required/,
  );
  assert.throws(
    () => validateTestDatabaseUrl({ testUrl: "postgresql://ep-test-pooler.c-1.aws.neon.tech/IsokoHub" }),
    /direct, non-pooled/,
  );
});

test("requires the intended database and a host separate from normal application URLs", () => {
  assert.throws(
    () => validateTestDatabaseUrl({ testUrl: directTestUrl.replace("/IsokoHub", "/postgres") }),
    /must target database IsokoHub/,
  );
  assert.throws(
    () => validateTestDatabaseUrl({
      testUrl: "postgresql://ep-app.c-1.aws.neon.tech/IsokoHub",
      normalUrls: ["postgresql://ep-app-pooler.c-1.aws.neon.tech/IsokoHub"],
    }),
    /normal application database endpoint/,
  );
});

test("accepts a direct test endpoint distinct from normal application endpoints", () => {
  assert.deepEqual(
    validateTestDatabaseUrl({
      testUrl: directTestUrl,
      normalUrls: [
        "postgresql://ep-app-pooler.c-1.aws.neon.tech/IsokoHub",
        "postgresql://ep-app.c-1.aws.neon.tech/IsokoHub",
      ],
    }),
    { host: "ep-test.c-1.aws.neon.tech", database: "IsokoHub" },
  );
});

test("allows only explicitly named platform_test_ databases for disposable runs", () => {
  const databaseName = "platform_test_run_abc123";
  assert.deepEqual(
    validateTestDatabaseUrl({
      testUrl: directTestUrl.replace("/IsokoHub", `/${databaseName}`),
      databaseName,
    }),
    { host: "ep-test.c-1.aws.neon.tech", database: databaseName },
  );
  assert.throws(
    () => validateTestDatabaseUrl({ testUrl: directTestUrl, databaseName: "production" }),
    /must use the platform_test_ prefix/,
  );
});
