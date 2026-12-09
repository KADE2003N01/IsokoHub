// Admin Portal tokens. Both carry a "typ", so the ordinary customer/vendor API
// (utils/session.js readSessionToken) refuses them, and the portal refuses ordinary ones.
//
//   platform_mfa  10 minutes. Proves the password was right; only lets the person set up
//                 or enter their two-factor code. Opens nothing else.
//   platform      The portal session (8 hours). Issued only after a correct two-factor
//                 or recovery code. `mfa` = when that code was entered (for step-up).
// Both carry token_version: a password change/reset, sign-out or suspension ends them.
import jwt from "jsonwebtoken";
import { config } from "../config/env.js";

const ISSUER = "isokohub-platform";

export function createMfaTicket(user, step) {
  return jwt.sign({ typ: "platform_mfa", id: user.id, tv: user.token_version, step }, config.jwt.secret, { expiresIn: "10m", issuer: ISSUER });
}

export function createPlatformSession(user, mfaAt = Date.now()) {
  return jwt.sign({ typ: "platform", id: user.id, tv: user.token_version, mfa: Math.floor(mfaAt / 1000) }, config.jwt.secret, {
    expiresIn: `${config.platform.sessionHours}h`,
    issuer: ISSUER,
  });
}

function read(token, typ) {
  if (!token || typeof token !== "string") return null;
  try {
    const p = jwt.verify(token, config.jwt.secret, { issuer: ISSUER });
    return p.typ === typ && Number.isInteger(p.id) ? p : null;
  } catch {
    return null;
  }
}

export const readMfaTicket = (token) => read(token, "platform_mfa");
export const readPlatformSession = (token) => read(token, "platform");
