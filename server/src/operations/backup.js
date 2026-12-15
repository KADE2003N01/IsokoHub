// Database backup and recovery for LOCAL databases (the offline workspace, local test and
// development databases). Production (Neon) is backed up by its provider and is never a target:
// every operation here refuses PRODUCTION and UNKNOWN environments, and a restore only ever goes
// into the database this process is configured for, after it was checked to be local.
//
// A backup = <name>.dump (pg_dump custom format) + <name>.dump.json (identity: environment,
// database, server version, every applied migration with its checksum). Only the database is
// dumped: environment files, keys on disk and uploads are never part of it. Sync private keys
// inside the database are encrypted with this environment's PLATFORM_SECRET_KEY.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import prisma from "../utils/prisma.js";
import { config } from "../config/env.js";
import * as audit from "../platform/audit.js";
import { authorize, auditActor, auditDetails, parseReason, CONFLICT, NOT_FOUND } from "../platform/actors.js";
import { AppError } from "../utils/errors.js";
import { RUNTIME_DIR } from "../utils/runtimeStatus.js";
import { backupsDir, assertCapacity, invalidateUsage } from "./storage.js";
import { routineReason } from "../platform/reasons.js";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);
const ALLOWED_ENV = new Set(["OFFLINE", "TESTING", "DEVELOPMENT"]);
const ownerRead = (actor) => authorize(actor, { ownerOnly: true, kind: "read" });
const ownerChange = (actor) => authorize(actor, { ownerOnly: true, kind: "grant" });

/** The database this process uses, as a local backup/restore target, or a refusal. */
function localTarget() {
  const env = config.databaseTarget.environment;
  if (!ALLOWED_ENV.has(env)) throw new AppError(`Backup and restore work only on local databases (offline workspace, testing or development). This process is connected to a ${env} database. Nothing was done.`, 409, "BACKUP_WRONG_ENVIRONMENT");
  const raw = process.env.DIRECT_URL || config.databaseUrl;
  const u = new URL(raw);
  if (!LOOPBACK.has(u.hostname)) throw new AppError("The configured database is not on this computer. Nothing was done.", 409, "BACKUP_WRONG_ENVIRONMENT");
  const database = decodeURIComponent(u.pathname.slice(1));
  const libpq = { PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: database, PGCONNECT_TIMEOUT: "10" };
  return { environment: env, database, host: u.hostname, port: Number(u.port || 5432), libpq };
}

// ── PostgreSQL client tools ──
function pgBin(tool) {
  const exe = process.platform === "win32" ? `${tool}.exe` : tool;
  const candidates = [];
  if (process.env.PG_BIN_DIR) candidates.push(path.join(process.env.PG_BIN_DIR, exe));
  if (process.platform === "win32") {
    const root = "C:/Program Files/PostgreSQL";
    if (fs.existsSync(root)) for (const v of fs.readdirSync(root).sort((a, b) => Number(b) - Number(a))) candidates.push(path.join(root, v, "bin", exe));
  }
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) if (dir) candidates.push(path.join(dir, exe));
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) throw new AppError(`${tool} was not found. Install the PostgreSQL client tools or set PG_BIN_DIR. Nothing was done.`, 409, "PG_TOOLS_MISSING");
  return found;
}
function runTool(tool, args, libpq, { timeout = 15 * 60 * 1000 } = {}) {
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, ...libpq };
  const r = spawnSync(pgBin(tool), args, { env, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  // Tool messages can name the database or user; they never carry the password (passed in env).
  return { ok: r.status === 0, status: r.status, stdout: r.stdout || "", stderr: String(r.stderr || "").split("\n").filter(Boolean).slice(-5).join(" | ").slice(0, 500) };
}
const toolMajor = (tool) => Number((/(\d+)(?:\.\d+)?/.exec(runTool(tool, ["--version"], {}).stdout) || [])[1] || 0);

// ── Identity of a database and of the code's migrations ──
async function databaseIdentity(db = prisma) {
  const [{ v, d }] = await db.$queryRawUnsafe(`SELECT current_setting('server_version_num') AS v, current_database() AS d`);
  const migrations = await db.$queryRawUnsafe(`SELECT migration_name AS name, checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`);
  return { serverVersionNum: Number(v), serverMajor: Math.floor(Number(v) / 10000), database: d, migrations: migrations.map((m) => ({ name: m.name, checksum: m.checksum })) };
}
/** The migrations this code ships, with Prisma's checksum (sha256 of migration.sql). */
export function codeMigrations() {
  const dir = path.join(serverDir, "prisma", "migrations");
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, "migration.sql")))
    .map((e) => ({ name: e.name, checksum: crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, e.name, "migration.sql"))).digest("hex") }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
