// Google sign-in using the OAuth 2.0 "authorization code" flow, entirely on the server:
//   1. /auth/google           redirects the browser to Google with a random `state`
//   2. Google redirects back  to /auth/google/callback?code=...&state=...
//   3. exchangeCode()         trades the code for an ID token (uses the client SECRET,
//                             so this can only happen here, never in the browser)
//   4. verifyIdToken()        asks Google's tokeninfo endpoint to validate that token
//                             and checks it was issued to OUR client id
// Docs: https://developers.google.com/identity/protocols/oauth2/web-server
import { config } from "../config/env.js";
import { AppError } from "../utils/errors.js";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";
const ISSUERS = ["accounts.google.com", "https://accounts.google.com"];
const TIMEOUT_MS = 10_000;

const googleFailed = () => new AppError("Google sign-in failed. Please try again.", 502, "GOOGLE_FAILED");

export function googleAuthUrl(state) {
  const params = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: config.google.callbackUrl,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });
  return `${AUTH_URL}?${params}`;
}

async function exchangeCode(code) {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      redirect_uri: config.google.callbackUrl,
      grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  const body = await response?.json().catch(() => ({}));
  if (!response?.ok || !body.id_token) {
    // body.error is a short code such as "invalid_grant" or "redirect_uri_mismatch"; no secrets.
    console.error(`Google token exchange failed: ${response ? `HTTP ${response.status} ${body?.error || ""}` : "network error"}`);
    throw googleFailed();
  }
  return body.id_token;
}

async function verifyIdToken(idToken) {
  const response = await fetch(`${TOKENINFO_URL}?id_token=${encodeURIComponent(idToken)}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  const claims = await response?.json().catch(() => null);
  if (!response?.ok || !claims) throw googleFailed();

  const valid =
    claims.aud === config.google.clientId &&
    ISSUERS.includes(claims.iss) &&
    Number(claims.exp) * 1000 > Date.now() &&
    claims.sub &&
    claims.email;
  if (!valid) {
    console.error("Google ID token rejected (wrong audience, issuer or expiry)");
    throw googleFailed();
  }
  return claims;
}

/** Turns the code from Google's redirect into a trusted profile. */
export async function googleProfileFromCode(code) {
  const claims = await verifyIdToken(await exchangeCode(code));
  return {
    googleId: claims.sub,
    email: String(claims.email).toLowerCase(),
    // tokeninfo returns "true"/"false" strings
    emailVerified: claims.email_verified === true || claims.email_verified === "true",
    name: claims.name || claims.given_name || String(claims.email).split("@")[0],
  };
}
