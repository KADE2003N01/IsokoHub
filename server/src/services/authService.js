// Authentication business rules. Routes call these functions; these functions use
// Prisma for data, authTokens for one-time secrets and emailService for email.
import bcrypt from "bcryptjs";
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { createSessionToken, publicUser } from "../utils/session.js";
import { cleanEmail, cleanName, cleanPhone, cleanRole, checkNewPassword, requireString } from "../utils/validation.js";
import * as tokens from "./authTokens.js";
import * as email from "./email/emailService.js";
import * as audit from "../platform/audit.js";

const BCRYPT_ROUNDS = 12;
// Compared against when the email is unknown, so "no such user" takes as long as "wrong password".
const DUMMY_HASH = bcrypt.hashSync("timing-equaliser", BCRYPT_ROUNDS);

// Sign-in tells "no account" apart from "wrong password" (a usability choice). The
// trade-off, that someone can test whether an email is registered, is limited by the
// per-IP and per-email rate limits in routes/auth.js and documented in docs/AUTHENTICATION.md.
const NO_ACCOUNT = () =>
  new AppError("We couldn't find an account with that email. Check it, or create an account.", 401, "ACCOUNT_NOT_FOUND");
const WRONG_PASSWORD = () => new AppError("Incorrect password. Try again or reset it.", 401, "INVALID_PASSWORD");
const GOOGLE_ONLY = () =>
  new AppError("This account signs in with Google. Use \"Continue with Google\", or reset your password to add one.", 401, "GOOGLE_ACCOUNT");
const EMAIL_TAKEN = () => new AppError("An account with this email already exists. Please sign in instead.", 409, "EMAIL_TAKEN");
const NOT_VERIFIED = () => new AppError("Please confirm your email first. We've sent you a code.", 403, "EMAIL_NOT_VERIFIED");
const SUSPENDED = () => new AppError("This account has been suspended. Contact IsokoHub support.", 403, "ACCOUNT_SUSPENDED");
// Platform (Admin Portal) accounts sign in only at /admin/login, with two-factor.
const PLATFORM_ROLES = ["PLATFORM_OWNER", "PLATFORM_ADMIN"];
const isPlatform = (user) => PLATFORM_ROLES.includes(user?.role);
const PLATFORM_ACCOUNT = () =>
  new AppError("This account uses the IsokoHub Admin Portal. Sign in at /admin/login.", 403, "PLATFORM_ACCOUNT");
const GOOGLE_REFUSED = () => new AppError("This account can't sign in with Google here.", 403, "GOOGLE_NOT_ALLOWED");

function session(user) {
  return { user: publicUser(user), token: createSessionToken(user) };
}

/** Creates a code and emails it. Returns "brevo" | "console" | null (failed). */
async function sendNewVerificationCode(user) {
  const code = await tokens.createCode(user.id, "VERIFY_EMAIL");
  const { via } = await email.sendVerificationCode(user, code);
  return via;
}

// ── Registration and sign-in ──────────────────────────────────────────────

export async function register(input) {
  const data = {
    name: cleanName(input.name),
    email: cleanEmail(input.email),
    phone: cleanPhone(input.phone),
    role: cleanRole(input.role),
  };
  const password = checkNewPassword(input.password);

  // Quick check for a friendly message...
  if (await prisma.user.findUnique({ where: { email: data.email }, select: { id: true } })) throw EMAIL_TAKEN();

  // ...and the database's unique index on email as the real guarantee: if two sign-ups
  // for the same email race past the check above, the second insert fails with P2002.
  const password_hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const user = await prisma.user.create({ data: { ...data, password_hash } }).catch((err) => {
    if (err?.code === "P2002") throw EMAIL_TAKEN();
    throw err;
  });

  // The account exists even if the email fails; the person can ask for a new code.
  const emailVia = await sendNewVerificationCode(user);
  return { status: "VERIFICATION_REQUIRED", email: user.email, emailVia };
}

export async function login(input, req = null) {
  const emailAddress = cleanEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  if (!password) throw new AppError("Enter your password", 400, "PASSWORD_REQUIRED");
  const user = await prisma.user.findUnique({ where: { email: emailAddress } });

  // Always run one bcrypt comparison so every answer takes about the same time.
  const passwordOk = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH);
  if (!user) throw NO_ACCOUNT();
  if (!user.password_hash) throw GOOGLE_ONLY();
  if (!passwordOk) throw WRONG_PASSWORD();
  // Only after the password is proven, so these don't reveal anything to a guesser.
  if (isPlatform(user)) {
    await audit.record({ actor: audit.actorOf(user), action: "platform.shop_login.refused", target: { type: "User", id: user.id }, req });
    throw PLATFORM_ACCOUNT();
  }
  if (user.suspended_at) throw SUSPENDED();

  if (!user.email_verified_at) {
    // The password was right, so it's safe to say why and send a fresh code.
    await sendNewVerificationCode(user).catch(() => null); // a 429 here just means a code was sent recently
    throw NOT_VERIFIED();
  }
  return session(user);
}

