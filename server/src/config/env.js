// Reads and checks every environment variable the API uses, once, at startup.
// Other modules import `config` from here instead of reading process.env directly.
import "dotenv/config";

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
const clientUrls = optional("CLIENT_URL", "http://localhost:5173")
  .split(",")
  .map((url) => url.trim().replace(/\/$/, ""))
  .filter(Boolean);
const clientUrl = clientUrls[0];

export const config = {
  isProduction,
  port: portNumber("PORT", "3001"),
  clientUrl,
  clientUrls,
  databaseUrl: required("DATABASE_URL"),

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

  // Admin Portal: encrypts two-factor secrets and keys the recovery-code hashes.
  // Without it the portal refuses sign-in (503); the rest of the app is unaffected.
  platform: {
    secretKey: optional("PLATFORM_SECRET_KEY"),
    sessionHours: 8,
  },

  google: {
    clientId: optional("GOOGLE_CLIENT_ID"),
    clientSecret: optional("GOOGLE_CLIENT_SECRET"),
    // Must exactly match an "Authorized redirect URI" in Google Cloud Console.
    callbackUrl: optional("GOOGLE_CALLBACK_URL", "http://localhost:3001/api/v1/auth/google/callback"),
  },
};

// Brevo: a key without a sender (or the reverse) is a half-finished setup.
const brevo = config.brevo;
config.brevo.enabled = Boolean(brevo.apiKey && brevo.senderEmail);
if (Boolean(brevo.apiKey) !== Boolean(brevo.senderEmail)) {
  problems.push("Set both BREVO_API_KEY and BREVO_SENDER_EMAIL, or neither");
}
if (isProduction && !config.brevo.enabled) {
  problems.push("BREVO_API_KEY and BREVO_SENDER_EMAIL are required in production (emails cannot be sent otherwise)");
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

// The key is never printed. 32+ characters (e.g. 32 random bytes as base64url = 43 characters).
config.platform.enabled = Boolean(config.platform.secretKey);
if (config.platform.secretKey && config.platform.secretKey.length < 32) {
  problems.push("PLATFORM_SECRET_KEY must be at least 32 characters (generate 32 random bytes)");
}
if (config.platform.secretKey && config.platform.secretKey === config.jwt.secret) {
  problems.push("PLATFORM_SECRET_KEY must be different from JWT_SECRET");
}
if (isProduction && !config.platform.enabled) {
  problems.push("PLATFORM_SECRET_KEY is required in production (Admin Portal two-factor)");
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
