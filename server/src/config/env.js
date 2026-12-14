// Reads and checks every environment variable the API uses, once, at startup.
// Other modules import `config` from here instead of reading process.env directly.
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { classifyDatabaseUrl } from "./databaseTarget.js";
import { OFFLINE_PROVIDERS, disableExternalProviders, offlineSecretProblems } from "./offlineProviders.js";

const offline = process.env.ISOKOHUB_ENV === "offline";
const databaseWasInProcessEnvironment = Boolean(process.env.DATABASE_URL);
// Offline configuration always comes from a file named .env.offline: server/.env.offline, or
// (for isolated tests) another file of that exact name given in ISOKOHUB_OFFLINE_ENV_FILE.
const defaultOfflineFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.env.offline");
const requestedOfflineFile = process.env.ISOKOHUB_OFFLINE_ENV_FILE?.trim();
const offlineFile = requestedOfflineFile && path.basename(requestedOfflineFile) === ".env.offline"
  ? path.resolve(requestedOfflineFile)
  : defaultOfflineFile;
dotenv.config(offline ? { path: offlineFile, override: true } : undefined);
// D-2 Option A: offline selects local providers on purpose. External-service settings are
// removed before anything reads them (names are reported below, values never).
const ignoredOfflineSettings = offline ? disableExternalProviders(process.env) : [];

const isProduction = process.env.NODE_ENV === "production";
const problems = [];

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) problems.push(`${name} is not set`);
  return value || "";
}

function optional(name, fallback = "") {
  const value = process.env[name]?.trim() || "";
  // Catch values copied unchanged from .env.example.
  if (/^YOUR_/i.test(value)) {
    problems.push(`${name} still has its example placeholder; put the real value or leave it empty`);
    return fallback;
  }
  return value || fallback;
}

/** A duration such as "15m", "1h" or "30" (minutes), returned in minutes. */
function durationMinutes(name, fallback) {
  const raw = optional(name, fallback);
  const match = /^(\d+)\s*(m|min|h)?$/i.exec(raw);
  const value = match ? Number(match[1]) * (/^h$/i.test(match[2] || "") ? 60 : 1) : 0;
  if (!value) problems.push(`${name} must look like 15m or 1h`);
  return value;
}

/** A TCP port: a whole number 1–65535. Anything else is refused, so the API never lands on a random port. */
function portNumber(name, fallback) {
  const raw = optional(name, fallback);
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(value >= 1 && value <= 65535)) problems.push(`${name} must be a whole number from 1 to 65535 (got "${raw}")`);
  return value;
}

// CLIENT_URL may list several frontend addresses separated by commas, e.g.
// "https://isokohub.onrender.com,http://localhost:5173". All of them may call the API (CORS);
// the FIRST one is used to build links in emails and the page Google returns to.
const rawClientUrls = optional("CLIENT_URL", "http://localhost:5173")
  .split(",")
  .map((url) => url.trim())
  .filter(Boolean);
const clientUrls = [];
for (const rawUrl of rawClientUrls) {
  try {
    const url = new URL(rawUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) {
      problems.push("CLIENT_URL entries must be plain HTTP(S) origins without credentials, paths, query strings or fragments");
      continue;
    }
    clientUrls.push(url.origin);
  } catch {
    problems.push("CLIENT_URL must contain valid HTTP(S) frontend origins");
  }
}
if (!clientUrls.length) problems.push("CLIENT_URL must include at least one valid frontend origin");
const clientUrl = clientUrls[0] || "http://localhost:5173";
const databaseConfigSource = offline ? "server/.env.offline" : databaseWasInProcessEnvironment ? "process environment" : "server/.env";

