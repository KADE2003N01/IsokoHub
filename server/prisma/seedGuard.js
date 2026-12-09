// Guard for `npm run db:seed` (D1): the demo seed empties tables, so it runs ONLY on a
// database it can positively identify as a fresh development/test database:
//   - not production (NODE_ENV);
//   - no audit records at all (an audit trail means real platform activity);
//   - no platform owner or administrator;
//   - every account is a seed account (@campusbite.test) — or there are no accounts yet.
// Anything else (for example the shared IsokoHub database, which holds real accounts, the
// platform owner and an audit trail) is refused before anything is deleted.
//
// The reset itself deletes rows instead of TRUNCATE ... CASCADE: TRUNCATE would reach the
// append-only "AuditLog" (it references "User") and is refused there since migration 5.
// The audit log is never touched (the guard has proved it empty).

export const SEED_EMAIL_DOMAIN = "@campusbite.test";

/** Returns the reasons this database must not be reset (empty = fresh, allowed). Read-only. */
export async function seedRefusals(prisma, env = process.env) {
  const reasons = [];
  if (env.NODE_ENV === "production") reasons.push("NODE_ENV is production");
  const [s] = await prisma.$queryRawUnsafe(`
    SELECT
      to_regclass(format('%I.%I', current_schema(), 'AuditLog')) IS NOT NULL AS has_audit,
      (SELECT count(*)::int FROM "User" WHERE role::text IN ('PLATFORM_OWNER', 'PLATFORM_ADMIN')) AS platform_accounts,
      (SELECT count(*)::int FROM "User" WHERE lower(email) NOT LIKE '%${SEED_EMAIL_DOMAIN}') AS other_accounts`);
  if (s.has_audit) {
    const [a] = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "AuditLog"`);
    if (a.n > 0) reasons.push(`the audit log has ${a.n} record(s)`);
  }
  if (s.platform_accounts > 0) reasons.push(`it has ${s.platform_accounts} platform owner/administrator account(s)`);
  if (s.other_accounts > 0) reasons.push(`it has ${s.other_accounts} account(s) that the seed didn't create`);
  return reasons;
}

// Children before parents. "AuditLog" is deliberately absent.
const RESET_ORDER = [
  "ReviewPhoto", "Review", "Favorite", "OrderItem", "Order", "Promo", "MenuItem", "Vendor",
  "AuthToken", "RecoveryCode", "PlatformAuthState", "PlatformInvitation", "PlatformAdmin", "User", "AuthRateLimit",
];

/** Empties the seed's tables and restarts their id sequences, in one transaction. */
export async function resetForSeed(prisma) {
  await prisma.$transaction(
    async (tx) => {
      for (const table of RESET_ORDER) {
        const [{ exists }] = await tx.$queryRawUnsafe(`SELECT to_regclass(format('%I.%I', current_schema(), $1)) IS NOT NULL AS exists`, table);
        if (!exists) continue;
        await tx.$executeRawUnsafe(`DELETE FROM "${table}"`);
        const [{ seq }] = await tx.$queryRawUnsafe(
          `SELECT pg_get_serial_sequence(format('%I.%I', current_schema(), $1), 'id') AS seq
           WHERE EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'id')
           UNION ALL SELECT NULL LIMIT 1`,
          table,
        );
        if (seq) await tx.$executeRawUnsafe(`ALTER SEQUENCE ${seq} RESTART WITH 1`);
      }
    },
    { timeout: 120000, maxWait: 30000 },
  );
}
