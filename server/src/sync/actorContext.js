// Who is acting, for the database outbox-capture triggers (migration t_offline_capture).
// Values are transaction-local (set_config(..., true)): they vanish at COMMIT/ROLLBACK and never
// leak to another request sharing the pooled connection. Call inside prisma.$transaction.
import { auditActor } from "../platform/actors.js";
import { isOfflineRole } from "./environment.js";

/** `actor`: a platform/terminal actor, or { id, role, label } for a signed-in marketplace user. */
export async function setActor(tx, actor) {
  if (!isOfflineRole()) return; // only the offline workspace captures changes
  const a = actor?.kind ? auditActor(actor) : { id: actor?.id ?? null, role: actor?.role ?? "UNATTRIBUTED", label: actor?.label ?? null };
  await tx.$executeRaw`SELECT set_config('isokohub.actor_role', ${String(a.role || "UNATTRIBUTED")}, true), set_config('isokohub.actor_label', ${String(a.label ?? "")}, true), set_config('isokohub.actor_id', ${a.id != null ? String(a.id) : ""}, true)`;
}

/** Marks the transaction as the sync importer: mirrors may be written and nothing is captured. */
export async function markSyncImport(tx) {
  await tx.$executeRaw`SELECT set_config('isokohub.sync_import', 'on', true)`;
}

/** A marketplace user (req.user) as an outbox actor. */
export const userActor = (user) => (user ? { id: user.id, role: user.role, label: user.user_ref ? `user ${user.user_ref}` : `user #${user.id}` } : null);

/**
 * Runs `fn(db)` as `actor`. Offline: inside a transaction that carries the actor for the capture
 * triggers. Elsewhere: directly on `db` (no transaction, no extra round-trip).
 */
export async function attributed(db, actor, fn) {
  if (!isOfflineRole()) return fn(db);
  return db.$transaction(async (tx) => { await setActor(tx, actor); return fn(tx); });
}