export const config = {
  isProduction,
  isOffline: offline,
  // Which providers this process uses. Offline: always local (see offlineProviders.js).
  providers: null,
  environment: offline ? "offline" : (process.env.NODE_ENV || "development"),
  port: portNumber("PORT", "3001"),
  clientUrl,
  clientUrls,
  databaseUrl: required("DATABASE_URL"),
  databaseConfigSource,
  ignoredOfflineSettings, // setting NAMES only (D-2), never values
  databaseTarget: null,

  jwt: {
    secret: required("JWT_SECRET"),
    expiresIn: optional("JWT_EXPIRES_IN", "7d"),
  },

  // How long emailed secrets stay valid.
  expiry: {
    // The 6-digit email code (the OTP) used to confirm an email address.
    verifyCodeMinutes: durationMinutes("EMAIL_VERIFICATION_EXPIRES_IN", "15m"),
    // The 6-digit code emailed for a password reset.
    resetCodeMinutes: durationMinutes("PASSWORD_RESET_EXPIRES_IN", "10m"),
  },

  brevo: {
    apiKey: optional("BREVO_API_KEY"),
    senderEmail: optional("BREVO_SENDER_EMAIL"),
    senderName: optional("BREVO_SENDER_NAME", "IsokoHub"),
  },

  // Admin Portal. Two separate keys, both required for the portal (else it answers 503;
  // the rest of the app is unaffected):
  //   PLATFORM_SECRET_KEY  encrypts two-factor secrets and keys recovery-code / PIN hashes.
  //                        Changing it makes every enrolled authenticator unreadable.
  //   PLATFORM_JWT_SECRET  signs Admin Portal sign-in tickets and sessions only. Changing it
  //                        just signs everyone out of the portal.
  // JWT_SECRET keeps signing customer/vendor sessions: a leak of one key never opens the other side.
  platform: {
    secretKey: optional("PLATFORM_SECRET_KEY"),
    jwtSecret: optional("PLATFORM_JWT_SECRET"),
    sessionHours: 8,
    // Passkeys / security keys (WebAuthn). The relying-party id is the site's domain (no port);
    // origins are the exact page origins allowed to use them. Defaults come from CLIENT_URL.
    webauthn: {
      rpName: "IsokoHub Admin Portal",
      rpId: optional("WEBAUTHN_RP_ID", new URL(clientUrl).hostname),
      origins: optional("WEBAUTHN_ORIGINS", clientUrls.join(",")).split(",").map((s) => s.trim()).filter(Boolean),
    },
  },

  google: {
    clientId: optional("GOOGLE_CLIENT_ID"),
    clientSecret: optional("GOOGLE_CLIENT_SECRET"),
    // Must exactly match an "Authorized redirect URI" in Google Cloud Console.
    callbackUrl: optional("GOOGLE_CALLBACK_URL", "http://localhost:3001/api/v1/auth/google/callback"),
  },
};

config.databaseTarget = classifyDatabaseUrl(config.databaseUrl, {
  offline,
  productionEndpoint: process.env.PRODUCTION_DB_ENDPOINT || "",
  testingUrls: [process.env.TESTING_DATABASE_URL, process.env.TESTING_DIRECT_URL, process.env.PLATFORM_TEST_DATABASE_URL].filter(Boolean),
  production: isProduction && !offline,
});

// Offline workspace connections carry isokohub.workspace=OFFLINE, which the database's
// capture and mirror-protection triggers read (migration t_offline_capture). Only the offline
// workspace, or an isolated TESTING database simulating it, ever gets this setting.
const simulatesOffline = config.databaseTarget.environment === "TESTING" && process.env.ISOKOHUB_SYNC_ROLE === "OFFLINE";
if ((config.databaseTarget.environment === "OFFLINE" || simulatesOffline) && config.databaseUrl) {
  try {
    const u = new URL(config.databaseUrl);
    const options = u.searchParams.get("options") || "";
    if (!/isokohub\.workspace=/.test(options)) u.searchParams.set("options", `${options} -c isokohub.workspace=OFFLINE`.trim());
    process.env.DATABASE_URL = u.toString();
    config.databaseUrl = process.env.DATABASE_URL;
  } catch { /* an invalid URL is reported above */ }
}


if (offline) {
  if (requestedOfflineFile && offlineFile === defaultOfflineFile && path.resolve(requestedOfflineFile) !== defaultOfflineFile) {
    problems.push("ISOKOHUB_OFFLINE_ENV_FILE must name a file called .env.offline");
  }
  if (isProduction) problems.push("ISOKOHUB_ENV=offline cannot be combined with NODE_ENV=production");
  problems.push(...offlineSecretProblems(process.env));
  for (const [name, raw] of [["DATABASE_URL", config.databaseUrl], ["DIRECT_URL", process.env.DIRECT_URL || ""]]) {
    let url;
    try { url = new URL(raw); } catch { problems.push(`${name} must be a valid local PostgreSQL URL in .env.offline`); continue; }
    const db = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (!(["localhost", "127.0.0.1", "::1"].includes(url.hostname) && db === "isokohub_local")) {
      problems.push(`${name} in .env.offline must target local PostgreSQL database isokohub_local`);
    }
  }
}

