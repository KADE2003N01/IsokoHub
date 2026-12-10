// Session tokens are signed JWTs sent by the browser in the Authorization header
// (not cookies, so CSRF does not apply). Each token carries the user's
// token_version; bumping that number in the database signs out every older token.
import jwt from "jsonwebtoken";
import { config } from "../config/env.js";

export function createSessionToken(user) {
  return jwt.sign(
    { id: user.id, role: user.role, tv: user.token_version },
    config.jwt.secret,
    { algorithm: "HS256", expiresIn: config.jwt.expiresIn },
  );
}

/** Returns the token payload, or null when the token is missing, expired or tampered with. */
export function readSessionToken(token) {
  if (!token) return null;
  try {
    // HS256 only (what every shop token is signed with): "none" and other algorithms are refused.
    // Admin Portal tokens use a different key (PLATFORM_JWT_SECRET), so they fail here anyway.
    const payload = jwt.verify(token, config.jwt.secret, { algorithms: ["HS256"] });
    // Other signed tokens (e.g. password-reset tickets) have a "typ"; they are never sessions.
    return payload.typ || !Number.isInteger(payload.id) ? null : payload;
  } catch {
    return null;
  }
}

/** The public view of a user: never includes the password hash or Google id. */
export function publicUser(user) {
  return {
    id: user.id,
    user_ref: user.user_ref ?? null,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    created_at: user.created_at,
    email_verified: Boolean(user.email_verified_at),
    has_password: Boolean(user.password_hash),
    google_linked: Boolean(user.google_id),
    // Own profile (the signed-in person's own data only).
    avatar_url: user.avatar_url ?? null,
    address: user.address ?? null,
    pending_email: user.pending_email ?? null,
  };
}