/** Compares a backup's migrations with the code's, by name AND checksum. */
export function migrationCompatibility(backupMigrations) {
  const code = new Map(codeMigrations().map((m) => [m.name, m.checksum]));
  const mine = new Map(backupMigrations.map((m) => [m.name, m.checksum]));
  const unknown = [...mine.keys()].filter((n) => !code.has(n));
  const changed = [...mine.keys()].filter((n) => code.has(n) && code.get(n) !== mine.get(n));
  const missing = [...code.keys()].filter((n) => !mine.has(n));
  const verdict = unknown.length || changed.length ? "INCOMPATIBLE" : missing.length ? "OLDER" : "IDENTICAL";
  const explain = { IDENTICAL: "Same migrations as this code (names and checksums).", OLDER: `The backup lacks ${missing.length} newer migration(s); after a restore run the database deploy to bring it up to date.`, INCOMPATIBLE: `The backup has migrations this code does not know or that differ (${[...unknown, ...changed].slice(0, 5).join(", ")}). Restoring it under this code is refused.` }[verdict];
  return { verdict, explain, unknown, changed, missing };
}
const sha256File = (p) => new Promise((resolve, reject) => { const h = crypto.createHash("sha256"); fs.createReadStream(p).on("data", (c) => h.update(c)).on("end", () => resolve(h.digest("hex"))).on("error", reject); });
const shape = (r) => r && ({ id: r.id, file: r.file_name, kind: r.kind, environment: r.environment, database: r.database_name, serverVersion: r.server_version, latestMigration: r.latest_migration, sizeBytes: Number(r.size_bytes), sha256: r.sha256, status: r.status, protected: r.protected, createdAt: r.created_at, verifiedAt: r.verified_at, createdBy: r.created_by_label, reason: r.reason });

// ── Create ──
export async function create(actor, { reason: rawReason, kind = "MANUAL" } = {}, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  const target = localTarget();
  const ident = await databaseIdentity();
  const [{ size }] = await prisma.$queryRawUnsafe(`SELECT pg_database_size(current_database())::bigint AS size`);
  await assertCapacity("BACKUPS", Math.ceil(Number(size) / 3), { essential: kind === "SAFETY" });
  const dumpMajor = toolMajor("pg_dump");
  if (dumpMajor < ident.serverMajor) throw new AppError(`pg_dump ${dumpMajor} is older than the database server (${ident.serverMajor}). Install matching client tools. Nothing was done.`, 409, "PG_TOOLS_TOO_OLD");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
  const name = `isokohub-${target.environment.toLowerCase()}-${target.database}-${stamp}-${crypto.randomBytes(3).toString("hex")}.dump`;
  const dir = backupsDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const r = runTool("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", `--file=${file}`], target.libpq);
  if (!r.ok) { fs.rmSync(file, { force: true }); throw new AppError(`The backup failed (pg_dump exit ${r.status}): ${r.stderr}. Nothing was recorded.`, 500, "BACKUP_FAILED"); }
  const meta = { format: "isokohub-backup/1", file: name, environment: target.environment, database: target.database, server_version_num: ident.serverVersionNum, pg_dump_major: dumpMajor, created_at: new Date().toISOString(), migrations: ident.migrations };
  fs.writeFileSync(`${file}.json`, JSON.stringify(meta, null, 2));
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.backupRecord.create({ data: { file_name: name, kind, reason, environment: target.environment, database_name: target.database, server_version: String(ident.serverVersionNum), latest_migration: ident.migrations.at(-1)?.name ?? null, size_bytes: BigInt(fs.statSync(file).size), sha256: await sha256File(file), created_by_label: actor.label } });
    await audit.record({ actor: auditActor(actor), action: "backup.created", target: { type: "BackupRecord", id: created.id }, reason, details: auditDetails(actor, { file: name, kind, environment: target.environment, database: target.database, size_bytes: Number(created.size_bytes), sha256: created.sha256, migrations: ident.migrations.length }), req }, tx);
    return created;
  });
  invalidateUsage("BACKUPS");
  const verified = await verifyRecord(row, actor, req);
  return { backup: shape(verified.record), verification: verified.result };
}

