// Test-only API entry for the ISOLATED LOOPBACK test cluster (platform_test_* databases).
//
// src/index.js refuses every loopback database outside offline mode (by design), so the platform
// API tests can't start it against the local test cluster. This entry mounts the SAME routers,
// error handler and body handling as src/index.js for the routes the platform tests call
// (/api/v1/auth, /api/v1/platform, and the marketplace routers mounted under /api/v1 in the same
// order and with the same customer-prefix rule), and nothing else (no realtime stream, no static
// uploads, no per-IP API limiter). It refuses to start unless the database is
// classified TESTING, is on loopback and is a platform_test_* database.
//
// Used by harness.js: new Api({ entry: LOCAL_API }) . Never used by the application.
import { config } from "../../../src/config/env.js";
import express from "express";
import authRoutes from "../../../src/routes/auth.js";
import platformRoutes from "../../../src/routes/platform/index.js";
import vendorRoutes from "../../../src/routes/vendor.js";
import careersRoutes from "../../../src/routes/careers.js";
import supportRoutes from "../../../src/routes/support.js";
import businessRoutes from "../../../src/routes/business.js";
import catalogRoutes from "../../../src/routes/catalog.js";
import productRoutes from "../../../src/routes/products.js";
import customerRoutes from "../../../src/routes/customer.js";
import presenceRoutes from "../../../src/routes/presence.js";
import { errorHandler } from "../../../src/middleware/errorHandler.js";
import { sanitizeBody } from "../../../src/middleware/sanitize.js";
import { startExpiryWorker } from "../../../src/platform/auth/temporaryTwoFactor.js";
import { startWorker as startLoginPolicyWorker } from "../../../src/platform/auth/loginPolicyService.js";
import prisma from "../../../src/utils/prisma.js";
import { imageKitConfigured } from "../../../src/services/imageKit.js";

const target = config.databaseTarget;
const url = new URL(config.databaseUrl);
const db = decodeURIComponent(url.pathname.slice(1));
if (target.environment !== "TESTING" || !["127.0.0.1", "localhost", "::1"].includes(url.hostname) || !/^platform_test_[a-z0-9_]{1,48}$/i.test(db)) {
  console.error("local-api: refusing to start (only a TESTING platform_test_* database on loopback).");
  process.exit(1);
}
// No external service may be reachable from a test API: images stay on local disk, emails are
// printed, Google sign-in is off. Refuse to start otherwise.
if (imageKitConfigured() || config.brevo.enabled || config.google.enabled) {
  console.error("local-api: refusing to start: an external service (ImageKit, Brevo or Google) is configured in the test environment.");
  process.exit(1);
}
const [{ current }] = await prisma.$queryRaw`SELECT current_database() AS current`;
if (current !== db) {
  console.error("local-api: connected database does not match the configured one. Refusing to start.");
  process.exit(1);
}

process.env.TZ ||= "Africa/Kigali";
const app = express();
if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
app.use(express.json({ limit: "1mb" }));
app.use(sanitizeBody);
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/platform", platformRoutes);
app.use("/api/v1/vendor", vendorRoutes);
app.use("/api/v1", careersRoutes);
app.use("/api/v1", supportRoutes);
app.use("/api/v1", businessRoutes);
app.use("/api/v1", catalogRoutes);
app.use("/api/v1", productRoutes);
app.use("/api/v1", presenceRoutes);
app.use("/api/v1", (req, res, next) => (/^\/(orders|favorites|promos)(\/|$)/.test(req.path) ? customerRoutes(req, res, next) : next()));
app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
app.use(errorHandler);

startExpiryWorker();
startLoginPolicyWorker();
app.listen(config.port, "127.0.0.1", () => console.log(`Server running (test-only local API, ${target.environment} ${db}; external services: none)`));
