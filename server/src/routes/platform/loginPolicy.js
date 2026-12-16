// /api/v1/platform/security/login-2fa: the role-wide sign-in two-factor policies. OWNER ONLY.
//
//   GET  /security/login-2fa   both policies as they apply now (+ last change, options)
//   PUT  /security/login-2fa   one atomic save for one or both roles:
//        { owner?: { required: boolean, duration?: 15|30|60|240|"indefinite" },
//          admin?: { ... }, reason, password?, code?, confirmation? }
//        Turning a code requirement OFF needs password + current authenticator code (+ the
//        confirmation phrase for "indefinite"); turning it back ON needs only a reason.
//
// Order: rate limit → signed-in platform session → owner (admins always get PLATFORM_OWNER_ONLY,
// before any password or code is looked at). The service checks the owner again (actors.js).
import { Router } from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { requirePlatform, requireOwner } from "../../platform/guard.js";
import * as policy from "../../platform/auth/loginPolicyService.js";
import { PgStore } from "../../utils/pgRateLimit.js";
import { handle, body } from "./util.js";

const router = Router();

// Persistent (PostgreSQL) limit shared by every API process; refuses rather than skips on a database error.
const policyPerIp = rateLimit({
  windowMs: 15 * 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait a few minutes and try again.", code: "RATE_LIMITED" },
  keyGenerator: (req) => ipKeyGenerator(req.ip || "unknown"),
  store: new PgStore("platform-login-policy-ip"),
  passOnStoreError: false,
});

router.get("/security/login-2fa", requirePlatform, requireOwner, handle((req) => policy.status(req.actor)));
router.put("/security/login-2fa", policyPerIp, requirePlatform, requireOwner, handle((req) => policy.change(req.actor, body(req), req, { passwordOnly: req.platform.passwordOnly })));

export default router;
