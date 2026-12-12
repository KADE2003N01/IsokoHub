// Who is acting, and may they? One model for the Admin Portal API AND the terminal commands,
// so the CLI never has authorization rules of its own.
//
// Actors:
//   platform  a signed-in Owner or Admin (req.platform from guard.requirePlatform).
//   terminal  someone at the server's terminal. `ownerVerified` = they typed the Owner's
//             current authenticator code in this command (D2).
//
// Operation kinds (what `authorize` is told):
//   read      viewing. Admins need the permission; terminal: always (read-only transaction).
//   remove    takes access away (suspend, revoke, end sessions, hide). Admins need the
//             permission; terminal: allowed WITHOUT the Owner code (emergency removal stays fast).
//   grant     gives or restores access, or anything owner-only (appoint, reinstate, reset 2FA,
//             approve a business, change settings). Admins need the permission (never for
//             owner-only); terminal: only with the Owner's current code.
import { AppError } from "../utils/errors.js";

const FORBIDDEN = () => new AppError("You don't have permission to do this.", 403, "PLATFORM_FORBIDDEN");
const OWNER_ONLY = () => new AppError("Only the platform owner can do this.", 403, "PLATFORM_OWNER_ONLY");
const OWNER_CODE = () => new AppError("This needs the platform owner's current authenticator code.", 403, "OWNER_CODE_REQUIRED");

export function platformActor(p) {
  return { kind: "platform", id: p.id, role: p.role, isOwner: p.isOwner, permissions: p.permissions, label: p.user?.email ?? p.user?.user_ref ?? null, user: p.user };
}

/** `owner` = the owner's user row when the Owner's code was verified at the terminal. */
export function terminalActor(operator, { owner = null, host = null } = {}) {
  return { kind: "terminal", operator, host, ownerVerified: !!owner, owner, isOwner: !!owner, permissions: [], label: `terminal: ${operator}` };
}

/**
 * Throws unless `actor` may do this. `permission`: platform permission key (admins).
 * `ownerOnly`: never for admins. `kind`: read | remove | grant.
 */
export function authorize(actor, { permission = null, ownerOnly = false, kind = "read" } = {}) {
  if (!actor) throw new AppError("Authentication required", 401);
  if (actor.kind === "terminal") {
    if (kind === "grant" || (ownerOnly && kind !== "read")) {
      if (!actor.ownerVerified) throw OWNER_CODE();
    }
    return;
  }
  if (actor.isOwner) return;
  if (ownerOnly) throw OWNER_ONLY();
  if (permission && !actor.permissions.includes(permission)) throw FORBIDDEN();
}

export const can = (actor, opts) => {
  try {
    authorize(actor, opts);
    return true;
  } catch {
    return false;
  }
};

/** The audit actor { id, role, label } for this actor. */
export function auditActor(actor) {
  if (actor.kind === "terminal") {
    return actor.owner ? { id: actor.owner.id, role: "PLATFORM_OWNER", label: actor.label } : { id: null, role: "SYSTEM_TERMINAL", label: actor.label };
  }
  return { id: actor.id, role: actor.role, label: actor.label };
}

export function auditDetails(actor, extra = {}) {
  return actor.kind === "terminal" ? { via: "terminal", host: actor.host, owner_code_verified: actor.ownerVerified, ...extra } : { via: "portal", ...extra };
}

export const NOT_FOUND = (what = "Record") => new AppError(`${what} not found.`, 404, "NOT_FOUND");
export const CONFLICT = (msg) => new AppError(msg, 409, "STATE_CONFLICT");

export function parseId(raw, what = "Record") {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== String(raw).trim()) throw NOT_FOUND(what);
  return id;
}

export function parseReason(raw) {
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (reason.length < 5) throw new AppError("Give a reason (at least 5 characters). It is kept in the audit log.", 400, "REASON_REQUIRED");
  if (reason.length > 500) throw new AppError("Keep the reason under 500 characters.", 400, "REASON_TOO_LONG");
  return reason;
}

export function cleanText(raw, { field = "Text", min = 1, max = 5000, optional = false } = {}) {
  const v = typeof raw === "string" ? raw.trim() : "";
  if (!v) {
    if (optional) return null;
    throw new AppError(`${field} is required.`, 400, "VALIDATION");
  }
  if (v.length < min) throw new AppError(`${field} is too short (at least ${min} characters).`, 400, "VALIDATION");
  if (v.length > max) throw new AppError(`${field} is too long (at most ${max} characters).`, 400, "VALIDATION");
  return v;
}

export function paging(query = {}, { max = 100, def = 25 } = {}) {
  const size = Math.min(max, Math.max(1, Number.parseInt(query.pageSize, 10) || def));
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  return { take: size, skip: (page - 1) * size, page, pageSize: size };
}

export const pageResult = (items, total, p) => ({ items, total, page: p.page, pageSize: p.pageSize, pages: Math.max(1, Math.ceil(total / p.pageSize)) });

/** "da***@ex***.com": for terminal output unless --show-email. */
export function maskEmail(email) {
  if (!email || !email.includes("@")) return email;
  const [local, domain] = email.split("@");
  const parts = domain.split(".");
  const tld = parts.length > 1 ? parts.pop() : "";
  const m = (s) => (s.length <= 2 ? `${s[0] ?? ""}*` : `${s.slice(0, 2)}***`);
  return `${m(local)}@${m(parts.join("."))}${tld ? `.${tld}` : ""}`;
}

export function maskPhone(phone) {
  if (!phone) return phone;
  const d = String(phone);
  return d.length <= 4 ? "****" : `${"*".repeat(d.length - 3)}${d.slice(-3)}`;
}
