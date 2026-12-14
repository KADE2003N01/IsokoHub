const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

function hostOf(raw) {
  try { return new URL(raw).hostname.toLowerCase().replace(/-pooler(?=\.|$)/, ""); }
  catch { return null; }
}

function safeName(raw) {
  try {
    const name = decodeURIComponent(new URL(raw).pathname.slice(1));
    return name.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 63) || "UNKNOWN";
  } catch { return "UNKNOWN"; }
}

// Local database names reserved for isolated test runs (scripts/db-localtest.js, test harness).
const LOCAL_TEST_NAME = /^(isokohub_local_test[a-z0-9_]*|platform_test_[a-z0-9_]{1,48})$/i;

/**
 * Classifies the database a process is about to use. Values:
 *   PRODUCTION   a NODE_ENV=production process on a remote (non-loopback), non-testing database.
 *                When PRODUCTION_DB_ENDPOINT is also set it must match. A production process on
 *                a loopback, test-named or testing-URL database, or a mismatched endpoint, is
 *                UNKNOWN (fails safe), never TESTING or DEVELOPMENT.
 *   OFFLINE      ISOKOHUB_ENV=offline + loopback + isokohub_local
 *   TESTING      a configured testing endpoint, or a loopback database reserved for tests
 *   DEVELOPMENT  any other loopback database used without offline mode (shown in the
 *                operations CLI as "CONNECTED LOCAL", decision D-14 a)
 *   UNKNOWN      everything else. Sync, backup and restore refuse to run against UNKNOWN.
 * isokohub_local without offline mode stays UNKNOWN: the offline workspace database is
 * only ever used through npm run dev:offline.
 */
export function classifyDatabaseUrl(raw, { offline = false, productionEndpoint = "", testingUrls = [], production = false } = {}) {
  let url;
  try { url = new URL(raw); } catch { return { environment: "UNKNOWN", databaseType: "Unknown", databaseName: "UNKNOWN", host: "UNKNOWN", port: null }; }
  const host = url.hostname.toLowerCase();
  const endpoint = host.replace(/-pooler(?=\.|$)/, "").split(".")[0];
  const databaseName = safeName(raw);
  let environment = "UNKNOWN";
  if (offline && LOOPBACK.has(host) && databaseName === "isokohub_local") environment = "OFFLINE";
  else if (productionEndpoint && endpoint === productionEndpoint.toLowerCase().replace(/-pooler$/, "")) environment = "PRODUCTION";
  else if (production) {
    // A production process is never classified TESTING or DEVELOPMENT: anything ambiguous is UNKNOWN.
    const ambiguous = productionEndpoint || LOOPBACK.has(host) || LOCAL_TEST_NAME.test(databaseName) || testingUrls.some((candidate) => hostOf(candidate) === hostOf(raw));
    environment = ambiguous ? "UNKNOWN" : "PRODUCTION";
  }
  else if (testingUrls.some((candidate) => hostOf(candidate) === hostOf(raw))) environment = "TESTING";
  else if (LOOPBACK.has(host) && LOCAL_TEST_NAME.test(databaseName)) environment = "TESTING";
  else if (LOOPBACK.has(host) && databaseName !== "isokohub_local") environment = "DEVELOPMENT";
  return {
    environment,
    databaseType: environment === "OFFLINE" ? "Local PostgreSQL" : host.endsWith(".neon.tech") ? "Neon PostgreSQL" : "PostgreSQL",
    databaseName,
    host: host.replace(/[^a-zA-Z0-9.:-]/g, "").slice(0, 253) || "UNKNOWN",
    port: Number(url.port || 5432),
  };
}
