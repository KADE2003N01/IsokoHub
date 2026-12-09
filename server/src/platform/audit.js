// Append-only audit log for the Admin Portal. Entries are only ever created here;
// nothing in the API edits or deletes them.
import prisma from "../utils/prisma.js";

/**
 * Records one entry. `actor` is { id, role } or null (system / unknown).
 * Pass `tx` to write inside the same transaction as the change being recorded.
 * Never throws for logging problems outside a transaction (a failed log line must
 * not turn a refused sign-in into a 500), but it does report them.
 */
export async function record({ actor = null, action, target = null, reason = null, details = null, req = null }, tx = null) {
  const data = {
    actor_id: actor?.id ?? null,
    actor_role: actor?.role ?? "SYSTEM",
    action,
    target_type: target?.type ?? null,
    target_id: target?.id != null ? String(target.id) : null,
    reason,
    details: details ?? undefined,
    ip: req?.ip ?? null,
  };
  if (tx) return tx.auditLog.create({ data });
  try {
    return await prisma.auditLog.create({ data });
  } catch (err) {
    console.error("Audit log write failed:", action, err?.message);
    return null;
  }
}
