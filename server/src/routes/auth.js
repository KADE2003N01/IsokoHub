// /api/v1/auth: thin HTTP layer. Business rules live in services/authService.js.
import { Router } from "express";
import prisma from "../utils/prisma.js";
import crypto from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { authenticate } from "../middleware/auth.js";
import { config } from "../config/env.js";
import { AppError } from "../utils/errors.js";
import { normaliseEmail } from "../utils/validation.js";
import * as auth from "../services/authService.js";
import { googleAuthUrl, googleProfileFromCode } from "../services/googleOAuth.js";
import { upload, validateImageFiles } from "../middleware/upload.js";
import { storeImage, deleteImageKitFile } from "../services/imageKit.js";

const router = Router();

/** Wraps a service call: body in, JSON out, errors to the error handler. */
const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json(await fn(req));
  } catch (err) {
    next(err);
  }
};

// ── Rate limits (per IP address) ──────────────────────────────────────────
const limiter = (max, minutes = 15) =>
  rateLimit({
    windowMs: minutes * 60_000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many attempts. Please wait a few minutes and try again.", code: "RATE_LIMITED" },
  });
const signInLimit = limiter(30); // login, register, Google
const codeLimit = limiter(30); // guessing 6-digit codes (each code also allows only 5 tries)
const emailLimit = limiter(10); // anything that sends an email to someone

// Per-ACCOUNT limit on failed sign-ins, on top of the per-IP one. Sign-in says whether
// an email has an account, so this also slows anyone testing many emails or guessing
// one account's password from many addresses. Successful sign-ins are not counted.
const failedLoginPerEmail = rateLimit({
  windowMs: 15 * 60_000,
  max: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !normaliseEmail(req.body?.email),
  keyGenerator: (req) => `login:${normaliseEmail(req.body?.email)}`,
  message: {
    error: "Too many failed sign-in attempts for this email. Wait 15 minutes or reset your password.",
    code: "TOO_MANY_FAILED_LOGINS",
  },
});

// ── Email + password ──────────────────────────────────────────────────────
router.get("/signup-options", handle(() => auth.signupOptions()));
router.post("/register", signInLimit, handle((req) => auth.register(req.body), 201));
router.post("/register/candidate", signInLimit, handle((req) => auth.registerCandidate(req.body), 201));
router.post("/login", signInLimit, failedLoginPerEmail, handle((req) => auth.login(req.body, req)));

router.post("/verify-email", codeLimit, handle((req) => auth.verifyEmail(req.body)));
router.post("/verify-email/resend", emailLimit, handle((req) => auth.resendVerification(req.body)));

// Forgotten password, three steps: email a code -> verify it -> set the new password.
// Calling /forgot-password again is how "Resend code" works (60 s cooldown, 5 per hour).
router.post("/forgot-password", emailLimit, handle((req) => auth.forgotPassword(req.body, req)));
router.post("/reset-password/verify", codeLimit, handle((req) => auth.verifyResetCode(req.body)));
router.post("/reset-password", codeLimit, handle((req) => auth.resetPassword(req.body, req)));