// Brevo: a key without a sender (or the reverse) is a half-finished setup.
const brevo = config.brevo;
config.brevo.enabled = !offline && Boolean(brevo.apiKey && brevo.senderEmail);
if (Boolean(brevo.apiKey) !== Boolean(brevo.senderEmail)) {
  problems.push("Set both BREVO_API_KEY and BREVO_SENDER_EMAIL, or neither");
}
if (isProduction && !config.brevo.enabled) {
  problems.push("BREVO_API_KEY and BREVO_SENDER_EMAIL are required in production (emails cannot be sent otherwise)");
}
if (isProduction && clientUrls.some((url) => !url.startsWith("https://"))) {
  problems.push("Every CLIENT_URL origin must use HTTPS in production");
}
if (brevo.senderEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(brevo.senderEmail)) {
  problems.push("BREVO_SENDER_EMAIL must be a valid email address");
}

// Google sign-in is optional: the button is hidden unless both values are set.
const google = config.google;
config.google.enabled = !offline && Boolean(google.clientId && google.clientSecret);
if (Boolean(google.clientId) !== Boolean(google.clientSecret)) {
  problems.push("Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither");
}

// Not fatal (the rest of the app works), but Google would redirect to a page that doesn't exist.
const CALLBACK_PATH = "/api/v1/auth/google/callback";
if (config.google.enabled && !config.google.callbackUrl.endsWith(CALLBACK_PATH)) {
  console.warn(`Warning: GOOGLE_CALLBACK_URL should end with ${CALLBACK_PATH} (local: http://localhost:3001${CALLBACK_PATH}). Google sign-in will fail until it does.`);
}

// Keys are never printed. 32+ characters each (e.g. 32 random bytes as base64url = 43 characters).
const platform = config.platform;
config.platform.enabled = Boolean(platform.secretKey && platform.jwtSecret);
if (Boolean(platform.secretKey) !== Boolean(platform.jwtSecret)) {
  problems.push("Set both PLATFORM_SECRET_KEY and PLATFORM_JWT_SECRET, or neither (the Admin Portal needs both)");
}
for (const [name, value] of [["PLATFORM_SECRET_KEY", platform.secretKey], ["PLATFORM_JWT_SECRET", platform.jwtSecret]]) {
  if (value && value.length < 32) problems.push(`${name} must be at least 32 characters (generate 32 random bytes)`);
}
const keys = [config.jwt.secret, platform.secretKey, platform.jwtSecret].filter(Boolean);
if (new Set(keys).size !== keys.length) {
  problems.push("JWT_SECRET, PLATFORM_SECRET_KEY and PLATFORM_JWT_SECRET must all be different");
}
if (isProduction && !config.platform.enabled) {
  problems.push("PLATFORM_SECRET_KEY and PLATFORM_JWT_SECRET are required in production (Admin Portal)");
}

if (isProduction && config.jwt.secret.length < 32) {
  problems.push("JWT_SECRET must be at least 32 characters in production");
}

// A local DATABASE_URL with NODE_ENV=production is a contradictory configuration:
// it would bind to 0.0.0.0 (Render mode) while pointing at a local database.
// This catches accidental NODE_ENV=production in .env.local-test or similar files.
if (isProduction && config.databaseTarget.environment === "OFFLINE") {
  problems.push("NODE_ENV=production is not allowed when DATABASE_URL targets a local offline database");
}
if (isProduction) {
  const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
  try {
    if (localHosts.has(new URL(config.databaseUrl).hostname)) {
      problems.push("NODE_ENV=production is not allowed when DATABASE_URL targets a local database");
    }
  } catch { /* malformed URL already reported by required() */ }
}

config.providers = offline
  ? { ...OFFLINE_PROVIDERS }
  : { email: config.brevo.enabled ? "brevo" : "console", storage: "imagekit-or-local", googleSignIn: config.google.enabled ? "enabled" : "disabled" };
if (ignoredOfflineSettings.length) {
  console.warn(`Offline mode: ignoring external-service settings in .env.offline (${ignoredOfflineSettings.join(", ")}). Email is captured in this console and not sent, images are stored on local disk, Google sign-in is off.`);
}

// Only variable NAMES are printed, never their values.
if (problems.length) {
  console.error(offline
    ? "Configuration error in server/.env.offline:"
    : "Configuration error in server/.env (or the host's environment variables):");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
