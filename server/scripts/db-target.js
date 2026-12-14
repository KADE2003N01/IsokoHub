/** Environment selection and runtime database identification. Never prints credentials. */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { classifyDatabaseUrl } from "../src/config/databaseTarget.js";
import { readOfflineConfig } from "./offline-config.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ENV_FILE = path.join(here, "../.env");
export const NEXT_TARGET_FILE = path.join(here, "../.db-target");
export const RUNTIME_DIR = path.join(here, "../.runtime");
const KEYS = ["DATABASE_URL", "DIRECT_URL"];
const terminal = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
export const readEnvFile = () => (fs.existsSync(ENV_FILE) ? dotenv.parse(fs.readFileSync(ENV_FILE)) : {});

export function endpointOf(raw) {
  try { return new URL(raw).hostname.split(".")[0].replace(/-pooler$/, ""); }
  catch { return null; }
}

const dbNameOf = (raw) => {
  try { return decodeURIComponent(new URL(raw).pathname.slice(1)); }
  catch { return "?"; }
};

export function classify(raw, file = readEnvFile()) {
  const target = classifyDatabaseUrl(raw, {
    productionEndpoint: file.PRODUCTION_DB_ENDPOINT || "",
    testingUrls: [file.TESTING_DIRECT_URL, file.TESTING_DATABASE_URL, file.PLATFORM_TEST_DATABASE_URL].filter(Boolean),
  });
  const endpoint = target.environment === "OFFLINE" ? "localhost" : endpointOf(raw);
  if (target.environment !== "UNKNOWN") return { label: target.environment, endpoint };
  return { label: endpoint ? "UNKNOWN" : "INVALID", endpoint };
}

export function effective(file = readEnvFile()) {
  return Object.fromEntries(KEYS.map((key) => {
    const fromTerminal = terminal[key] !== undefined;
    const url = fromTerminal ? terminal[key] : file[key];
    return [key, {
      url,
      source: fromTerminal ? "terminal variable (overrides server/.env)" : url ? "server/.env" : "not set",
      ...classify(url, file),
      db: dbNameOf(url),
    }];
  }));
}

function pidIsAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === "EPERM"; }
}

function readRecords() {
  if (!fs.existsSync(RUNTIME_DIR)) return [];
  const records = [];
  for (const filename of fs.readdirSync(RUNTIME_DIR).filter((name) => /^backend-\d+-[a-f0-9]{12}\.json$/i.test(name))) {
    const fullPath = path.join(RUNTIME_DIR, filename);
    let record;
    try { record = JSON.parse(fs.readFileSync(fullPath, "utf8")); } catch { continue; }
    const match = /^backend-(\d+)-([a-f0-9]{12})\.json$/i.exec(filename);
    if (!match || Number(match[1]) !== record.processId || record.instanceId?.slice(0, 12) !== match[2]) continue;
    records.push({ ...record, fullPath });
  }
  return records;
}

