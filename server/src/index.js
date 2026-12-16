// Load and check the environment before any other module (including the Prisma client) runs.
import { config } from "./config/env.js";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import authRoutes from "./routes/auth.js";
import catalogRoutes from "./routes/catalog.js";
import productRoutes from "./routes/products.js";
import customerRoutes from "./routes/customer.js";
import vendorRoutes from "./routes/vendor.js";
import platformRoutes from "./routes/platform/index.js";
import careersRoutes from "./routes/careers.js";
import supportRoutes from "./routes/support.js";
import businessRoutes from "./routes/business.js";
import presenceRoutes from "./routes/presence.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { sanitizeBody } from "./middleware/sanitize.js";
import { UPLOAD_DIR } from "./middleware/upload.js";
import { streamRouter } from "./realtime.js";
import prisma, { queryStats } from "./utils/prisma.js";
import { startExpiryWorker } from "./platform/auth/temporaryTwoFactor.js";
import { startWorker as startLoginPolicyWorker } from "./platform/auth/loginPolicyService.js";
import { startSweeper as startPresenceSweeper } from "./services/presence.js";
import { getRuntimeIdentity, migrationStatus, registerRuntime, verifyDatabase, writeRuntimeRecord } from "./utils/runtimeStatus.js";

// Opening hours and pickup slots are local (Kigali) time.
process.env.TZ ||= "Africa/Kigali";

const app = express();
// Behind a reverse proxy (nginx, Render, etc.) set TRUST_PROXY=1 so req.ip is the real client address.
if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
const port = config.port;

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
// Only the frontend origin may call the API from a browser. Auth uses a Bearer header, not cookies.
app.use(cors({ origin: config.clientUrls }));
app.use(express.json({ limit: "1mb" }));
app.use(sanitizeBody);

app.use("/uploads", express.static(UPLOAD_DIR, { maxAge: "7d", fallthrough: false }));

// Generous: vendor boards and order trackers poll every few seconds.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 2000,
  message: { error: "Too many requests, please slow down" },
  standardHeaders: true,
  legacyHeaders: false,
});

app.get("/api/v1/health", (req, res) => res.json({ status: "ok" }));
// Development-only performance counters (QUERY_STATS=1; never in production). See utils/prisma.js.
if (queryStats.enabled) app.get("/api/v1/__query-stats", (req, res) => res.json({ statements: queryStats.statements, dbMs: Math.round(queryStats.dbMs) }));
// Confirms the API can reach the database (no connection details are returned).
app.get("/api/v1/health/db", async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", database: "connected" });
  } catch {
    res.status(503).json({ status: "error", database: "unreachable" });
  }
});
// Process-scoped probe used by db:which; the opaque instance id is never logged.
app.get("/api/v1/health/runtime", async (req, res) => {
  res.set("X-IsokoHub-Runtime", "1");
  const runtime = getRuntimeIdentity();
  if (!runtime || req.get("x-isokohub-runtime-probe") !== runtime.instanceId) {
    return res.status(404).json({ status: "unmatched" });
  }
  try {
    const rows = await prisma.$queryRaw`SELECT current_database() AS database_name`;
    const databaseName = String(rows[0]?.database_name || "UNKNOWN").replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 63);
    res.json({
      instanceId: runtime.instanceId,
      environment: runtime.environment,
      processId: runtime.processId,
      backendPort: runtime.backendPort,
      backendHost: runtime.backendHost,
      startupTime: runtime.startupTime,
      database: { name: databaseName, type: runtime.databaseType },
      connectionVerified: databaseName === runtime.databaseName,
      migrations: await migrationStatus(prisma),
    });
  } catch {
    res.status(503).json({
      instanceId: runtime.instanceId,
      environment: runtime.environment,
      processId: runtime.processId,
      backendPort: runtime.backendPort,
      backendHost: runtime.backendHost,
      startupTime: runtime.startupTime,
      database: { name: runtime.databaseName, type: runtime.databaseType },
      connectionVerified: false,
      migrations: { status: "UNKNOWN" },
    });
  }
});
// Auth routes carry their own, stricter rate limits.
app.use("/api/v1/auth", authRoutes);
// Long-lived push connection; not rate-limited per request
app.use("/api/v1", streamRouter);
// Admin Portal: its own sign-in, sessions and stricter limits (see routes/platform.js).
app.use("/api/v1/platform", apiLimiter, platformRoutes);
app.use("/api/v1/vendor", apiLimiter, vendorRoutes);
app.use("/api/v1", apiLimiter, careersRoutes);
app.use("/api/v1", apiLimiter, supportRoutes);
app.use("/api/v1", apiLimiter, businessRoutes);
app.use("/api/v1", apiLimiter, catalogRoutes);
app.use("/api/v1", apiLimiter, productRoutes);
app.use("/api/v1", apiLimiter, presenceRoutes);
// Customer routes only see their own prefixes, so unknown paths 404 instead of 403.
app.use("/api/v1", apiLimiter, (req, res, next) => (/^\/(orders|favorites|promos)(\/|$)/.test(req.path) ? customerRoutes(req, res, next) : next()));

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
app.use(errorHandler);

