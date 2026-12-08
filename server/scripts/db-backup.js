/**
 * Read-only backup of the database the backend is configured for.
 *
 *   npm run db:backup
 *   BACKUP_DIR=D:/isokohub-backups npm run db:backup
 *
 * Uses pg_dump (custom format, restore with pg_restore). The dump goes OUTSIDE the
 * repository by default: <repo>/../database/backups. It reads DIRECT_URL (or
 * DATABASE_URL) from server/.env and never prints the password.
 * Set PG_DUMP to the full path of pg_dump if it is not on your PATH.
 */
import "dotenv/config";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!raw) {
  console.error("DIRECT_URL / DATABASE_URL is not set in server/.env");
  process.exit(1);
}

const url = new URL(raw);
const password = decodeURIComponent(url.password);
url.password = "";
// Prisma-only query options that libpq/pg_dump does not understand.
for (const key of ["pgbouncer", "schema", "connection_limit", "pool_timeout", "statement_cache_size"]) {
  url.searchParams.delete(key);
}

const outDir = path.resolve(process.env.BACKUP_DIR || path.join(here, "../../../database/backups"));
mkdirSync(outDir, { recursive: true });
const dbName = url.pathname.replace(/^\//, "") || "db";
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const file = path.join(outDir, `${dbName}-${stamp}.dump`);

console.log(`Backing up database "${dbName}" on ${url.hostname} -> ${file}`);
const result = spawnSync(
  process.env.PG_DUMP || "pg_dump",
  ["--format=custom", "--no-owner", "--no-privileges", `--file=${file}`, `--dbname=${url.toString()}`],
  { stdio: "inherit", env: { ...process.env, PGPASSWORD: password } },
);

if (result.error) {
  rmSync(file, { force: true });
  console.error(`Could not run pg_dump (${result.error.code}). Install PostgreSQL client tools or set PG_DUMP.`);
  process.exit(1);
}
if (result.status !== 0) {
  rmSync(file, { force: true }); // drop the partial dump from the failed run
  process.exit(result.status);
}
console.log("Backup complete. Restore with: pg_restore --no-owner --dbname=<target-url> <file>");