// ── Verify ──
async function verifyRecord(row, actor, req) {
  const file = path.join(backupsDir(), row.file_name);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ check: name, ok, detail });
  let status = "VERIFIED";
  if (!fs.existsSync(file)) { add("file present", false, "the backup file is missing"); status = "MISSING"; }
  else {
    add("file present", true, `${fs.statSync(file).size} bytes`);
    const hash = await sha256File(file);
    add("checksum", hash === row.sha256, hash === row.sha256 ? "matches the recorded SHA-256" : "DOES NOT MATCH: the file was altered or corrupted");
    const list = runTool("pg_restore", ["--list", file], {});
    add("readable by pg_restore", list.ok, list.ok ? "the archive table of contents was read" : list.stderr);
    add("contains the migration history", list.ok && /TABLE DATA public _prisma_migrations/.test(list.stdout), "_prisma_migrations data present");
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(`${file}.json`, "utf8")); } catch { /* reported */ }
    add("identity file", !!meta && meta.file === row.file_name && meta.database === row.database_name && meta.environment === row.environment, meta ? `${meta.environment} / ${meta.database}` : "missing or unreadable");
    if (meta) {
      const restoreMajor = toolMajor("pg_restore");
      const backupMajor = Math.floor(meta.server_version_num / 10000);
      add("PostgreSQL compatibility", restoreMajor >= backupMajor, `backup from server ${backupMajor}, pg_restore ${restoreMajor}`);
      const mig = migrationCompatibility(meta.migrations);
      add("migration compatibility", mig.verdict !== "INCOMPATIBLE", mig.explain);
    }
    if (checks.some((c) => !c.ok)) status = "FAILED_VERIFICATION";
  }
  const updated = await prisma.backupRecord.update({ where: { id: row.id }, data: { status, verified_at: status === "VERIFIED" ? new Date() : row.verified_at } });
  await audit.record({ actor: auditActor(actor), action: status === "VERIFIED" ? "backup.verified" : "backup.verification_failed", target: { type: "BackupRecord", id: row.id }, details: auditDetails(actor, { file: row.file_name, status, failed: checks.filter((c) => !c.ok).map((c) => c.check) }), req });
  return { record: updated, result: { status, checks } };
}

export async function verify(actor, { id }, req = null) {
  ownerRead(actor);
  const row = await recordOr404(id);
  const { record, result } = await verifyRecord(row, actor, req);
  return { backup: shape(record), ...result };
}

async function recordOr404(id) {
  const n = Number(id);
  const row = Number.isSafeInteger(n) ? await prisma.backupRecord.findUnique({ where: { id: n } }) : null;
  if (!row || row.deleted_at) throw NOT_FOUND("Backup");
  return row;
}

export async function list(actor, { page = 1, pageSize = 25 } = {}) {
  ownerRead(actor);
  const size = Math.min(100, Math.max(1, Number(pageSize) || 25)); const p = Math.max(1, Number(page) || 1);
  const where = { deleted_at: null };
  const [total, rows, latest] = await Promise.all([prisma.backupRecord.count({ where }), prisma.backupRecord.findMany({ where, orderBy: { created_at: "desc" }, skip: (p - 1) * size, take: size }), prisma.backupRecord.findFirst({ where: { ...where, status: "VERIFIED" }, orderBy: { created_at: "desc" } })]);
  let environment = config.databaseTarget.environment;
  return { environment, available: ALLOWED_ENV.has(environment), latestVerified: shape(latest), total, page: p, pages: Math.max(1, Math.ceil(total / size)), items: rows.map(shape) };
}

export async function setProtected(actor, { id, protect, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const row = await recordOr404(id);
  return prisma.$transaction(async (tx) => {
    const u = await tx.backupRecord.update({ where: { id: row.id }, data: { protected: !!protect } });
    await audit.record({ actor: auditActor(actor), action: protect ? "backup.protected" : "backup.unprotected", target: { type: "BackupRecord", id: row.id }, reason, details: auditDetails(actor, { file: row.file_name }), req }, tx);
    return shape(u);
  });
}

// ── Restore ──
/** Running IsokoHub servers on the target database (from their runtime records). */
function runningServers(database) {
  if (!fs.existsSync(RUNTIME_DIR)) return [];
  return fs.readdirSync(RUNTIME_DIR).filter((n) => /^backend-\d+-.*\.json$/.test(n)).map((n) => { try { return JSON.parse(fs.readFileSync(path.join(RUNTIME_DIR, n), "utf8")); } catch { return null; } })
    .filter((r) => r && r.databaseName === database && r.processId !== process.pid && (() => { try { process.kill(r.processId, 0); return true; } catch { return false; } })());
}

export async function restorePreview(actor, { id }) {
  ownerRead(actor);
  const row = await recordOr404(id);
  let target = null, targetProblem = null;
  try { target = localTarget(); } catch (e) { targetProblem = e.message; }
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(path.join(backupsDir(), `${row.file_name}.json`), "utf8")); } catch { /* reported */ }
  const mig = meta ? migrationCompatibility(meta.migrations) : { verdict: "UNKNOWN", explain: "The identity file is missing." };
  const current = target ? await databaseIdentity() : null;
  const servers = target ? runningServers(target.database) : [];
  const [{ size }] = await prisma.$queryRawUnsafe(`SELECT pg_database_size(current_database())::bigint AS size`);
  const blockers = [
    targetProblem,
    row.status !== "VERIFIED" && `The backup is ${row.status}; verify it first (backup:verify).`,
    mig.verdict === "INCOMPATIBLE" && mig.explain,
    target && row.environment !== target.environment && `The backup comes from a ${row.environment} database; the target is ${target.environment}. Cross-environment restores are refused.`,
    servers.length && `${servers.length} IsokoHub server(s) are running on ${target.database} (process ${servers.map((s) => s.processId).join(", ")}). Stop them first; a restore never runs under a live server.`,
  ].filter(Boolean);
  return {
    backup: shape(row),
    source: meta && { environment: meta.environment, database: meta.database, serverVersion: meta.server_version_num, createdAt: meta.created_at, migrations: meta.migrations.length },
    target: target && { environment: target.environment, database: target.database, host: target.host, port: target.port, currentMigrations: current.migrations.length, currentSizeBytes: Number(size) },
    postgresCompatibility: meta ? { backupServerMajor: Math.floor(meta.server_version_num / 10000), pgRestoreMajor: toolMajor("pg_restore") } : null,
    migrationCompatibility: mig,
    impact: "Every table in the target database is replaced by the backup's contents in one transaction. Changes made after the backup was taken are lost, except the backup history itself, which is carried over.",
    recovery: "A SAFETY backup of the current database is taken first and verified; if anything goes wrong it can be restored the same way.",
    canRestore: blockers.length === 0,
    blockers,
  };
}

