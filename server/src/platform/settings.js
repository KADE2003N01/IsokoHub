// Owner-controlled platform settings (PlatformSetting rows). Only keys defined here exist; each
// has a type, a default and a description. Reading falls back to the default; changing one is
// owner-only (service below), validated and audited with the before/after value.
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { parseIdList } from "../utils/demoRules.js";
import * as audit from "./audit.js";
import { authorize, auditActor, auditDetails, parseReason } from "./actors.js";

export const SETTINGS = {
  "marketplace.ordering_enabled": { type: "boolean", default: true, group: "Operations", label: "Customers can place new orders", description: "Turn off to pause ordering across the marketplace (existing orders continue)." },
  "vendors.registration_open": { type: "boolean", default: true, group: "Operations", label: "New businesses can register", description: "When off, new vendor accounts can't create a shop (existing shops are unaffected)." },
  "vendors.require_approval": { type: "boolean", default: true, group: "Operations", label: "New businesses need approval", description: "New shops stay hidden until approved. Can't be turned off in this version.", locked: true },
  "accounts.email_verification_required": { type: "boolean", default: true, group: "Sign-up", label: "New accounts must confirm their email", description: "ON: new accounts of the types ticked below enter a 6-digit emailed code before they can sign in. OFF: nobody is asked; everyone is signed in straight after sign-up and can confirm their email later from their account settings." },
  "accounts.email_verification_roles": { type: "roles", default: ["CUSTOMER", "VENDOR", "CANDIDATE"], options: [{ value: "CUSTOMER", label: "Customer" }, { value: "VENDOR", label: "Shop / Seller" }, { value: "CANDIDATE", label: "Candidate" }], group: "Sign-up", label: "Account types that must confirm their email", description: "Only ticked account types follow the rule above (while it is ON). Unticked types are signed in straight away and can confirm later." },
  "support.contact_email": { type: "email", default: "", group: "Platform", label: "Support contact email", description: "Shown to customers and vendors in support pages." },
  "platform.notice": { type: "text", default: "", group: "Platform", label: "Platform-wide notice", description: "Short message shown at the top of the marketplace (empty = none).", max: 280 },
  "audit.routine_reason_optional": { type: "boolean", default: true, group: "Security", label: "Written reason optional for routine actions", description: "ON: routine Admin Portal actions (ending sessions, notes, assignments, categories, site images, page content, investigations housekeeping, storage quotas, backups…) may be saved without typing a reason; they are still recorded in the audit log. Security-sensitive actions, suspensions, approvals, deletions and permission changes always ask for a reason. OFF: every action asks for a reason." },
  "security.platform_session_hours": { type: "readonly", group: "Security", label: "Admin Portal session length (hours)", description: "Set by PLATFORM_SESSION_HOURS in the server environment; shown for reference.", envKey: "PLATFORM_SESSION_HOURS" },
  "security.unlock_hours": { type: "number", default: 6, min: 1, max: 8, group: "Security", label: "Unlock time for repeated actions (hours)", description: "After a two-factor check, that kind of action (e.g. assigning responsibilities) stays unlocked this long. Other kinds still ask. Never longer than the sign-in session." },
  "security.step_up_minutes": { type: "readonly", group: "Security", label: "Always-ask actions: code accepted for (minutes)", description: "Deleting an account, revoking an administrator, resetting two-factor, changing your password and adding or removing a security key always ask for a fresh code.", fixed: 2 },
  // Demo marketplace (utils/demo.js). An account is demo only if it is listed here AND its email
  // ends in @example.com, so a mistyped id can never turn a genuine account into a demo one.
  "demo.account_ids": { type: "ids", default: [], max: 500, group: "Demo marketplace", label: "Demo accounts (account ids)", description: "Vendor and customer accounts that are IsokoHub demo data. Their shops and items are labelled Demo, genuine customers can't order from them, and they can't send emails, change sign-in details or see genuine customers. Only accounts with an @example.com email count." },
  "demo.edits_enabled": { type: "boolean", default: false, group: "Demo marketplace", label: "Demo accounts can make changes", description: "OFF: demo accounts can look around but every change is refused. ON (during a demonstration): demo vendors can edit items, photos, promotions and orders. Sign-in details, invitations, emails and a shop's name, phone and location stay locked either way." },
};

const cache = new Map();
const TTL_MS = 5000;

