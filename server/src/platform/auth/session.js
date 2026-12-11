// Admin Portal tokens, signed with PLATFORM_JWT_SECRET: never with JWT_SECRET, which signs
// customer/vendor sessions. Each side's verifier uses only its own key, so a shop token can't
// open the portal and a portal token can't open the shop, even if one key leaks.
//
//   platform_mfa  10 minutes. Proves the password was right; only lets the person set up
//                 or enter their two-factor code. Opens nothing else.
//   platform      The portal session (8 hours). Issued only after a correct two-factor
//                 or recovery code. `mfa` = when that code was entered (for step-up).
//
// Every token is HS256 with issuer + audience + typ, and all four are checked on reading
// (algorithm pinned: "none" or any other algorithm is refused). Both carry token_version, so a
// password change/reset, sign-out, suspension or 2FA reset ends them.
import jwt from "jsonwebtoken";
import { config } from "../../config/env.js";

export const ISSUER = "isokohub-platform";
export const AUDIENCE = "isokohub-platform-api";
const ALGORITHM = "HS256";

function sign(payload, expiresIn) {
  return jwt.sign(payload, config.platform.jwtSecret, { algorithm: ALGORITHM, expiresIn, issuer: ISSUER, audience: AUDIENCE });
}

export function createMfaTicket(user, step) {
  return sign({ typ: "platform_mfa", id: user.id, tv: user.token_version, step }, "10m");
}

/**
 * `unlocks` ({ kind: unix seconds }, see unlocks.js) ride in the token as `uk`, so they end
 * with it. `expSeconds` keeps an existing session's end time (used by "Lock now", which must
 * never extend a session); otherwise a new session lasts PLATFORM_SESSION_HOURS.
 */
export function createPlatformSession(user, mfaAt = Date.now(), unlocks = null, expSeconds = null) {
  const payload = { typ: "platform", id: user.id, tv: user.token_version, mfa: Math.floor(mfaAt / 1000) };
  if (unlocks && Object.keys(unlocks).length) payload.uk = unlocks;
  const left = expSeconds ? Math.max(60, expSeconds - Math.floor(Date.now() / 1000)) : null;
  return sign(payload, left ? left : `${config.platform.sessionHours}h`);
}

/** The payload, or null for anything missing, expired, tampered with or of another kind. */
function read(token, typ) {
  if (!token || typeof token !== "string" || !config.platform.jwtSecret) return null;
  try {
    const p = jwt.verify(token, config.platform.jwtSecret, { algorithms: [ALGORITHM], issuer: ISSUER, audience: AUDIENCE });
    return p.typ === typ && Number.isInteger(p.id) && Number.isInteger(p.tv) ? p : null;
  } catch {
    return null;
  }
}

export const readMfaTicket = (token) => read(token, "platform_mfa");
export const readPlatformSession = (token) => read(token, "platform");