export async function restore(actor, { id, confirmDatabase, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const preview = await restorePreview(actor, { id });
  if (!preview.canRestore) throw new AppError(`Restore refused: ${preview.blockers.join(" ")} Nothing was changed.`, 409, "RESTORE_REFUSED");
  const target = localTarget();
  if (confirmDatabase !== target.database) throw new AppError(`Type the target database name (${target.database}) to confirm. Nothing was changed.`, 400, "RESTORE_CONFIRMATION");
  const row = await recordOr404(id);
  // 1. Safety snapshot of the current state (essential: never blocked by the quota).
  const safety = await create(actor, { reason: `Safety backup before restoring backup #${row.id}`, kind: "SAFETY" }, req);
  if (safety.backup.status !== "VERIFIED") throw new AppError("The safety backup could not be verified. Nothing was restored.", 500, "RESTORE_SAFETY_FAILED");
  // 2. Keep backup history across the restore (it lives in the database being replaced).
  const history = await prisma.backupRecord.findMany();
  await prisma.$disconnect();
  // 3. Restore in one transaction: any failure leaves the database as it was.
  const r = runTool("pg_restore", ["--clean", "--if-exists", "--no-owner", "--no-privileges", "--single-transaction", "--exit-on-error", `--dbname=${target.database}`, path.join(backupsDir(), row.file_name)], target.libpq, { timeout: 60 * 60 * 1000 });
  if (!r.ok) {
    await audit.record({ actor: auditActor(actor), action: "backup.restore_failed", target: { type: "BackupRecord", id: row.id }, reason, details: auditDetails(actor, { file: row.file_name, database: target.database, error: r.stderr, safety_backup: safety.backup.id, database_unchanged: true }), req });
    throw new AppError(`The restore failed and was rolled back; the database is unchanged (${r.stderr}).`, 500, "RESTORE_FAILED");
  }
  // 4. Carry the backup history over, then verify the restored database.
  for (const h of history) {
    const { id: _id, ...data } = h;
    await prisma.backupRecord.upsert({ where: { file_name: h.file_name }, create: data, update: { status: h.status, verified_at: h.verified_at, protected: h.protected, deleted_at: h.deleted_at } });
  }
  const after = await databaseIdentity();
  const meta = JSON.parse(fs.readFileSync(path.join(backupsDir(), `${row.file_name}.json`), "utf8"));
  const migrationsMatch = JSON.stringify(after.migrations) === JSON.stringify(meta.migrations);
  const health = { database: after.database === target.database, migrationsMatchBackup: migrationsMatch, connected: true };
  await audit.record({ actor: auditActor(actor), action: "backup.restored", target: { type: "BackupRecord", id: row.id }, reason, details: auditDetails(actor, { file: row.file_name, database: target.database, safety_backup: safety.backup.id, health }), req });
  return {
    restored: row.file_name, database: target.database, safetyBackup: safety.backup, health,
    next: preview.migrationCompatibility.verdict === "OLDER" ? "Bring the schema up to date (npm run db:offline:deploy offline), then start the server and check the overview." : "Start the server again and check the overview.",
  };
}
