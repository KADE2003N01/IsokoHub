// Per-kind unlocks for sensitive Admin Portal actions (owner decision 2026-12-11).
//
// A two-factor check (code or security key) unlocks ONE KIND of action, e.g. "Assign and remove
// responsibilities", for a set time (setting security.unlock_hours, default 6). Other kinds still
// ask. Unlock times travel inside the signed session token (`uk`: { kind: unix seconds }), so
// they end with the session: sign-out, session expiry, a password change or "end sessions" all
// cancel them. "Lock now" issues a token without them.
//
// ALWAYS kinds (rare, hard to undo) never stay unlocked: they need a code entered for that
// action, accepted for ALWAYS_SECONDS only.
import { AppError } from "../../utils/errors.js";
import * as settings from "../settings.js";

export const ALWAYS_SECONDS = 120;

export const KINDS = {
  // administrators (owner)
  "admins.appoint": { label: "Appoint, invite and activate administrators" },
  "admins.responsibilities": { label: "Assign and remove responsibilities" },
  "admins.access": { label: "Suspend, restore and sign out administrators" },
  "always.admins.revoke": { label: "Permanently revoke an administrator", always: true },
  "always.admins.reset_2fa": { label: "Reset someone's two-factor sign-in", always: true },
  "always.admins.enforce_action_2fa": { label: "Require two-factor prompts for an administrator", always: true },
  // accounts
  "customers.account": { label: "Suspend, reinstate and sign out customers" },
  "businesses.review": { label: "Approve, reject and verify businesses" },
  "businesses.suspend": { label: "Suspend and reinstate businesses" },
  "businesses.owner_account": { label: "Suspend, reinstate and sign out business owners" },
  "always.people.delete": { label: "Delete an account", always: true },
  "always.people.suspend": { label: "Suspend or reinstate a candidate account", always: true },
  // marketplace
  "marketplace.categories": { label: "Manage categories" },
  "marketplace.listings": { label: "Remove and restore listings" },
  "marketplace.reviews": { label: "Hide and restore reviews" },
  "marketplace.site_images": { label: "Change site images" },
  "website.content": { label: "Change website page content" },
  "collections.manage": { label: "Manage collections" },
  // recruitment, support
  "recruitment.vacancies": { label: "Manage vacancies" },
  "always.recruitment.vacancy_delete": { label: "Permanently delete a vacancy and its applications", always: true },
  "recruitment.applications": { label: "Decide on applications and offers" },
  "support.cases": { label: "Escalate, resolve and close support cases" },
  // platform
  "settings.change": { label: "Change platform settings" },
  "owner.sessions": { label: "End all my sessions" },
  // Owner Control Room (operations). `mandatory`: a fresh code is required even when the Owner
  // has turned off two-factor prompts for sensitive actions (destructive or enforcement steps).
  "operations.manage": { label: "Manage storage, backups, monitoring rules and offline sessions" },
  "operations.investigations": { label: "Open and work on investigations and appeals" },
  "operations.sync": { label: "Resolve synchronization issues, re-queue changes, abandon packages" },
  "always.operations.enforcement": { label: "Decide, apply or reverse enforcement and decide appeals", always: true, mandatory: true },
  "always.operations.purge": { label: "Permanently delete quarantined files", always: true, mandatory: true },
  // your own account
  "always.me.password": { label: "Change your password", always: true },
  "always.me.email": { label: "Add a sign-in email", always: true },
  "always.me.action_2fa": { label: "Change two-factor prompts for sensitive actions", always: true },
  "always.me.security_key_add": { label: "Add a security key", always: true },
  "always.me.security_key_remove": { label: "Remove a security key", always: true },
};

export const isKind = (k) => Object.prototype.hasOwnProperty.call(KINDS, k);

export async function unlockSeconds() {
  const h = Number(await settings.get("security.unlock_hours"));
  return Math.round((Number.isFinite(h) && h >= 1 && h <= 8 ? h : 6) * 3600);
}

const windowOf = async (kind) => (KINDS[kind]?.always ? ALWAYS_SECONDS : unlockSeconds());

/** The unlocks from a token that are still valid (anything unknown or expired is dropped). */
export async function stillValid(uk) {
  const now = Math.floor(Date.now() / 1000);
  const out = {};
  if (!uk || typeof uk !== "object") return out;
  for (const [k, at] of Object.entries(uk)) {
    if (isKind(k) && Number.isInteger(at) && at <= now + 5 && now - at <= (await windowOf(k))) out[k] = at;
  }
  return out;
}

/**
 * What the Admin Portal shows in the "Unlocked" label: lasting unlocks only (always-kinds are
 * single-action), each with when it ends (never after the session itself ends).
 */
export async function summary(uk, sessionExp = null) {
  const valid = await stillValid(uk);
  const secs = await unlockSeconds();
  return Object.entries(valid)
    .filter(([k]) => !KINDS[k].always)
    .map(([k, at]) => {
      let until = (at + secs) * 1000;
      if (sessionExp) until = Math.min(until, sessionExp * 1000);
      return { kind: k, label: KINDS[k].label, until: new Date(until).toISOString() };
    })
    .sort((a, b) => a.until.localeCompare(b.until));
}

/** Route guard: this kind must be unlocked (or, for always-kinds, just confirmed). */
export function requireUnlock(kind) {
  if (!isKind(kind)) throw new Error(`Unknown unlock kind ${kind}`); // a typo fails at start-up
  const def = KINDS[kind];
  return async (req, res, next) => {
    try {
      // This preference disables only action step-up prompts. Its own setting always
      // requires a fresh factor, and sign-in verification is enforced in authService.
      // It never applies to a password-only session (relaxed sign-in policy, loginPolicy.js):
      // there, every sensitive action still needs an authenticator code or security key (D2).
      if (!def.mandatory && kind !== "always.me.action_2fa" && req.platform?.passwordOnly === false && req.platform?.user?.action_2fa_required === false) return next();
      const at = req.platform?.unlocks?.[kind] || 0;
      const now = Math.floor(Date.now() / 1000);
      const win = await windowOf(kind);
      if (at && at <= now + 5 && now - at <= win) return next();
      const hours = Math.round((await unlockSeconds()) / 360) / 10;
      const err = new AppError(
        def.always ? "This action always needs a fresh two-factor code." : "Enter a two-factor code to continue.",
        403,
        "STEP_UP_REQUIRED",
      );
      err.extra = { kind, kindLabel: def.label, always: !!def.always, hours };
      next(err);
    } catch (e) {
      next(e);
    }
  };
}
