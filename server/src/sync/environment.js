// Which side of synchronization this process is, and where sync files live.
//
//   OFFLINE     -> role OFFLINE    (imports Production data, submits local changes)
//   PRODUCTION  -> role PRODUCTION (extracts packages, receives and applies submissions)
//   TESTING     -> the role named by ISOKOHUB_SYNC_ROLE (tests simulate both sides on isolated
//                  local test databases); refused when unset
//   DEVELOPMENT / UNKNOWN -> no sync role: every sync operation is refused (fails safe)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config/env.js";
import { AppError } from "../utils/errors.js";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function syncRole() {
  const env = config.databaseTarget?.environment;
  if (env === "OFFLINE" || env === "PRODUCTION") return env;
  if (env === "TESTING" && ["OFFLINE", "PRODUCTION"].includes(process.env.ISOKOHUB_SYNC_ROLE)) return process.env.ISOKOHUB_SYNC_ROLE;
  return null;
}

export const ENV_REFUSED = (role, env) => new AppError(
  role
    ? `This operation runs only in the ${role === "OFFLINE" ? "offline workspace" : "Production environment"}. This process is ${env}. Nothing was changed.`
    : `Synchronization is unavailable here: this process is classified ${env}. It runs only offline (npm run dev:offline) or against Production. Nothing was changed.`,
  409, "SYNC_WRONG_ENVIRONMENT",
);

/** Throws unless this process has the given sync role ("OFFLINE" | "PRODUCTION" | "ANY"). */
export function requireSyncRole(role) {
  const actual = syncRole();
  const env = config.databaseTarget?.environment || "UNKNOWN";
  if (!actual) throw ENV_REFUSED(null, env);
  if (role !== "ANY" && actual !== role) throw ENV_REFUSED(role, env);
  return actual;
}

/** True only in the offline workspace (or a test simulating it). */
export const isOfflineRole = () => syncRole() === "OFFLINE";

/** Root for sync files. ISOKOHUB_STORAGE_ROOT lets tests use a temporary folder. */
export function storageRoot() {
  return process.env.ISOKOHUB_STORAGE_ROOT ? path.resolve(process.env.ISOKOHUB_STORAGE_ROOT) : path.join(serverDir, "storage");
}
export function syncDir(...parts) {
  const dir = path.join(storageRoot(), "sync", ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
export const packagesDir = () => syncDir("packages");
export const receiptsDir = () => syncDir("receipts");
export const requestsDir = () => syncDir("requests");
export const inboxDir = () => syncDir("inbox");

/** Overlap window (minutes) re-read before each incremental cursor (§G.4). */
export const overlapMinutes = () => {
  const v = Number.parseInt(process.env.SYNC_OVERLAP_MINUTES || "5", 10);
  return Number.isFinite(v) && v >= 0 && v <= 1440 ? v : 5;
};
