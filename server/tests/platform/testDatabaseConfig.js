function normalizedHost(raw, label) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${label} is not a valid database URL.`);
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error(`${label} must use a PostgreSQL URL.`);
  }
  return url.hostname.replace(/-pooler(?=\.|$)/i, "");
}

export function validateTestDatabaseUrl({ testUrl, normalUrls = [], databaseName = "IsokoHub" }) {
  // These checks validate URL shape and separate endpoints, not Neon branch identity.
  if (databaseName !== "IsokoHub" && !/^platform_test_[a-z0-9_]{1,48}$/i.test(databaseName)) {
    throw new Error("A non-default test database name must use the platform_test_ prefix.");
  }

  if (typeof testUrl !== "string" || !testUrl.trim()) {
    throw new Error("PLATFORM_TEST_DATABASE_URL is required; normal database URLs are never used as a fallback.");
  }

  let url;
  try {
    url = new URL(testUrl);
  } catch {
    throw new Error("PLATFORM_TEST_DATABASE_URL is not a valid database URL.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("PLATFORM_TEST_DATABASE_URL must use a PostgreSQL URL.");
  }
  if (/-pooler(?:\.|$)/i.test(url.hostname)) {
    throw new Error("PLATFORM_TEST_DATABASE_URL must use a direct, non-pooled endpoint.");
  }

  let actualDatabase;
  try {
    actualDatabase = decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new Error("PLATFORM_TEST_DATABASE_URL has an invalid database name.");
  }
  if (actualDatabase !== databaseName) {
    throw new Error(`PLATFORM_TEST_DATABASE_URL must target database ${databaseName}.`);
  }

  const testHost = normalizedHost(testUrl, "PLATFORM_TEST_DATABASE_URL");
  for (const [index, raw] of normalUrls.entries()) {
    if (!raw) continue;
    const sharedHost = normalizedHost(raw, `Normal database URL ${index + 1}`);
    if (testHost === sharedHost) {
      throw new Error("PLATFORM_TEST_DATABASE_URL must not use a normal application database endpoint.");
    }
  }

  return { host: url.hostname, database: actualDatabase };
}
