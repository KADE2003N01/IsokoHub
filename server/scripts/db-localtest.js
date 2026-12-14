/**
 * npm run db:localtest -- <status|deploy|check|create> [--database isokohub_local_test_<name>]
 *
 * Runs Prisma migration commands against the ISOLATED LOCAL TEST database only.
 * Configuration comes from server/.env.local-test and nothing else; server/.env (which may hold
 * Neon / Production URLs) is never consulted. Before anything runs, both URLs must:
 *   - use a loopback host (127.0.0.1, localhost, ::1), and
 *   - name a database starting with "isokohub_local_test" (never the offline workspace
 *     database isokohub_local, never Neon).
 * The live connection is then asked for current_database() and must agree.
 * Only names are printed, never credentials.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function validateLocalTestTarget(values) {
  const problems = [];
  const names = [];
  for (const key of ["DATABASE_URL", "DIRECT_URL"]) {
    let url;
    try { url = new URL(values[key] || ""); } catch { problems.push(`${key} is missing or invalid in .env.local-test`); continue; }
    const db = decodeURIComponent(url.pathname.slice(1));
    if (!LOOPBACK.has(url.hostname)) problems.push(`${key} must use a loopback host`);
    if (!/^isokohub_local_test[a-z0-9_]*$/.test(db)) problems.push(`${key} must name an isokohub_local_test* database`);
    names.push(db);
  }
  if (names.length === 2 && names[0] !== names[1]) problems.push("DATABASE_URL and DIRECT_URL must name the same database");
  return { problems, database: names[0] };
}

function main() {
  const action = process.argv[2] || "status";
  const file = path.join(serverDir, ".env.local-test");
  if (!fs.existsSync(file)) { console.error("✗ server/.env.local-test is missing. Nothing was run."); process.exit(1); }
  const values = dotenv.parse(fs.readFileSync(file));
  // Optional: another isolated database on the same local test server (same credentials).
  const dbFlag = process.argv.indexOf("--database");
  const override = dbFlag > 0 ? process.argv[dbFlag + 1] : null;
  if (override) {
    if (!/^isokohub_local_test_[a-z0-9_]{1,40}$/.test(override)) { console.error("✗ --database must be isokohub_local_test_<name>. Nothing was run."); process.exit(1); }
    for (const key of ["DATABASE_URL", "DIRECT_URL"]) { const u = new URL(values[key]); u.pathname = `/${override}`; values[key] = u.toString(); }
  }
  const { problems, database } = validateLocalTestTarget(values);
  if (problems.length) { console.error(`✗ Refusing to run:\n  - ${problems.join("\n  - ")}`); process.exit(1); }
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
    USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, HOME: process.env.HOME,
    DATABASE_URL: values.DATABASE_URL, DIRECT_URL: values.DIRECT_URL,
    PRISMA_HIDE_UPDATE_MESSAGE: "1",
  };
  if (action === "create") {
    const admin = new URL(values.DIRECT_URL); admin.pathname = "/postgres";
    const r = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import { PrismaClient } from '@prisma/client'; const p = new PrismaClient({ datasources: { db: { url: process.env.ADMIN_URL } } });
       const name = process.env.NEW_DB; const rows = await p.$queryRawUnsafe('SELECT 1 FROM pg_database WHERE datname = $1', name);
       if (!rows.length) await p.$executeRawUnsafe('CREATE DATABASE "' + name + '" TEMPLATE template0 ENCODING ' + "'UTF8'");
       console.log(rows.length ? 'exists' : 'created'); await p.$disconnect();`],
    { cwd: serverDir, env: { ...env, ADMIN_URL: admin.toString(), NEW_DB: database }, encoding: "utf8" });
    if (r.status !== 0) { console.error("✗ Could not create the database."); process.exit(1); }
    console.log(`Local test database ${database}: ${String(r.stdout).trim()}.`);
    process.exit(0);
  }
  if (action === "drop") {
    // Only throwaway per-run end-to-end databases may be dropped; never the main test database.
    if (!/^isokohub_local_test_(sync_e2e_[a-z0-9]{6,16}_[po]|ops_e2e_[a-z0-9]{6,16})$/.test(database)) { console.error("✗ drop is only allowed for the per-run test databases isokohub_local_test_sync_e2e_<run>_p|o and isokohub_local_test_ops_e2e_<run>. Nothing was run."); process.exit(1); }
    const admin = new URL(values.DIRECT_URL); admin.pathname = "/postgres";
    const r = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import { PrismaClient } from '@prisma/client'; const p = new PrismaClient({ datasources: { db: { url: process.env.ADMIN_URL } } });
       await p.$executeRawUnsafe('DROP DATABASE IF EXISTS "' + process.env.OLD_DB + '" WITH (FORCE)'); console.log('dropped'); await p.$disconnect();`],
    { cwd: serverDir, env: { ...env, ADMIN_URL: admin.toString(), OLD_DB: database }, encoding: "utf8" });
    if (r.status !== 0) { console.error("✗ Could not drop the database."); process.exit(1); }
    console.log(`Local test database ${database}: dropped.`);
    process.exit(0);
  }
  // Confirm the live connection really is the local test database before any migration command.
  const probe = spawnSync(process.execPath, ["--input-type=module", "-e",
    "import { PrismaClient } from '@prisma/client'; const p = new PrismaClient(); const [r] = await p.$queryRawUnsafe('SELECT current_database() AS db'); console.log(r.db); await p.$disconnect();"],
  { cwd: serverDir, env, encoding: "utf8" });
  const live = String(probe.stdout || "").trim();
  if (probe.status !== 0 || live !== database) { console.error("✗ Could not confirm the live database is the local test database. Nothing was run."); process.exit(1); }
  console.log(`Target: local test database ${database} on loopback (confirmed live).`);
  if (action === "check") process.exit(0);
  const args = { status: ["migrate", "status"], deploy: ["migrate", "deploy"], generate: ["generate"] }[action];
  if (!args) { console.error("Usage: npm run db:localtest -- status|deploy|check|create|drop [--database isokohub_local_test_<name>]"); process.exit(1); }
  const prismaBin = path.join(serverDir, "node_modules", "prisma", "build", "index.js");
  const r = spawnSync(process.execPath, [prismaBin, ...args], { cwd: serverDir, env, stdio: "inherit" });
  process.exit(r.status ?? 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
