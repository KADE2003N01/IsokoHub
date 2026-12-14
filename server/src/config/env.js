// Reads and checks every environment variable the API uses, once, at startup.
// Other modules import `config` from here instead of reading process.env directly.
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { classifyDatabaseUrl } from "./databaseTarget.js";

const offline = process.env.ISOKOHUB_ENV === "offline";
const databaseWasInProcessEnvironment = Boolean(process.env.DATABASE_URL);
dotenv.config(offline
  ? { path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.env.offline"), override: true }
  : undefined);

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
  environment: offline ? "offline" : (process.env.NODE_ENV || "development"),
  port: portNumber("PORT", "3001"),
  clientUrl,
  clientUrls,
  databaseUrl: required("DATABASE_URL"),
  databaseConfigSource,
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
});


if (offline) {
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
config.brevo.enabled = Boolean(brevo.apiKey && brevo.senderEmail);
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
config.google.enabled = Boolean(google.clientId && google.clientSecret);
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

// Only variable NAMES are printed, never their values.
if (problems.length) {
  console.error("Configuration error in server/.env (or the host's environment variables):");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
