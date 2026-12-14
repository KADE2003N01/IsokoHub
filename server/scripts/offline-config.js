import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

export function readOfflineConfig(serverDir) {
  const envFile = path.join(serverDir, ".env.offline");
  if (!fs.existsSync(envFile)) throw new Error("server/.env.offline is missing.");
  const values = dotenv.parse(fs.readFileSync(envFile));
  for (const key of ["DATABASE_URL", "DIRECT_URL", "JWT_SECRET", "PLATFORM_SECRET_KEY", "PLATFORM_JWT_SECRET"]) {
    if (!values[key]?.trim()) throw new Error(`${key} must be set in server/.env.offline.`);
    if (/^REPLACE_/i.test(values[key].trim())) throw new Error(`${key} still has its example placeholder in server/.env.offline.`);
  }
  if (new Set([values.JWT_SECRET, values.PLATFORM_SECRET_KEY, values.PLATFORM_JWT_SECRET]).size !== 3) {
    throw new Error("JWT_SECRET, PLATFORM_SECRET_KEY and PLATFORM_JWT_SECRET must be different values.");
  }
  for (const key of ["JWT_SECRET", "PLATFORM_SECRET_KEY", "PLATFORM_JWT_SECRET"]) {
    if (values[key].length < 32) throw new Error(`${key} must be at least 32 characters in server/.env.offline.`);
  }
  if ((values.NODE_ENV || "development") === "production") throw new Error("NODE_ENV=production is not allowed in offline mode.");

  const parseLocalUrl = (key) => {
    let url;
    try { url = new URL(values[key]); } catch { throw new Error(`${key} must be a valid PostgreSQL URL.`); }
    if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error(`${key} must use PostgreSQL.`);
    const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (!(new Set(["localhost", "127.0.0.1", "::1"]).has(url.hostname) && database === "isokohub_local")) {
      throw new Error(`${key} must target loopback PostgreSQL database isokohub_local; refusing to run.`);
    }
    return url;
  };
  const appUrl = parseLocalUrl("DATABASE_URL");
  const directUrl = parseLocalUrl("DIRECT_URL");
  if (appUrl.hostname !== directUrl.hostname || appUrl.port !== directUrl.port || appUrl.pathname !== directUrl.pathname) {
    throw new Error("DATABASE_URL and DIRECT_URL must target the same local database.");
  }
  return { envFile, values, target: { environment: "OFFLINE", databaseType: "Local PostgreSQL", databaseName: "isokohub_local", host: appUrl.hostname, port: Number(appUrl.port || 5432) } };
}
