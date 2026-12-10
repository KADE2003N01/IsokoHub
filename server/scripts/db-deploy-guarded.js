/**
 * Apply migrations ONLY to the database you name; refuses if the effective DIRECT_URL is anything else.
 *
 *   npm run db:deploy:testing      only if DIRECT_URL is the testing branch
 *   npm run db:deploy:production   only if DIRECT_URL is production, and you type PRODUCTION to confirm
 *
 * It shows the target and the pending migrations first (prisma migrate status); with nothing pending
 * it stops there. The plain `npm run db:deploy` is unchanged (hosted deploys may use it).
 * Back up production first: npm run db:backup
 */
import path from "node:path";
import readline from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readEnvFile, effective } from "./db-target.js";

const SERVER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRISMA = path.join(SERVER_DIR, "node_modules/prisma/build/index.js");
const fail = (msg) => {
  console.error(`\n  ✗ ${msg}\n  Nothing was applied.\n`);
  process.exit(1);
};

const want = { production: "PRODUCTION", testing: "TESTING" }[process.argv[2]];
if (!want) fail("Use: npm run db:deploy:production | npm run db:deploy:testing");

const file = readEnvFile();
const e = effective(file);
const target = e.DIRECT_URL;
console.log(`\n  Migrations would go to: ${target.label} · ${target.endpoint || "—"} · db ${target.db} (from ${target.source})`);
if (target.label !== want) {
  fail(`You asked for ${want}, but DIRECT_URL is ${target.label}.` + (target.source.startsWith("terminal") ? " A terminal variable is overriding server/.env: Remove-Item Env:DATABASE_URL, Env:DIRECT_URL" : ` Switch first: npm run db:use:${process.argv[2]}`));
}
if (e.DATABASE_URL.label !== want) console.log(`  Note: the app (DATABASE_URL) points at ${e.DATABASE_URL.label}; migrations only use DIRECT_URL.`);

// Use exactly the URLs checked above, whatever else is set.
const env = { ...process.env, DATABASE_URL: e.DATABASE_URL.url, DIRECT_URL: target.url };
const run = (args) => spawnSync(process.execPath, [PRISMA, ...args], { cwd: SERVER_DIR, env, encoding: "utf8", timeout: 600000 });
const scrub = (s) => String(s || "").replace(/postgres(ql)?:\/\/\S+/g, "<url>");

const status = run(["migrate", "status"]);
const out = scrub(status.stdout + status.stderr);
if (/P1001|Can't reach database/i.test(out)) fail("Can't reach the database (Neon may be waking up). Wait a few seconds and try again.");
if (/up to date/i.test(out)) {
  console.log("  Database schema is up to date. No pending migrations.\n");
  process.exit(0);
}
const pending = out.match(/not yet been applied:\s*\n([\s\S]*?)\n\s*\n/);
if (!pending) fail(`Unexpected migrate status output:\n${out.slice(-800)}`);
console.log(`  Pending migrations:\n${pending[1].split("\n").filter(Boolean).map((m) => `    • ${m.trim()}`).join("\n")}`);

if (want === "PRODUCTION") {
  if (!process.stdin.isTTY) fail("Production migrations need an interactive terminal.");
  console.log("\n  This changes the PRODUCTION database. Have you run npm run db:backup?");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question("  Type PRODUCTION to apply: ")).trim();
  rl.close();
  if (answer !== "PRODUCTION") fail("Not confirmed.");
}

const deploy = spawnSync(process.execPath, [PRISMA, "migrate", "deploy"], { cwd: SERVER_DIR, env, stdio: "inherit", timeout: 600000 });
process.exit(deploy.status ?? 1);
