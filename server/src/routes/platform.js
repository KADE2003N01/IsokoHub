// Admin Portal API: /api/v1/platform/...
// Stage A: sign-in, two-factor, session. Every route after sign-in uses requirePlatform.
// Every answer is Cache-Control: no-store (setup keys, QR codes and recovery codes pass here).
import { Router } from "express";
import rateLimit from "express-rate-limit";
import * as platformAuth from "../platform/authService.js";
import { requirePlatform } from "../platform/guard.js";
import { normaliseEmail } from "../utils/validation.js";

const router = Router();

const limitMessage = { error: "Too many attempts. Please wait a few minutes and try again.", code: "RATE_LIMITED" };
const limiter = (max, minutes = 15) =>
  rateLimit({ windowMs: minutes * 60_000, max, standardHeaders: true, legacyHeaders: false, message: limitMessage });

const loginPerIp = limiter(10); // stricter than the shop login (30)
const codesPerIp = limiter(20); // two-factor and recovery codes (each account also locks after 5 wrong codes)
const failedLoginPerEmail = rateLimit({
  windowMs: 15 * 60_000,
  max: 5,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !normaliseEmail(req.body?.email),
  keyGenerator: (req) => `platform-login:${normaliseEmail(req.body?.email)}`,
  message: { error: "Too many failed sign-in attempts for this email. Wait 15 minutes.", code: "TOO_MANY_FAILED_LOGINS" },
});

const handle = (fn) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    res.json(await fn(req));
  } catch (err) {
    next(err);
  }
};

router.post("/auth/login", loginPerIp, failedLoginPerEmail, handle((req) => platformAuth.login(req.body, req)));
router.post("/auth/2fa/setup", codesPerIp, handle((req) => platformAuth.startSetup(req.body)));
router.post("/auth/2fa/confirm", codesPerIp, handle((req) => platformAuth.confirmSetup(req.body, req)));
router.post("/auth/2fa/verify", codesPerIp, handle((req) => platformAuth.verify(req.body, req)));
router.post("/auth/recovery", codesPerIp, handle((req) => platformAuth.useRecoveryCode(req.body, req)));

router.get("/auth/me", requirePlatform, handle((req) => platformAuth.me(req.platform)));
router.post("/auth/logout", requirePlatform, handle((req) => platformAuth.logout(req.platform, req)));
router.post("/auth/step-up", codesPerIp, requirePlatform, handle((req) => platformAuth.stepUp(req.platform, req.body, req)));
// New recovery codes: signed-in session + a current authenticator code in the request.
router.post("/auth/recovery-codes", codesPerIp, requirePlatform, handle((req) => platformAuth.regenerateRecoveryCodes(req.platform, req.body, req)));

export default router;