function probe(record) {
  return new Promise((resolve) => {
    const req = http.get({
      hostname: "127.0.0.1", port: record.backendPort, path: "/api/v1/health/runtime", timeout: 1500,
      headers: { "x-isokohub-runtime-probe": record.instanceId },
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; if (body.length > 8192) req.destroy(); });
      res.on("end", () => {
        try {
          const data = JSON.parse(body);
          resolve({ matched: data.instanceId === record.instanceId, differentRuntime: res.headers["x-isokohub-runtime"] === "1" && data.instanceId !== record.instanceId, data });
        } catch { resolve({ matched: false, data: null }); }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve({ matched: false, data: null }));
  });
}

function deleteRecordSafely(record) {
  try {
    const current = JSON.parse(fs.readFileSync(record.fullPath, "utf8"));
    if (current.processId === record.processId && current.instanceId === record.instanceId) fs.unlinkSync(record.fullPath);
  } catch { /* It may have been removed by the owning process during shutdown. */ }
}

function selectedForNext(file, active) {
  let selector = "";
  try { selector = fs.readFileSync(NEXT_TARGET_FILE, "utf8").trim(); } catch { /* online mode is the legacy default */ }
  if (selector === "offline") {
    try {
      const { target } = readOfflineConfig(path.dirname(ENV_FILE));
      return { ...target, source: "server/.env.offline" };
    } catch (error) {
      return { environment: "UNKNOWN", databaseType: "Local PostgreSQL", databaseName: "isokohub_local", host: "UNKNOWN", port: null, source: `offline configuration invalid: ${error.message}` };
    }
  }
  if (selector && selector !== "online") return { environment: "UNKNOWN", databaseType: "Unknown", databaseName: "UNKNOWN", host: "UNKNOWN", port: null, source: "invalid selector" };
  const db = active.DATABASE_URL;
  const detail = classifyDatabaseUrl(db.url, {
    productionEndpoint: file.PRODUCTION_DB_ENDPOINT || "",
    testingUrls: [file.TESTING_DIRECT_URL, file.TESTING_DATABASE_URL, file.PLATFORM_TEST_DATABASE_URL].filter(Boolean),
  });
  return { ...detail, environment: db.label, source: db.source };
}

function printTarget(target) {
  console.log(`    ${target.environment} · ${target.databaseType}`);
  console.log(`      Database: ${target.databaseName} · ${target.host}:${target.port ?? "?"}`);
  console.log(`      Configuration source: ${target.source}`);
}

export async function which() {
  const file = readEnvFile();
  const active = effective(file);
  console.log("\n  Running backend instances:");
  const records = readRecords();
  let activeResponses = 0;
  for (const record of records) {
    if (!pidIsAlive(record.processId)) {
      deleteRecordSafely(record);
      console.log(`    NOT RUNNING · stale record for PID ${record.processId} removed`);
      continue;
    }
    const result = await probe(record);
    if (result.differentRuntime) {
      deleteRecordSafely(record);
      console.log(`    STALE · PID ${record.processId} now belongs to a different process identity`);
      continue;
    }
    const data = result.matched ? result.data : null;
    activeResponses += 1;
    console.log(`    ${data?.environment || "UNKNOWN"} · ${data ? "RUNNING" : "UNKNOWN (runtime probe unavailable)"}`);
    console.log(`      PID: ${record.processId} · backend port: ${record.backendPort}`);
    console.log(`      Database: ${data?.database?.name || record.databaseName} · ${record.host}:${record.databasePort} · ${record.databaseType}`);
    console.log(`      Configuration source: ${record.configurationSource}`);
    console.log(`      Connection: ${data?.connectionVerified ? "VERIFIED (live Prisma query)" : data ? "UNREACHABLE" : "UNKNOWN"}`);
    console.log(`      Migrations: ${data?.migrations?.status || "UNKNOWN"}`);
    console.log(`      Started: ${record.startupTime}`);
  }
  if (!records.length || !activeResponses) {
    const legacy = await probeConfiguredHealthPorts(file);
    for (const port of legacy.responding) {
      activeResponses += 1;
      console.log(`    UNKNOWN · API responds on port ${port} without a verified runtime record`);
    }
  }
  if (!activeResponses) console.log("    NOT RUNNING (no backend responded on configured ports)");
  console.log("\n  Selected for next startup:");
  printTarget(selectedForNext(file, active));
  console.log("\n  Switching changes only the next startup selection. Restart the backend to use it.");
  console.log("  Commands: npm run db:use:production | db:use:testing | db:use:offline\n");
}

async function healthResponds(port) {
  return new Promise((resolve) => {
    const req = http.get({ hostname: "127.0.0.1", port, path: "/api/v1/health", timeout: 800 }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode === 200));
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

async function probeConfiguredHealthPorts(file) {
  const ports = new Set();
  for (const raw of [file.PORT, process.env.PORT]) {
    const value = Number(raw);
    if (Number.isInteger(value) && value >= 1 && value <= 65535) ports.add(value);
  }
  try {
    const { values } = readOfflineConfig(path.dirname(ENV_FILE));
    const value = Number(values.PORT || 3001);
    if (Number.isInteger(value) && value >= 1 && value <= 65535) ports.add(value);
  } catch { /* Offline may not yet be configured. */ }
  if (!ports.size) ports.add(3001);
  const responding = [];
  for (const port of ports) if (await healthResponds(port)) responding.push(port);
  return { responding };
}

function selectOffline() {
  const { target } = readOfflineConfig(path.dirname(ENV_FILE));
  const tmp = `${NEXT_TARGET_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, "offline\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, NEXT_TARGET_FILE);
  console.log(`\n  Next startup selected: OFFLINE · ${target.databaseName} · ${target.host}:${target.port}`);
  console.log("  server/.env was not changed. Restart the backend to use this selection.\n");
}

function selectOnline(target) {
  const T = { production: "PRODUCTION", testing: "TESTING" }[target];
  if (!T) throw new Error("Use: npm run db:use:production | db:use:testing | db:use:offline");
  const file = readEnvFile();
  const next = { DATABASE_URL: file[`${T}_DATABASE_URL`], DIRECT_URL: file[`${T}_DIRECT_URL`] };
  for (const [key, value] of Object.entries(next)) {
    if (!value) throw new Error(`${T}_${key} is missing from server/.env. Nothing was changed.`);
    if (classify(value, file).label !== T) throw new Error(`${T}_${key} is not identified as ${T}. Nothing was changed.`);
  }
  let text = fs.readFileSync(ENV_FILE, "utf8");
  for (const [key, value] of Object.entries(next)) {
    const re = new RegExp(`^(${key})=.*$`, "m");
    if (!re.test(text)) throw new Error(`No ${key}= line in server/.env. Nothing was changed.`);
    text = text.replace(re, () => `${key}="${value}"`);
  }
  const tmp = `${ENV_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, ENV_FILE);
  try { fs.unlinkSync(NEXT_TARGET_FILE); } catch { /* already in online default */ }
  console.log(`\n  Next startup selected: ${T} · server/.env`);
  console.log("  Restart the backend to use this selection. Any running instance keeps its current connection.\n");
}

async function main() {
  const [command, target] = process.argv.slice(2);
  if (command === "which") return which();
  if (command === "use" && target === "offline") return selectOffline();
  if (command === "use") return selectOnline(target);
  throw new Error("Commands: which | use production | use testing | use offline");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(`\n  ✗ ${error.message}\n`); process.exitCode = 1; });
}