export async function get(key) {
  const def = SETTINGS[key];
  if (!def) throw new Error(`Unknown setting ${key}`);
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - TTL_MS) return hit.value;
  let failed = false;
  const row = await prisma.platformSetting.findUnique({ where: { key } }).catch(() => {
    failed = true;
    return null;
  });
  const value = row ? row.value : def.default;
  // A fallback after a failed read is cached (briefly) for get() only; getStrict() never uses it.
  cache.set(key, { value, at: Date.now(), failed });
  return value;
}

/**
 * Like get(), but a failed database read throws instead of falling back to the default, and a
 * fallback cached by get() is never returned. For security-sensitive settings (demo accounts):
 * "couldn't read it" must never look like "it is empty".
 */
export async function getStrict(key) {
  const def = SETTINGS[key];
  if (!def) throw new Error(`Unknown setting ${key}`);
  const hit = cache.get(key);
  if (hit && !hit.failed && hit.at > Date.now() - TTL_MS) return hit.value;
  const row = await prisma.platformSetting.findUnique({ where: { key } }); // throws on failure
  const value = row ? row.value : def.default;
  cache.set(key, { value, at: Date.now(), failed: false });
  return value;
}

function validate(key, raw) {
  const def = SETTINGS[key];
  if (!def) throw new AppError("Unknown setting.", 404, "NOT_FOUND");
  if (def.type === "readonly" || def.locked) throw new AppError("This setting can't be changed here.", 400, "SETTING_LOCKED");
  if (def.type === "number") {
    const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
    if (!Number.isFinite(n) || n < def.min || n > def.max) throw new AppError(`Enter a number from ${def.min} to ${def.max}.`, 400, "VALIDATION");
    return Math.round(n * 10) / 10;
  }
  if (def.type === "boolean") {
    if (typeof raw !== "boolean") throw new AppError("Choose on or off.", 400, "VALIDATION");
    return raw;
  }
  if (def.type === "roles") {
    const allowed = def.options.map((o) => o.value);
    if (!Array.isArray(raw) || raw.some((r) => !allowed.includes(r))) throw new AppError("Choose account types from the list.", 400, "VALIDATION");
    return allowed.filter((r) => raw.includes(r)); // unique, in the listed order
  }
  if (def.type === "ids") {
    const { ids, error } = parseIdList(raw, def.max);
    if (error) throw new AppError(error, 400, "VALIDATION");
    return ids;
  }
  const v = typeof raw === "string" ? raw.trim() : "";
  if (def.type === "email" && v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new AppError("Enter a valid email address (or leave it empty).", 400, "VALIDATION");
  if (v.length > (def.max || 200)) throw new AppError(`At most ${def.max || 200} characters.`, 400, "VALIDATION");
  return v;
}

/** Every setting with its current value (owner and admins may view; values are not secret). */
export async function list() {
  const rows = await prisma.platformSetting.findMany();
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return {
    settings: Object.entries(SETTINGS).map(([key, d]) => ({
      key,
      ...d,
      value: d.type === "readonly" ? (d.envKey ? process.env[d.envKey] || "8 (default)" : d.fixed) : byKey.has(key) ? byKey.get(key).value : d.default,
      changed_at: byKey.get(key)?.updated_at ?? null,
      editable: d.type !== "readonly" && !d.locked,
    })),
  };
}

export async function update(actor, key, rawValue, rawReason, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  const value = validate(key, rawValue);
  // Security settings always need a reason; other settings are routine (owner's switch above).
  const reasonText = typeof rawReason === "string" ? rawReason.trim() : "";
  const routine = !["Security", "Demo marketplace"].includes(SETTINGS[key].group) && (await get("audit.routine_reason_optional")) !== false;
  const reason = routine && reasonText.length <= 500 ? reasonText || null : parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const before = await tx.platformSetting.findUnique({ where: { key } });
    await tx.platformSetting.upsert({ where: { key }, create: { key, value, updated_by_id: auditActor(actor).id }, update: { value, updated_by_id: auditActor(actor).id } });
    await audit.record({ actor: auditActor(actor), action: "settings.changed", target: { type: "PlatformSetting", id: key }, reason, details: auditDetails(actor, { before: before ? before.value : SETTINGS[key].default, after: value }), req }, tx);
  });
  cache.delete(key);
  return list();
}
