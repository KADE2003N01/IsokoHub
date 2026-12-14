import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const RUNTIME_DIR = path.join(serverDir, ".runtime");
let identity = null;
let statusPath = null;

export async function verifyDatabase(prisma, config) {
  await prisma.$connect();
  const rows = await prisma.$queryRaw`SELECT current_database() AS database_name`;
  const actualName = String(rows[0]?.database_name || "UNKNOWN").replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 63);
  if (actualName !== config.databaseTarget.databaseName) {
    throw new Error("The connected PostgreSQL database does not match the validated database target.");
  }
  return actualName;
}

export async function migrationStatus(prisma) {
  try {
    const localDir = path.join(serverDir, "prisma", "migrations");
    const local = fs.readdirSync(localDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(localDir, entry.name, "migration.sql")))
      .map((entry) => entry.name);
    const rows = await prisma.$queryRaw`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    const applied = new Set(rows.map((row) => row.migration_name));
    const pending = local.filter((name) => !applied.has(name));
    const extra = [...applied].filter((name) => !local.includes(name));
    return {
      status: extra.length ? "OUT_OF_SYNC" : pending.length ? "PENDING" : "UP_TO_DATE",
      applied: applied.size,
      expected: local.length,
      pending: pending.length,
    };
  } catch {
    return { status: "UNKNOWN", applied: null, expected: null, pending: null };
  }
}

export function registerRuntime(config, port, actualDatabaseName, bindHost) {
  identity = {
    instanceId: crypto.randomBytes(16).toString("hex"),
    environment: config.databaseTarget.environment,
    databaseType: config.databaseTarget.databaseType,
    databaseName: actualDatabaseName,
    host: config.databaseTarget.host,
    databasePort: config.databaseTarget.port,
    processId: process.pid,
    backendPort: port,
    backendHost: bindHost ?? null,
    configurationSource: config.databaseConfigSource,
    startupTime: new Date().toISOString(),
    connectionVerifiedAt: new Date().toISOString(),
  };
  return identity;
}

export function writeRuntimeRecord() {
  if (!identity) throw new Error("Runtime identity is not registered.");
  fs.mkdirSync(RUNTIME_DIR, { recursive: true, mode: 0o700 });
  statusPath = path.join(RUNTIME_DIR, `backend-${process.pid}-${identity.instanceId.slice(0, 12)}.json`);
  const tmp = `${statusPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(identity), { encoding: "utf8", mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, statusPath);
  process.once("exit", removeOwnedRuntimeRecord);
}

export function removeOwnedRuntimeRecord() {
  if (!statusPath || !identity) return;
  try {
    const record = JSON.parse(fs.readFileSync(statusPath, "utf8"));
    if (record.processId === process.pid && record.instanceId === identity.instanceId) fs.unlinkSync(statusPath);
  } catch { /* Missing or unreadable records are left for safe stale-record assessment. */ }
}

export function getRuntimeIdentity() { return identity; }
