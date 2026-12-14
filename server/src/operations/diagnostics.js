// System Configuration & Diagnostics: what this process is connected to and whether it is
// healthy. Read-only; never prints secrets (URLs are reduced to host / port / database name).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import prisma from "../utils/prisma.js";
import { config } from "../config/env.js";
import { authorize } from "../platform/actors.js";
import { RUNTIME_DIR } from "../utils/runtimeStatus.js";
import { syncRole, storageRoot } from "../sync/environment.js";
import { codeMigrations } from "./backup.js";

export async function report(actor) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  const t0 = process.hrtime.bigint();
  await prisma.$queryRawUnsafe("SELECT 1");
  const dbLatencyMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const [{ v, d, ro }] = await prisma.$queryRawUnsafe(`SELECT current_setting('server_version') AS v, current_database() AS d, current_setting('default_transaction_read_only') AS ro`);
  const applied = await prisma.$queryRawUnsafe(`SELECT migration_name AS name, checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`);
  const appliedMap = new Map(applied.map((m) => [m.name, m.checksum]));
  const code = codeMigrations();
  const pending = code.filter((m) => !appliedMap.has(m.name)).map((m) => m.name);
  const changed = code.filter((m) => appliedMap.has(m.name) && appliedMap.get(m.name) !== m.checksum).map((m) => m.name);
  const unknown = [...appliedMap.keys()].filter((n) => !code.some((m) => m.name === n));
  const servers = fs.existsSync(RUNTIME_DIR) ? fs.readdirSync(RUNTIME_DIR).filter((n) => /^backend-.*\.json$/.test(n)).map((n) => { try { return JSON.parse(fs.readFileSync(path.join(RUNTIME_DIR, n), "utf8")); } catch { return null; } }).filter(Boolean)
    .map((r) => ({ pid: r.processId, environment: r.environment, database: r.databaseName, port: r.backendPort, since: r.startupTime, alive: (() => { try { process.kill(r.processId, 0); return true; } catch { return false; } })() })) : [];
  const keys = await prisma.syncKey.groupBy({ by: ["ownership", "purpose", "status"], _count: true }).catch(() => []);
  const mem = process.memoryUsage();
  const t = config.databaseTarget;
  const checks = [
    { check: "Environment identified", ok: t.environment !== "UNKNOWN", detail: t.environment },
    { check: "Database reachable", ok: true, detail: `${dbLatencyMs.toFixed(1)} ms` },
    { check: "Migrations match the code", ok: !pending.length && !changed.length && !unknown.length, detail: pending.length ? `${pending.length} pending` : changed.length ? `${changed.length} changed since applied` : unknown.length ? `${unknown.length} unknown to this code` : `${code.length} applied, checksums match` },
    { check: "Synchronization role", ok: true, detail: syncRole() ?? "none (sync disabled here)" },
  ];
  return {
    environment: t.environment, database: { type: t.databaseType, name: d, host: t.host, port: t.port, serverVersion: v, readOnlyConnection: ro === "on", latencyMs: Math.round(dbLatencyMs * 10) / 10 },
    configurationSource: config.databaseConfigSource, offlineIgnoredSettings: config.ignoredOfflineSettings ?? [],
    migrations: { code: code.length, applied: appliedMap.size, pending, changed, unknown },
    process: { pid: process.pid, node: process.version, platform: `${os.platform()} ${os.release()}`, uptimeSeconds: Math.round(process.uptime()), rssMB: Math.round(mem.rss / 1048576), heapUsedMB: Math.round(mem.heapUsed / 1048576) },
    storageRoot: storageRoot(), runningServers: servers, syncKeys: keys.map((k) => ({ ownership: k.ownership, purpose: k.purpose, status: k.status, count: k._count })),
    checks, healthy: checks.every((c) => c.ok),
  };
}
