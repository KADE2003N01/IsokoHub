// Demo marketplace rules that need no database (see demo.js for what a demo account is).

export const DEMO_EMAIL_DOMAIN = "@example.com";

/** True if this email is in the demo domain (case-insensitive). */
export const isDemoEmail = (email) => typeof email === "string" && email.trim().toLowerCase().endsWith(DEMO_EMAIL_DOMAIN);

/**
 * A list of account ids, from an array or text such as "218, 219 220": whole numbers from 1 to
 * 2147483647, without duplicates, sorted. Returns { ids } or { error }.
 */
export function parseIdList(raw, max) {
  const parts = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,;]+/).filter(Boolean) : null;
  if (!parts) return { error: "Enter account ids separated by commas." };
  const ids = parts.map((p) => (typeof p === "number" ? p : /^\d+$/.test(String(p).trim()) ? Number(String(p).trim()) : NaN));
  if (ids.some((n) => !Number.isSafeInteger(n) || n <= 0 || n > 2147483647)) return { error: "Account ids are whole numbers, separated by commas." };
  const unique = [...new Set(ids)].sort((a, b) => a - b);
  if (unique.length > max) return { error: `At most ${max} accounts.` };
  return { ids: unique };
}

// ── What a signed-in demo account may change ──────────────────────────────────────────────
// Reading is always allowed. Changes are refused unless listed below.

/** Session housekeeping, always allowed (signing out, the online/offline heartbeat). */
const ALWAYS_ALLOWED = [/^\/api\/v1\/presence\/(beat|end)$/, /^\/api\/v1\/auth\/logout(-all)?$/];

/** Refused even while demo edits are on: credentials, emails, invitations, genuine people. */
const ALWAYS_LOCKED = [
  [/^\/api\/v1\/auth\/me(\/|$)/, "Demo accounts can't change their account, sign-in email or password."],
  [/^\/api\/v1\/vendor\/staff(\/|$)/, "Demo shops can't invite or manage team members."],
  [/^\/api\/v1\/vendor\/application(\/|$)/, "Demo shops can't resubmit a marketplace application."],
  [/^\/api\/v1\/business(\/|$)/, "Demo accounts can't join a business."],
  [/^\/api\/v1\/support(\/|$)/, "Demo accounts can't open or answer support cases."],
  [/^\/api\/v1\/careers(\/|$)/, "Demo accounts can't use Careers."],
];

const READ = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * null if a demo account may make this request, otherwise { code, message } (always a 403).
 * `path` may include the query string.
 */
export function demoRefusal(method, path, { editsEnabled = false } = {}) {
  if (READ.has(String(method).toUpperCase())) return null;
  const p = String(path || "").split("?")[0].replace(/\/+$/, "") || "/";
  if (ALWAYS_ALLOWED.some((re) => re.test(p))) return null;
  const locked = ALWAYS_LOCKED.find(([re]) => re.test(p));
  if (locked) return { code: "DEMO_LOCKED", message: locked[1] };
  if (!editsEnabled) return { code: "DEMO_READ_ONLY", message: "This is a demo account. Changes are switched off outside demonstrations." };
  return null;
}

/** Public contact details of a demo shop that never change (shown to visitors). */
export const DEMO_LOCKED_SHOP_FIELDS = ["shop_name", "phone", "location"];
