// Owner-controlled platform settings (PlatformSetting rows). Only keys defined here exist; each
// has a type, a default and a description. Reading falls back to the default; changing one is
// owner-only (service below), validated and audited with the before/after value.
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import * as audit from "./audit.js";
import { authorize, auditActor, auditDetails, parseReason } from "./actors.js";

export const SETTINGS = {
  "marketplace.ordering_enabled": { type: "boolean", default: true, group: "Operations", label: "Customers can place new orders", description: "Turn off to pause ordering across the marketplace (existing orders continue)." },
  "vendors.registration_open": { type: "boolean", default: true, group: "Operations", label: "New businesses can register", description: "When off, new vendor accounts can't create a shop (existing shops are unaffected)." },
  "vendors.require_approval": { type: "boolean", default: true, group: "Operations", label: "New businesses need approval", description: "New shops stay hidden until approved. Can't be turned off in this version.", locked: true },
  "support.contact_email": { type: "email", default: "", group: "Platform", label: "Support contact email", description: "Shown to customers and vendors in support pages." },
  "platform.notice": { type: "text", default: "", group: "Platform", label: "Platform-wide notice", description: "Short message shown at the top of the marketplace (empty = none).", max: 280 },
  "security.platform_session_hours": { type: "readonly", group: "Security", label: "Admin Portal session length (hours)", description: "Set by PLATFORM_SESSION_HOURS in the server environment; shown for reference.", envKey: "PLATFORM_SESSION_HOURS" },
  "security.step_up_minutes": { type: "readonly", group: "Security", label: "Fresh two-factor window for sensitive actions (minutes)", description: "Fixed at 10 minutes in code.", fixed: 10 },
};

const cache = new Map();
const TTL_MS = 5000;

export async function get(key) {
  const def = SETTINGS[key];
  if (!def) throw new Error(`Unknown setting ${key}`);
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - TTL_MS) return hit.value;
  const row = await prisma.platformSetting.findUnique({ where: { key } }).catch(() => null);
  const value = row ? row.value : def.default;
  cache.set(key, { value, at: Date.now() });
  return value;
}

function validate(key, raw) {
  const def = SETTINGS[key];
  if (!def) throw new AppError("Unknown setting.", 404, "NOT_FOUND");
  if (def.type === "readonly" || def.locked) throw new AppError("This setting can't be changed here.", 400, "SETTING_LOCKED");
  if (def.type === "boolean") {
    if (typeof raw !== "boolean") throw new AppError("Choose on or off.", 400, "VALIDATION");
    return raw;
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
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const before = await tx.platformSetting.findUnique({ where: { key } });
    await tx.platformSetting.upsert({ where: { key }, create: { key, value, updated_by_id: auditActor(actor).id }, update: { value, updated_by_id: auditActor(actor).id } });
    await audit.record({ actor: auditActor(actor), action: "settings.changed", target: { type: "PlatformSetting", id: key }, reason, details: auditDetails(actor, { before: before ? before.value : SETTINGS[key].default, after: value }), req }, tx);
  });
  cache.delete(key);
  return list();
}
