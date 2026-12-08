import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { readSessionToken } from "../utils/session.js";

function bearerToken(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return null;
  return header.slice(7);
}

/**
 * Turns the request's token into { id, role }, or null.
 * Besides the signature and expiry, it checks the user still exists and that the
 * token was issued after the last password change (token_version).
 */
async function sessionUser(req) {
  const payload = readSessionToken(bearerToken(req));
  if (!payload) return null;
  const user = await prisma.user.findUnique({
    where: { id: payload.id },
    select: { id: true, role: true, token_version: true },
  });
  if (!user || user.token_version !== (payload.tv ?? 0)) return null;
  return { id: user.id, role: user.role };
}

export async function authenticate(req, res, next) {
  try {
    req.user = await sessionUser(req);
    if (!req.user) {
      const message = bearerToken(req) ? "Your session has expired. Please log in again." : "Authentication required";
      return next(new AppError(message, 401));
    }
    next();
  } catch (err) {
    next(err);
  }
}

/** Attaches req.user when a valid token is present, but never rejects. */
export async function optionalAuth(req, res, next) {
  try {
    req.user = (await sessionUser(req)) || undefined;
    next();
  } catch (err) {
    next(err);
  }
}
