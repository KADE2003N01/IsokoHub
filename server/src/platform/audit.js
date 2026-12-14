// Append-only audit log for the Admin Portal. Entries are only ever created here (and by
// the terminal commands); nothing in the API edits or deletes them, and a database trigger
// (migration 5_platform_auth_hardening) refuses DELETE and any UPDATE except the automatic
// "actor_id -> NULL" when an account is deleted. actor_label keeps who acted, as text.
// A database superuser (or TRUNCATE) can still bypass the trigger: see docs/PLATFORM_SECURITY.md.
import prisma from "../utils/prisma.js";
import { config } from "../config/env.js";

/** The environment this process writes audit rows in (o_sync_foundations, D-11). */
export const auditEnvironment = () => {
  const value = config.databaseTarget?.environment;
  return ["PRODUCTION", "OFFLINE", "TESTING", "DEVELOPMENT"].includes(value) ? value : "UNKNOWN";
};

/** { id, role, label } for a signed-in platform account (req.platform) or a loaded user. */
export function actorOf(who) {
  const user = who?.user || who;
  return { id: who.id, role: who.role, label: user?.email ?? user?.user_ref ?? null };
}

/**
 * Records one entry. `actor` is { id, role, label } or null (system / unknown).
 * Pass `tx` to write inside the same transaction as the change being recorded.
 * Never throws for logging problems outside a transaction (a failed log line must
 * not turn a refused sign-in into a 500), but it does report them (without details
 * that could hold personal data or secrets).
 */
export async function record({ actor = null, action, target = null, reason = null, details = null, req = null }, tx = null) {
  const data = {
    actor_id: actor?.id ?? null,
    actor_label: actor?.label ?? null,
    actor_role: actor?.role ?? "SYSTEM",
    action,
    target_type: target?.type ?? null,
    target_id: target?.id != null ? String(target.id) : null,
    reason,
    details: details ?? undefined,
    ip: req?.ip ?? null,
    environment: auditEnvironment(),
  };
  if (tx) return tx.auditLog.create({ data });
  try {
    return await prisma.auditLog.create({ data });
  } catch (err) {
    console.error(`Audit log write failed: ${action} (${err?.code || err?.name || "error"})`);
    return null;
  }
}
