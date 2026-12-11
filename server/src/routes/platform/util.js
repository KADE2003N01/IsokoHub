// Small helpers shared by the Admin Portal route files.
import { requirePlatform, requireStepUp, requireOwner } from "../../platform/guard.js";
import { requireUnlock } from "../../platform/auth/unlocks.js";

export const FRESH_2FA_MINUTES = 10;

/** Wraps an async handler: res.json(result) or next(err). */
export const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json(await fn(req));
  } catch (err) {
    next(err);
  }
};

/** Signed-in platform account (Owner or Admin). Permission checks happen in the services. */
export const signedIn = [requirePlatform];
/** A change: signed in + a two-factor code (or security key) within the last 10 minutes. */
export const change = [requirePlatform, requireStepUp(FRESH_2FA_MINUTES)];

export const body = (req) => req.body || {};
/** Owner-only change: owner check BEFORE the step-up check (admins always get OWNER_ONLY). */
export const ownerChange = [requirePlatform, requireOwner, requireStepUp(FRESH_2FA_MINUTES)];
export const ownerOnly = [requirePlatform, requireOwner];

/**
 * A change of one KIND (see platform/auth/unlocks.js): signed in + that kind unlocked by a
 * two-factor check (lasting unlock, or a single fresh code for always-ask kinds).
 */
export const changeAs = (kind) => [requirePlatform, requireUnlock(kind)];
/** Owner-only change of one kind: owner check BEFORE the unlock check. */
export const ownerChangeAs = (kind) => [requirePlatform, requireOwner, requireUnlock(kind)];
