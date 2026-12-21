import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { readSessionToken } from "../utils/session.js";
import { demoAccountIds, demoEditsEnabled, demoRefusal } from "../utils/demo.js";

function bearerToken(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return null;
  return header.slice(7);
}

// Platform (Admin Portal) accounts never use ordinary sessions: they sign in only through
// /api/v1/platform with two-factor. Any ordinary token they still hold stops working here.
const PLATFORM_ROLES = ["PLATFORM_OWNER", "PLATFORM_ADMIN"];
const SUSPENDED = () => new AppError("This account has been suspended. Contact IsokoHub support.", 403, "ACCOUNT_SUSPENDED");

/**
 * Turns the request's token into { id, role }, or null.
 * Besides the signature and expiry, it checks the user still exists, that the token was
 * issued after the last password change (token_version), and that it isn't a platform
 * account. A suspended account is refused with ACCOUNT_SUSPENDED.
 */
async function sessionUser(req) {
  const payload = readSessionToken(bearerToken(req));
  if (!payload) return null;
  const user = await prisma.user.findUnique({
    where: { id: payload.id },
    select: { id: true, role: true, token_version: true, suspended_at: true },
  });
  if (!user || user.token_version !== (payload.tv ?? 0)) return null;
  if (PLATFORM_ROLES.includes(user.role)) return null;
  if (user.suspended_at) throw SUSPENDED();
  return { id: user.id, role: user.role };
}

export async function authenticate(req, res, next) {
  try {
    req.user = await sessionUser(req);
    if (!req.user) {
      const message = bearerToken(req) ? "Your session has expired. Please log in again." : "Authentication required";
      return next(new AppError(message, 401));
    }
    // Demo accounts (utils/demo.js): reading is allowed; changes only as demoRefusal() permits.
    if ((await demoAccountIds()).has(req.user.id)) {
      req.user.demo = true;
      const refusal = demoRefusal(req.method, req.originalUrl, { editsEnabled: await demoEditsEnabled() });
      if (refusal) return next(new AppError(refusal.message, 403, refusal.code));
    }
    next();
  } catch (err) {
    next(err);
  }
}

/** Attaches req.user when a valid token is present, but never rejects. */
export async function optionalAuth(req, res, next) {
  try {
    req.user = (await sessionUser(req).catch(() => null)) || undefined; // suspended = browse as a visitor
    next();
  } catch (err) {
    next(err);
  }
}
