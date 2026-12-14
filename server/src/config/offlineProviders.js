// Offline mode (ISOKOHUB_ENV=offline) is fully independent of external services (Stage 0
// decision D-2, Option A). It selects local providers on purpose:
//   email          captured in the server console, never sent (delivery state "console")
//   image storage  local disk (server/uploads), never ImageKit
//   Google sign-in off
// External-service settings found in .env.offline are removed from the process environment
// before any module reads them, so no code path can contact Brevo, ImageKit or Google offline.
// Pure functions only: no side effects at import time, so tests can call them directly.

export const OFFLINE_EXTERNAL_KEYS = Object.freeze([
  "BREVO_API_KEY",
  "BREVO_SENDER_EMAIL",
  "BREVO_SENDER_NAME",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_CALLBACK_URL",
  "IMAGEKIT_PUBLIC_KEY",
  "IMAGEKIT_PRIVATE_KEY",
  "IMAGEKIT_URL_ENDPOINT",
]);

/** Security secrets offline mode cannot run without (same rule as scripts/offline-config.js). */
export const OFFLINE_REQUIRED_SECRETS = Object.freeze(["JWT_SECRET", "PLATFORM_SECRET_KEY", "PLATFORM_JWT_SECRET"]);

export const OFFLINE_PROVIDERS = Object.freeze({ email: "local-console", storage: "local-disk", googleSignIn: "disabled" });

export const isOfflineEnv = (env = process.env) => env.ISOKOHUB_ENV === "offline";

/** Removes external-service settings from `env`; returns the NAMES that had a value (never values). */
export function disableExternalProviders(env) {
  const ignored = [];
  for (const key of OFFLINE_EXTERNAL_KEYS) {
    if (typeof env[key] === "string" && env[key].trim()) ignored.push(key);
    delete env[key];
  }
  return ignored;
}

/** Problems with the offline security secrets, described by name only. */
export function offlineSecretProblems(env) {
  const problems = [];
  for (const name of OFFLINE_REQUIRED_SECRETS) {
    const value = env[name]?.trim() || "";
    if (!value) problems.push(`${name} is required in .env.offline (offline security secret)`);
    else if (/^REPLACE_/i.test(value)) problems.push(`${name} in .env.offline still has its template placeholder`);
    else if (value.length < 32) problems.push(`${name} in .env.offline must be at least 32 characters`);
  }
  return problems;
}