// ── Email verification ────────────────────────────────────────────────────

/** "123 456" -> "123456"; anything that isn't 6 digits is refused before touching the database. */
function cleanCode(value) {
  const code = requireString(value, "Enter the 6-digit code").replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) throw new AppError("The code is 6 digits", 400, "CODE_FORMAT");
  return code;
}

export async function verifyEmail(input) {
  const emailAddress = cleanEmail(input.email);
  const code = cleanCode(input.code);

  const user = await prisma.user.findUnique({ where: { email: emailAddress } });
  if (!user) throw new AppError("This code has expired. Request a new one.", 400, "CODE_EXPIRED");
  if (user.email_verified_at) throw new AppError("This email is already confirmed. You can log in.", 409, "ALREADY_VERIFIED");

  const result = await tokens.useCode(user.id, "VERIFY_EMAIL", code);
  if (result.reason === "incorrect") {
    const left = result.attemptsLeft;
    throw new AppError(`That code is incorrect. ${left} ${left === 1 ? "attempt" : "attempts"} left.`, 400, "CODE_INCORRECT");
  }
  if (!result.ok) throw new AppError("This code has expired or was used too many times. Request a new one.", 400, "CODE_EXPIRED");

  const verified = await prisma.user.update({ where: { id: user.id }, data: { email_verified_at: new Date() } });
  if (isPlatform(verified)) throw PLATFORM_ACCOUNT();
  if (verified.suspended_at) throw SUSPENDED();
  await email.sendWelcome(verified);
  return session(verified);
}

/** Always answers the same way, so it can't be used to discover accounts. */
export async function resendVerification(input) {
  const emailAddress = cleanEmail(input.email);
  const user = await prisma.user.findUnique({ where: { email: emailAddress } });
  if (user && !user.email_verified_at) {
    await sendNewVerificationCode(user).catch((err) => {
      if (!(err instanceof AppError)) throw err; // too-soon is fine; real errors are not
    });
  }
  return { message: "If that account still needs confirming, a new code is on its way." };
}

// ── Forgotten password: email -> 6-digit code -> reset ticket -> new password ──
//
// Every answer before the password step is identical whether or not the email has an
// account, so this flow can't be used to find out who is registered.

const RESET_CODE_INVALID = () =>
  new AppError("That code is incorrect or has expired. Check the newest email, or request a new code.", 400, "RESET_CODE_INVALID");
const RESET_TICKET_INVALID = () =>
  new AppError("Your reset session has expired. Please start again.", 400, "RESET_SESSION_EXPIRED");

/** Step 1: email a reset code (to registered addresses only, but always answer the same). */
export async function forgotPassword(input, req = null) {
  const emailAddress = cleanEmail(input.email);
  const user = await prisma.user.findUnique({ where: { email: emailAddress } });
  if (user) {
    const code = await tokens.createCode(user.id, "RESET_PASSWORD").catch((err) => {
      if (err instanceof AppError) return null; // asked too recently: stay silent
      throw err;
    });
    // Not awaited: waiting for Brevo would make "account exists" answers measurably slower.
    if (code) email.sendPasswordResetCode(user, code);
    // Not awaited either (same timing for every account).
    if (code && isPlatform(user)) {
      audit.record({ actor: audit.actorOf(user), action: "platform.password.reset_requested", target: { type: "User", id: user.id }, req });
    }
  }
  return { message: "If an account uses that email, we've sent it a 6-digit code." };
}

/** Step 2: a correct code is exchanged for a 10-minute reset ticket. */
export async function verifyResetCode(input) {
  const emailAddress = cleanEmail(input.email);
  const code = cleanCode(input.code);
  const user = await prisma.user.findUnique({ where: { email: emailAddress } });
  if (!user) throw RESET_CODE_INVALID();

  const result = await tokens.useCode(user.id, "RESET_PASSWORD", code);
  if (!result.ok) throw RESET_CODE_INVALID();
  return tokens.createResetTicket(user);
}

