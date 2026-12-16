// Authorization for every Admin Portal API route. A hidden menu item is never security:
// each protected request re-checks everything here, on the server.
//
//   requirePlatform        valid platform session + account still allowed (role, not
//                          suspended, admin ACTIVE, 2FA on, token_version unchanged)
//   requirePermission(k)   the owner, or an admin holding every listed permission
//   requireOwner           the platform owner only
//   requireStepUp(min)     a two-factor code entered within the last `min` minutes
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { readPlatformSession } from "./auth/session.js";
import { accessProblem, assertConfigured, permissionsOf, WITH_ADMIN } from "./auth/authService.js";
import { platformActor } from "./actors.js";
import * as temporaryTwoFactor from "./auth/temporaryTwoFactor.js";
import * as loginPolicy from "./auth/loginPolicy.js";

// The only writes a read-only (temporary 2FA suspension) session may make: signing out, and
// presence heartbeats, which touch nothing but the account's own presence rows.
const SUSPENSION_ALLOWED_POSTS = new Set(["/auth/logout", "/presence/beat", "/presence/end"]);

const INVALID = () => new AppError("Your Admin Portal session has ended. Please sign in again.", 401, "PLATFORM_SESSION_INVALID");

export async function requirePlatform(req, res, next) {
  try {
    assertConfigured();
    const header = req.headers.authorization || "";
    const payload = readPlatformSession(header.startsWith("Bearer ") ? header.slice(7) : null);
    if (!payload) throw INVALID();

    // Every lookup is read fresh on every request (nothing is cached, so a suspension, revocation,
    // permission change, two-factor pause or sign-in policy change applies to the very next request).
    // They are independent, so they run at the same time: one database round trip of waiting.
    // The role-wide sign-in policies (loginPolicy.js) are read here too, never cached: enforcing a
    // policy again ends that role's password-only sessions on their very next request.
    const [user, temporaryTwoFactorSuspension, loginPolicies] = await Promise.all([
      prisma.user.findUnique({
        where: { id: payload.id },
        include: WITH_ADMIN, // effective permissions are recomputed on every request
      }),
      temporaryTwoFactor.isSuspended(payload.id),
      loginPolicy.current(),
    ]);
    if (!user || user.token_version !== payload.tv) throw INVALID();
    const problem = accessProblem(user);
    if (problem === "NOT_PLATFORM" || problem === "NOT_VERIFIED") throw INVALID();
    if (problem) throw new AppError("Admin Portal access for this account is suspended or revoked.", 403, "PLATFORM_ACCESS_DISABLED");
    if (!user.totp_enabled_at) throw INVALID(); // no 2FA, no portal (enrolment stays mandatory under every policy)

    // A password-only session (mfa = 0) lives only while its role's sign-in policy is relaxed or
    // the account has a temporary per-account suspension. Otherwise: sign in again with a code.
    const passwordOnly = !(payload.mfa > 0);
    const policyRelaxed = loginPolicies[user.role]?.required === false;
    if (passwordOnly && !policyRelaxed && !temporaryTwoFactorSuspension) throw INVALID();
    if (temporaryTwoFactorSuspension && !["GET", "HEAD", "OPTIONS"].includes(req.method) && !SUSPENSION_ALLOWED_POSTS.has(req.path)) {
      throw new AppError("Sensitive platform operations are unavailable during a temporary two-factor suspension.", 403, "PLATFORM_2FA_SUSPENDED");
    }

    req.platform = {
      id: user.id,
      role: user.role,
      isOwner: user.role === "PLATFORM_OWNER",
      permissions: permissionsOf(user),
      mfaAt: payload.mfa,
      unlocks: payload.uk && typeof payload.uk === "object" ? payload.uk : {},
      sessionExp: payload.exp,
      temporaryTwoFactorSuspension,
      // No second factor confirmed in this session: step-up can never be skipped for it.
      passwordOnly,
      loginPolicies,
      user,
    };
    req.actor = platformActor(req.platform);
    next();
  } catch (err) {
    next(err);
  }
}

export function requirePermission(...keys) {
  return (req, res, next) => {
    const p = req.platform;
    if (!p) return next(new AppError("Authentication required", 401));
    if (p.isOwner || keys.every((k) => p.permissions.includes(k))) return next();
    next(new AppError("You don't have permission to do this.", 403, "PLATFORM_FORBIDDEN"));
  };
}

/** The owner, or an admin holding at least ONE of the listed permissions (page-level access). */
export function requireAnyPermission(...keys) {
  return (req, res, next) => {
    const p = req.platform;
    if (!p) return next(new AppError("Authentication required", 401));
    if (p.isOwner || keys.some((k) => p.permissions.includes(k))) return next();
    next(new AppError("You don't have permission to do this.", 403, "PLATFORM_FORBIDDEN"));
  };
}

export function requireOwner(req, res, next) {
  if (!req.platform) return next(new AppError("Authentication required", 401));
  if (req.platform.isOwner) return next();
  next(new AppError("Only the platform owner can do this.", 403, "PLATFORM_OWNER_ONLY"));
}

export function requireStepUp(minutes = 10) {
  return (req, res, next) => {
    // The account's "no repeated prompts" preference never applies to a password-only session:
    // nothing in it has proven the second factor yet (D2).
    if (req.platform?.user?.action_2fa_required === false && req.platform?.passwordOnly === false) return next();
    const at = req.platform?.mfaAt || 0;
    if (Date.now() / 1000 - at <= minutes * 60) return next();
    next(new AppError("Enter a fresh two-factor code to continue.", 403, "STEP_UP_REQUIRED"));
  };
}
