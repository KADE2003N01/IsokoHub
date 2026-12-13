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
import { errorHandler } from "./middleware/errorHandler.js";
import { sanitizeBody } from "./middleware/sanitize.js";
import { UPLOAD_DIR } from "./middleware/upload.js";
import { streamRouter } from "./realtime.js";
import prisma from "./utils/prisma.js";
import { startExpiryWorker } from "./platform/auth/temporaryTwoFactor.js";

// Opening hours and pickup slots are local (Kigali) time.
process.env.TZ ||= "Africa/Kigali";

const app = express();
// Behind a reverse proxy (nginx, Render, etc.) set TRUST_PROXY=1 so req.ip is the real client address.
if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
const port = config.port;
startExpiryWorker();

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
// Confirms the API can reach the database (no connection details are returned).
app.get("/api/v1/health/db", async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", database: "connected" });
  } catch {
    res.status(503).json({ status: "error", database: "unreachable" });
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
// Customer routes only see their own prefixes, so unknown paths 404 instead of 403.
app.use("/api/v1", apiLimiter, (req, res, next) => (/^\/(orders|favorites|promos)(\/|$)/.test(req.path) ? customerRoutes(req, res, next) : next()));

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
app.use(errorHandler);

// Only the configured port is used. Express 5 passes listen errors to this callback.
app.listen(port, "0.0.0.0", (err) => {
  if (err) {
    console.error(
      err.code === "EADDRINUSE"
        ? `\nPort ${port} is already in use. Stop the other process using it (another IsokoHub server?) and start again.\nThe API only runs on the port set in PORT; it will not pick another one.\n`
        : `\nCould not start the API on port ${port}: ${err.message}\n`,
    );
    process.exit(1);
  }
  console.log(`Server listening on 0.0.0.0:${port}`);
  // Modes only, never keys.
  console.log(`  Email: ${config.brevo.enabled ? "Brevo HTTP API" : "dev console (emails are printed here, not sent)"}`);
  console.log(`  Google sign-in: ${config.google.enabled ? `on (callback ${config.google.callbackUrl})` : "off (GOOGLE_CLIENT_ID/SECRET not set)"}`);
});
