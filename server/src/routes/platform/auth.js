// Admin Portal API: /api/v1/platform/...
// Stage A: sign-in, two-factor, session. Every route after sign-in uses requirePlatform.
// Every answer is Cache-Control: no-store (setup keys, QR codes and recovery codes pass here).
import { Router } from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import * as platformAuth from "../../platform/auth/authService.js";
import { requirePlatform } from "../../platform/guard.js";
import { requireUnlock } from "../../platform/auth/unlocks.js";
import * as admins from "../../platform/admins/adminService.js";
import * as webauthn from "../../platform/auth/webauthn.js";
import * as profile from "../../platform/auth/profile.js";
import { upload, validateImageFiles } from "../../middleware/upload.js";
import { AppError } from "../../utils/errors.js";
import prisma from "../../utils/prisma.js";
import { storeImage, deleteImageKitFile } from "../../services/imageKit.js";
import { PgStore } from "../../utils/pgRateLimit.js";

const router = Router();

// Persistent limits (PostgreSQL): shared by every API process, kept across restarts.
// Failed-password limits per email+IP and per email live in platform/auth/loginLimits.js.
const limitMessage = { error: "Too many attempts. Please wait a few minutes and try again.", code: "RATE_LIMITED" };
const limiter = (prefix, max, minutes = 15) =>
  rateLimit({
    windowMs: minutes * 60_000,
    limit: max,
    standardHeaders: true,
    legacyHeaders: false,
    message: limitMessage,
    keyGenerator: (req) => ipKeyGenerator(req.ip || "unknown"),
    store: new PgStore(prefix),
    // A database hiccup must not open the door: refuse rather than skip the limit.
    passOnStoreError: false,
  });

const loginPerIp = limiter("platform-login-ip", 10); // every attempt; stricter than the shop login (30)
const codesPerIp = limiter("platform-codes-ip", 20); // two-factor, recovery and PIN codes (each account also locks after 5 wrong codes)

const handle = (fn) => async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    res.json(await fn(req));
  } catch (err) {
    next(err);
  }
};

router.post("/auth/login", loginPerIp, handle((req) => platformAuth.login(req.body, req)));
router.post("/auth/2fa/setup", codesPerIp, handle((req) => platformAuth.startSetup(req.body, req)));
router.post("/auth/2fa/confirm", codesPerIp, handle((req) => platformAuth.confirmSetup(req.body, req)));
router.post("/auth/2fa/verify", codesPerIp, handle((req) => platformAuth.verify(req.body, req)));
router.post("/auth/recovery", codesPerIp, handle((req) => platformAuth.useRecoveryCode(req.body, req)));
// Public recovery: the caller already knows the account identifier and proves possession of its enrolled authenticator.
router.post("/auth/password-reset/totp", codesPerIp, handle((req) => platformAuth.startPasswordResetWithTotp(req.body, req)));

router.get("/auth/me", requirePlatform, handle((req) => platformAuth.me(req.platform)));

// ── My profile (the signed-in platform account's OWN details) ──
router.get("/me/profile", requirePlatform, handle((req) => profile.myProfile(req.platform)));
router.patch("/me/profile", requirePlatform, handle((req) => profile.updateMyProfile(req.platform, req.body, req)));
router.post("/me/email", codesPerIp, requirePlatform, requireUnlock("always.me.email"), handle((req) => profile.requestMySignInEmail(req.platform, req.body, req)));
router.patch("/me/security/action-2fa", codesPerIp, requirePlatform, requireUnlock("always.me.action_2fa"), handle((req) => profile.setActionTwoFactorRequired(req.platform, req.body, req)));
router.post("/me/email/confirm", codesPerIp, requirePlatform, handle((req) => profile.confirmMySignInEmail(req.platform, req.body, req)));
router.delete("/me/email", requirePlatform, handle((req) => profile.cancelMySignInEmail(req.platform)));
router.post("/me/avatar", requirePlatform, upload.single("avatar"), handle(async (req) => {
  if (!req.file) throw new AppError("Choose a photo (JPG, PNG or WebP, up to 4 MB).", 400, "VALIDATION");
  await validateImageFiles([req.file]);
  const image = await storeImage(req.file, "profiles");
  const previous = await prisma.user.findUnique({ where: { id: req.platform.id }, select: { avatar_file_id: true } });
  const result = await profile.setMyAvatar(req.platform, image, req);
  if (previous?.avatar_file_id) await deleteImageKitFile(previous.avatar_file_id);
  return result;
}));
router.delete("/me/avatar", requirePlatform, handle(async (req) => {
  const previous = await prisma.user.findUnique({ where: { id: req.platform.id }, select: { avatar_file_id: true } });
  const result = await profile.setMyAvatar(req.platform, null, req);
  if (previous?.avatar_file_id) await deleteImageKitFile(previous.avatar_file_id);
  return result;
}));
// Current password + fresh two-factor; ends every session of the account.
router.post("/me/password", codesPerIp, requirePlatform, requireUnlock("always.me.password"), handle((req) => profile.changeMyPassword(req.platform, req.body, req)));
router.post("/auth/logout", requirePlatform, handle((req) => platformAuth.logout(req.platform, req)));
router.post("/auth/step-up", codesPerIp, requirePlatform, handle((req) => platformAuth.stepUp(req.platform, req.body, req)));
router.post("/auth/lock", requirePlatform, handle((req) => platformAuth.lock(req.platform, req)));
// New recovery codes: signed-in session + a current authenticator code in the request.
router.post("/auth/recovery-codes", codesPerIp, requirePlatform, handle((req) => platformAuth.regenerateRecoveryCodes(req.platform, req.body, req)));

// Onboarding of an appointed administrator (public, rate-limited; the token proves the email).
router.post("/onboarding/inspect", loginPerIp, handle((req) => admins.inspectInvitation(req.body?.token)));
router.post("/onboarding/accept", loginPerIp, handle((req) => admins.acceptInvitation(req.body, req)));
router.post("/auth/onboarding/acknowledge", codesPerIp, handle((req) => platformAuth.acknowledgeRecoveryCodes(req.body, req)));

// Security keys / passkeys (WebAuthn): second factor at sign-in and for step-up.
router.post("/auth/security-key/options", codesPerIp, handle((req) => platformAuth.securityKeyOptions(req.body)));
router.post("/auth/security-key/verify", codesPerIp, handle((req) => platformAuth.verifySecurityKey(req.body, req)));
router.post("/auth/step-up/security-key/options", codesPerIp, requirePlatform, handle((req) => platformAuth.stepUpKeyOptions(req.platform)));
router.post("/auth/step-up/security-key", codesPerIp, requirePlatform, handle((req) => platformAuth.stepUpWithKey(req.platform, req.body, req)));
// Managing one's own keys: adding or removing one needs a fresh second factor.
router.get("/auth/security-keys", requirePlatform, handle((req) => webauthn.list(req.platform)));
router.post("/auth/security-keys/options", codesPerIp, requirePlatform, requireUnlock("always.me.security_key_add"), handle((req) => webauthn.registrationOptions(req.platform)));
router.post("/auth/security-keys", codesPerIp, requirePlatform, requireUnlock("always.me.security_key_add"), handle((req) => webauthn.register(req.platform, req.body, req)));
router.delete("/auth/security-keys/:id", requirePlatform, requireUnlock("always.me.security_key_remove"), handle((req) => webauthn.revoke(req.platform, req.params.id, req)));

export default router;
