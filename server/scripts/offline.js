/**
 * Explicit offline entry point. It reads .env.offline as the sole configuration source,
 * validates both Prisma URLs against loopback/isokohub_local, then starts one allowed
 * offline operation. Existing online scripts do not route through this file.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(serverDir, ".env.offline");
const fail = (message) => { console.error(`Offline configuration error: ${message}`); process.exit(1); };

if (!fs.existsSync(envFile)) fail("server/.env.offline is missing. Copy .env.offline.example and set local values.");
const offline = dotenv.parse(fs.readFileSync(envFile));
for (const key of ["DATABASE_URL", "DIRECT_URL", "JWT_SECRET", "PLATFORM_SECRET_KEY", "PLATFORM_JWT_SECRET"]) {
  if (!offline[key]?.trim()) fail(`${key} must be set in server/.env.offline.`);
  if (/^REPLACE_/i.test(offline[key].trim())) fail(`${key} still has its example placeholder in server/.env.offline.`);
}
if (new Set([offline.JWT_SECRET, offline.PLATFORM_SECRET_KEY, offline.PLATFORM_JWT_SECRET]).size !== 3) {
  fail("JWT_SECRET, PLATFORM_SECRET_KEY and PLATFORM_JWT_SECRET must be different values.");
}
if ((offline.NODE_ENV || "development") === "production") fail("NODE_ENV=production is not allowed in offline mode.");

function localDbUrl(key) {
  let url;
  try { url = new URL(offline[key]); } catch { fail(`${key} must be a valid PostgreSQL URL.`); }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) fail(`${key} must use PostgreSQL.`);
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!(["localhost", "127.0.0.1", "::1"].includes(url.hostname) && database === "isokohub_local")) {
    fail(`${key} must target loopback PostgreSQL database isokohub_local; refusing to run.`);
  }
  return url;
}
const appUrl = localDbUrl("DATABASE_URL");
const directUrl = localDbUrl("DIRECT_URL");
if (appUrl.hostname !== directUrl.hostname || appUrl.port !== directUrl.port || appUrl.pathname !== directUrl.pathname) {
  fail("DATABASE_URL and DIRECT_URL must target the same local database.");
}

const action = process.argv[2];
const targets = {
  dev: { command: process.execPath, args: ["--watch", "--watch-path=src", "src/index.js"] },
  "db:check": { command: process.execPath, args: ["scripts/db-check.js"] },
  "db:status": { command: process.execPath, args: ["node_modules/prisma/build/index.js", "migrate", "status"] },
  "db:deploy": { command: process.execPath, args: ["node_modules/prisma/build/index.js", "migrate", "deploy"] },
  // The unified Operations CLI against the offline workspace (npm run ops:offline -- <command>).
  ops: { command: process.execPath, args: ["scripts/ops/index.js", ...process.argv.slice(3)] },
};
if (!targets[action]) fail("supported actions: dev, db:check, db:status, db:deploy, ops.");

// Pass only OS process essentials plus values explicitly stored in .env.offline. In
// particular, never inherit DATABASE_URL or secrets from a terminal or online .env.
const env = {};
for (const key of ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "ComSpec", "PATHEXT"]) {
  if (process.env[key] !== undefined) env[key] = process.env[key];
}
Object.assign(env, offline, {
  ISOKOHUB_ENV: "offline",
  NODE_ENV: offline.NODE_ENV || "development",
  DOTENV_CONFIG_PATH: ".env.offline",
});
const child = spawn(targets[action].command, targets[action].args, { cwd: serverDir, env, stdio: "inherit", windowsHide: true });
child.on("error", (error) => { console.error(`Could not start offline action: ${error.message}`); process.exitCode = 1; });
child.on("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