let actualDatabaseName;
if (!config.isOffline) {
  const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);
  for (const [name, raw] of [["DATABASE_URL", config.databaseUrl], ["DIRECT_URL", process.env.DIRECT_URL || ""]]) {
    try {
      if (localHosts.has(new URL(raw).hostname)) {
        console.error(`${name} points to Local PostgreSQL. Use npm run dev:offline and server/.env.offline.`);
        process.exit(1);
      }
    } catch { /* The environment validator reports malformed or missing URLs. */ }
  }
}
try {
  actualDatabaseName = await verifyDatabase(prisma, config);
} catch (error) {
  console.error(`Database connection verification failed (${error?.name || "Error"}). API not started.`);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
}

// Offline and local-connected modes bind to loopback only; production binds to 0.0.0.0 for Render.
const bindHost = config.isProduction ? "0.0.0.0" : "127.0.0.1";
// Only the configured port is used. Do not write runtime status until bind succeeds.
const server = app.listen(port, bindHost, () => {
  registerRuntime(config, server.address().port, actualDatabaseName, server.address().address);
  try { writeRuntimeRecord(); }
  catch (error) {
    console.error(`Runtime status record could not be written (${error?.name || "Error"}). API not started.`);
    server.close(() => prisma.$disconnect().finally(() => process.exit(1)));
    return;
  }
  console.log(`Server listening on ${bindHost}:${port}`);
  // Background bookkeeping (enforcement never waits for it: both read the database clock):
  // ended temporary 2FA suspensions and ended sign-in policy exceptions are recorded as
  // restored, audited, and their notices are sent or retried.
  startExpiryWorker();
  startLoginPolicyWorker();
  startPresenceSweeper(); // presence: ends devices that stopped beating; keeps last seen
  // Modes only, never keys.
  console.log(`  Email: ${config.brevo.enabled ? "Brevo HTTP API" : config.isOffline ? "offline local capture (emails are printed here, not sent)" : "dev console (emails are printed here, not sent)"}`);
  if (config.isOffline) console.log("  Image storage: local disk (offline mode; ImageKit disabled)");
  console.log(`  Google sign-in: ${config.google.enabled ? `on (callback ${config.google.callbackUrl})` : config.isOffline ? "off (offline mode: external sign-in disabled)" : "off (GOOGLE_CLIENT_ID/SECRET not set)"}`);
});
server.on("error", (error) => {
  console.error(error.code === "EADDRINUSE"
    ? `\nPort ${port} is already in use. Stop the other process using it and start again.\n`
    : `\nCould not start the API on port ${port}: ${error.message}\n`);
  prisma.$disconnect().finally(() => process.exit(1));
});