/** Step 3: set the new password. The ticket works once (the change bumps token_version). */
export async function resetPassword(input, req = null) {
  const ticket = tokens.readResetTicket(input.resetToken);
  if (!ticket) throw RESET_TICKET_INVALID();
  const password = checkNewPassword(input.password);
  const password_hash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const user = await prisma.$transaction(async (tx) => {
    // Matching token_version makes a second use of the same ticket update nothing.
    const { count } = await tx.user.updateMany({
      where: { id: ticket.userId, token_version: ticket.tokenVersion },
      data: { password_hash, token_version: { increment: 1 } }, // also signs out every session
    });
    if (count !== 1) throw RESET_TICKET_INVALID();
    await tokens.cancelCodes(ticket.userId, "RESET_PASSWORD", tx);
    const updated = await tx.user.findUnique({ where: { id: ticket.userId } });
    if (isPlatform(updated)) {
      await audit.record({ actor: audit.actorOf(updated), action: "platform.password.reset", target: { type: "User", id: updated.id }, details: { two_factor_unchanged: true, sessions_ended: true }, req }, tx);
    }
    // The code proved they own the inbox.
    if (updated.email_verified_at) return updated;
    return tx.user.update({ where: { id: updated.id }, data: { email_verified_at: new Date() } });
  });

  await email.sendPasswordChanged(user);
  // A reset changes only the password. It never touches two-factor or recovery codes, and
  // it never signs a platform account in: they continue at /admin/login with their 2FA code.
  if (isPlatform(user)) {
    return { status: "PASSWORD_CHANGED", signIn: "/admin/login", message: "Password changed. Sign in at the Admin Portal with your new password and your two-factor code." };
  }
  if (user.suspended_at) throw SUSPENDED();
  return session(user);
}

// ── Signed-in account ─────────────────────────────────────────────────────

export async function getAccount(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new AppError("User not found", 404);
  return { user: publicUser(user) };
}

export async function updateAccount(userId, input) {
  const user = await prisma.user.update({
    where: { id: userId },
    data: { name: cleanName(input.name), phone: cleanPhone(input.phone) },
  });
  return { user: publicUser(user) };
}

/** Returns a new session token, because changing the password signs out older ones. */
export async function changePassword(userId, input) {
  const newPassword = checkNewPassword(input.new_password);
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new AppError("User not found", 404);
  if (!user.password_hash) {
    throw new AppError("Your account signs in with Google. Use \"Forgot password\" to add a password.", 400, "NO_PASSWORD");
  }
  if (!(await bcrypt.compare(String(input.current_password || ""), user.password_hash))) {
    throw new AppError("Current password is incorrect", 400, "WRONG_PASSWORD");
  }

  const updated = await prisma.user.update({
    where: { id: userId },
    data: { password_hash: await bcrypt.hash(newPassword, BCRYPT_ROUNDS), token_version: { increment: 1 } },
  });
  await email.sendPasswordChanged(updated);
  return { message: "Password updated", ...session(updated) };
}

/** Signs out every device, including this one. */
export async function logoutEverywhere(userId) {
  await prisma.user.update({ where: { id: userId }, data: { token_version: { increment: 1 } } });
  return { message: "Signed out on all devices" };
}

// ── Google ────────────────────────────────────────────────────────────────

/**
 * Signs in (or signs up) with a profile that Google has already verified.
 * Matching order: same Google account -> same verified email (link) -> new account.
 */
async function googleRefused(user) {
  await audit.record({ actor: audit.actorOf(user), action: "platform.google_login.refused", target: { type: "User", id: user.id } });
  return GOOGLE_REFUSED();
}

export async function signInWithGoogle(profile, roleForNewAccount) {
  if (!profile.emailVerified) {
    throw new AppError("Your Google account's email isn't verified, so it can't be used here.", 400, "GOOGLE_EMAIL_UNVERIFIED");
  }

  // Platform accounts never sign in or get linked through Google; suspended accounts are refused.
  const byGoogleId = await prisma.user.findUnique({ where: { google_id: profile.googleId } });
  if (byGoogleId) {
    if (isPlatform(byGoogleId)) throw await googleRefused(byGoogleId);
    if (byGoogleId.suspended_at) throw SUSPENDED();
    return session(byGoogleId);
  }

  const byEmail = await prisma.user.findUnique({ where: { email: profile.email } });
  if (byEmail) {
    if (isPlatform(byEmail)) throw await googleRefused(byEmail); // checked BEFORE linking
    if (byEmail.suspended_at) throw SUSPENDED();
    return session(await linkGoogle(byEmail, profile));
  }

  const user = await prisma.user.create({
    data: {
      name: cleanName(profile.name),
      email: profile.email,
      role: roleForNewAccount === "VENDOR" ? "VENDOR" : "CUSTOMER",
      google_id: profile.googleId,
      email_verified_at: new Date(),
      password_hash: null,
    },
  });
  await email.sendWelcome(user);
  return { ...session(user), isNew: true };
}

async function linkGoogle(user, profile) {
  if (user.google_id && user.google_id !== profile.googleId) {
    throw new AppError("This email is already connected to a different Google account.", 409, "GOOGLE_CONFLICT");
  }
  // If the existing account never confirmed its email, someone else may have registered
  // it with a password the real owner doesn't know. Google has now proven who owns the
  // inbox, so that unproven password is removed and any of its sessions ended.
  const unproven = !user.email_verified_at;
  const linked = await prisma.user.update({
    where: { id: user.id },
    data: {
      google_id: profile.googleId,
      email_verified_at: user.email_verified_at ?? new Date(),
      ...(unproven && { password_hash: null, token_version: { increment: 1 } }),
    },
  });
  await email.sendGoogleLinked(linked);
  return linked;
}
