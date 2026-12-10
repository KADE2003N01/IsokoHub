/**
 * Which database is this checkout using, and switching between production and testing.
 *
 *   npm run db:which              show the active target (never prints a URL or password)
 *   npm run db:use:testing        make server/.env point the app and Prisma at the testing branch
 *   npm run db:use:production     ...back at production
 *
 * server/.env holds the ACTIVE pair (DATABASE_URL, DIRECT_URL) plus two stored pairs the switch
 * copies from: PRODUCTION_DATABASE_URL / PRODUCTION_DIRECT_URL and TESTING_DATABASE_URL /
 * TESTING_DIRECT_URL. PRODUCTION_DB_ENDPOINT names the production Neon endpoint, which is how a
 * URL is recognised as production. A terminal variable ($env:DATABASE_URL) beats the file; this
 * script reports that, because migrations go wherever the effective DIRECT_URL points.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ENV_FILE = path.join(here, "../.env");
const KEYS = ["DATABASE_URL", "DIRECT_URL"];
// Captured before anything loads .env, so a value here came from the terminal.
const terminal = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

export const readEnvFile = () => (fs.existsSync(ENV_FILE) ? dotenv.parse(fs.readFileSync(ENV_FILE)) : {});

/** "ep-aged-bonus-benix2eb" from a Neon URL (pooled or direct); null when it is not a URL. */
export function endpointOf(url) {
  try {
    return new URL(url).hostname.split(".")[0].replace(/-pooler$/, "");
  } catch {
    return null;
  }
}
const dbNameOf = (url) => {
  try {
    return new URL(url).pathname.slice(1);
  } catch {
    return "?";
  }
};

/** PRODUCTION, TESTING or UNKNOWN for a URL, judged by its endpoint. */
export function classify(url, file = readEnvFile()) {
  const ep = endpointOf(url);
  if (!ep) return { label: "INVALID", endpoint: null };
  if (file.PRODUCTION_DB_ENDPOINT && ep === file.PRODUCTION_DB_ENDPOINT) return { label: "PRODUCTION", endpoint: ep };
  const testing = [file.TESTING_DIRECT_URL, file.TESTING_DATABASE_URL, file.PLATFORM_TEST_DATABASE_URL].map(endpointOf).filter(Boolean);
  if (testing.includes(ep)) return { label: "TESTING", endpoint: ep };
  return { label: "UNKNOWN", endpoint: ep };
}

/** The URLs Prisma and the app will really use, and where each came from. */
export function effective(file = readEnvFile()) {
  return Object.fromEntries(
    KEYS.map((k) => {
      const fromTerminal = terminal[k] !== undefined;
      const url = fromTerminal ? terminal[k] : file[k];
      return [k, { url, source: fromTerminal ? "terminal variable (overrides .env)" : url ? "server/.env" : "not set", ...classify(url, file), db: dbNameOf(url) }];
    }),
  );
}

export function which() {
  const file = readEnvFile();
  const e = effective(file);
  const app = e.DATABASE_URL;
  const mig = e.DIRECT_URL;
  const overall = app.label === mig.label ? app.label : "MIXED";
  const banner = { PRODUCTION: "PRODUCTION  (real customers and real data)", TESTING: "TESTING  (safe to experiment)", MIXED: "MIXED  (the app and migrations point at different databases)" }[overall] || overall;
  console.log(`\n  Active database: ${banner}\n`);
  for (const [k, v] of Object.entries(e)) {
    const role = k === "DIRECT_URL" ? "migrations, backups" : "the app";
    console.log(`  ${k.padEnd(13)} ${v.label.padEnd(11)} ${String(v.endpoint || "—").padEnd(25)} db ${v.db.padEnd(9)} ${role} · from ${v.source}`);
  }
  const notes = [];
  if (Object.values(e).some((v) => v.source.startsWith("terminal"))) notes.push("A terminal variable overrides server/.env in THIS window only. Clear it with: Remove-Item Env:DATABASE_URL, Env:DIRECT_URL");
  if (!file.PRODUCTION_DB_ENDPOINT) notes.push("PRODUCTION_DB_ENDPOINT is not set in server/.env, so production can't be recognised.");
  if (Object.values(e).some((v) => v.label === "UNKNOWN" || v.label === "INVALID")) notes.push("An unrecognised or invalid URL is active. Check server/.env before running migrations.");
  if (notes.length) console.log("\n  " + notes.join("\n  "));
  console.log("\n  Switch: npm run db:use:testing | npm run db:use:production\n");
  return overall;
}

/** Rewrites only the DATABASE_URL and DIRECT_URL lines of server/.env from a stored pair. */
export function use(target) {
  const T = { production: "PRODUCTION", testing: "TESTING" }[target];
  if (!T) throw new Error("Use: npm run db:use:production | npm run db:use:testing");
  const file = readEnvFile();
  const next = { DATABASE_URL: file[`${T}_DATABASE_URL`], DIRECT_URL: file[`${T}_DIRECT_URL`] };
  for (const [k, v] of Object.entries(next)) {
    if (!v) throw new Error(`${T}_${k} is missing from server/.env. Nothing was changed.`);
    const c = classify(v, file).label;
    if (c !== T) throw new Error(`${T}_${k} is recognised as ${c}, not ${T}. Nothing was changed.`);
  }
  let text = fs.readFileSync(ENV_FILE, "utf8");
  for (const [k, v] of Object.entries(next)) {
    const re = new RegExp(`^(${k})=.*$`, "m");
    if (!re.test(text)) throw new Error(`No ${k}= line in server/.env. Nothing was changed.`);
    text = text.replace(re, () => `${k}="${v}"`);
  }
  const tmp = `${ENV_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, ENV_FILE);
  console.log(`\n  server/.env now points the app and migrations at ${T}.`);
  console.log("  Restart npm run dev so the server picks it up.");
  which();
  if (Object.values(terminal).some((v) => v !== undefined)) console.log("  NOTE: this window still has terminal variables that override the file (see above).\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === "which") which();
    else if (cmd === "use") use(arg);
    else throw new Error("Commands: which | use production | use testing");
  } catch (e) {
    console.error(`\n  ✗ ${e.message}\n`);
    process.exitCode = 1;
  }
}