// ── Signed-in account ─────────────────────────────────────────────────────
router.get("/me", authenticate, handle((req) => auth.getAccount(req.user.id)));
router.patch("/me", authenticate, handle((req) => auth.updateAccount(req.user.id, req.body)));
router.post("/me/password", authenticate, handle((req) => auth.changePassword(req.user.id, req.body)));
// Profile photo: a checked image (actual bytes must be JPG, PNG or WebP).
router.post("/me/avatar", authenticate, upload.single("avatar"), handle(async (req) => {
  if (!req.file) throw new AppError("Choose a photo (JPG, PNG or WebP, up to 4 MB).", 400, "VALIDATION");
  await validateImageFiles([req.file]);
  const image = await storeImage(req.file, "profiles");
  const previous = await prisma.user.findUnique({ where: { id: req.user.id }, select: { avatar_file_id: true } });
  const result = await auth.setAvatar(req.user.id, image);
  if (previous?.avatar_file_id) await deleteImageKitFile(previous.avatar_file_id);
  return result;
}));
router.delete("/me/avatar", authenticate, handle(async (req) => {
  const previous = await prisma.user.findUnique({ where: { id: req.user.id }, select: { avatar_file_id: true } });
  const result = await auth.setAvatar(req.user.id, null);
  if (previous?.avatar_file_id) await deleteImageKitFile(previous.avatar_file_id);
  return result;
}));
// Changing the sign-in email: password + a code sent to the new address.
router.post("/me/email", emailLimit, authenticate, handle((req) => auth.requestEmailChange(req.user.id, req.body)));
router.post("/me/email/confirm", codeLimit, authenticate, handle((req) => auth.confirmEmailChange(req.user.id, req.body)));
router.delete("/me/email", authenticate, handle((req) => auth.cancelEmailChange(req.user.id)));
router.post("/logout-all", authenticate, handle((req) => auth.logoutEverywhere(req.user.id)));

// ── Google ────────────────────────────────────────────────────────────────
// Which sign-in methods the frontend should offer.
router.get("/providers", (req, res) => res.json({ google: config.google.enabled }));

// A short-lived, httpOnly cookie holds the random `state` (CSRF protection for the
// OAuth redirect) plus the role and page to return to. It is scoped to these routes.
const STATE_COOKIE = "isoko_oauth";
const STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: config.isProduction,
  sameSite: "lax", // must survive the top-level redirect back from Google
  path: "/api/v1/auth/google",
  maxAge: 10 * 60_000,
};

/** Only same-site paths like "/orders", never "//evil.com" or "https://...". */
function safeRedirectPath(value) {
  const path = String(value || "");
  return path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\") ? path.slice(0, 200) : "";
}

function readStateCookie(req) {
  const raw = (req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(`${STATE_COOKIE}=`));
  try {
    return raw ? JSON.parse(Buffer.from(raw.slice(STATE_COOKIE.length + 1), "base64url").toString()) : null;
  } catch {
    return null;
  }
}

/** Sends the browser back to the frontend; the session token rides in the #fragment, which is never sent to any server. */
function backToApp(res, params) {
  res.clearCookie(STATE_COOKIE, { ...STATE_COOKIE_OPTIONS, maxAge: undefined });
  res.redirect(`${config.clientUrl}/auth/google#${new URLSearchParams(params)}`);
}

router.get("/google", signInLimit, (req, res) => {
  if (!config.google.enabled) return backToApp(res, { error: "Google sign-in isn't set up on this server." });
  const state = crypto.randomBytes(24).toString("base64url");
  const value = { state, role: req.query.role === "VENDOR" ? "VENDOR" : "CUSTOMER", redirect: safeRedirectPath(req.query.redirect) };
  res.cookie(STATE_COOKIE, Buffer.from(JSON.stringify(value)).toString("base64url"), STATE_COOKIE_OPTIONS);
  res.redirect(googleAuthUrl(state));
});

router.get("/google/callback", signInLimit, async (req, res) => {
  const saved = readStateCookie(req);
  try {
    if (req.query.error) {
      // "access_denied" means the person pressed Cancel on Google's screen.
      throw new AppError(req.query.error === "access_denied" ? "Google sign-in was cancelled." : "Google sign-in failed. Please try again.", 400);
    }
    const expected = saved?.state || "";
    const received = String(req.query.state || "");
    if (!expected || expected.length !== received.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(received))) {
      throw new AppError("Your Google sign-in took too long or was started elsewhere. Please try again.", 400);
    }
    const profile = await googleProfileFromCode(String(req.query.code || ""));
    const result = await auth.signInWithGoogle(profile, saved.role);
    backToApp(res, { token: result.token, redirect: saved.redirect || "", new: result.isNew ? "1" : "" });
  } catch (err) {
    if (!(err instanceof AppError)) console.error(err);
    backToApp(res, { error: err instanceof AppError ? err.message : "Google sign-in failed. Please try again." });
  }
});

export default router;
