// Authentication business rules. Routes call these functions; these functions use
// Prisma for data, authTokens for one-time secrets and emailService for email.
import bcrypt from "bcryptjs";
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { createSessionToken, publicUser } from "../utils/session.js";
import { cleanEmail, cleanName, cleanPhone, cleanRole, checkNewPassword, requireString } from "../utils/validation.js";
import * as tokens from "./authTokens.js";
import * as email from "./email/emailService.js";

const BCRYPT_ROUNDS = 12;
// Compared against when the email is unknown, so "no such user" takes as long as "wrong password".
const DUMMY_HASH = bcrypt.hashSync("timing-equaliser", BCRYPT_ROUNDS);

const INVALID_LOGIN = () => new AppError("Invalid email or password", 401, "INVALID_CREDENTIALS");
const NOT_VERIFIED = () => new AppError("Please confirm your email first. We've sent you a code.", 403, "EMAIL_NOT_VERIFIED");

function session(user) {
  return { user: publicUser(user), token: createSessionToken(user) };
}

/** Creates a code and emails it. Returns "brevo" | "console" | null (failed). */
async function sendNewVerificationCode(user) {
  const code = await tokens.createVerificationCode(user.id);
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

  if (await prisma.user.findUnique({ where: { email: data.email }, select: { id: true } })) {
    throw new AppError("An account with this email already exists.", 409, "EMAIL_TAKEN");
  }

  const user = await prisma.user.create({
    data: { ...data, password_hash: await bcrypt.hash(password, BCRYPT_ROUNDS) },
  });

  // The account exists even if the email fails; the person can ask for a new code.
  const emailVia = await sendNewVerificationCode(user);
  return { status: "VERIFICATION_REQUIRED", email: user.email, emailVia };
}

export async function login(input) {
  const emailAddress = cleanEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  const user = await prisma.user.findUnique({ where: { email: emailAddress } });

  const passwordOk = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH);
  if (!user || !user.password_hash || !passwordOk) throw INVALID_LOGIN();

  if (!user.email_verified_at) {
    // The password was right, so it's safe to say why and send a fresh code.
    await sendNewVerificationCode(user).catch(() => null); // a 429 here just means a code was sent recently
    throw NOT_VERIFIED();
  }
  return session(user);
}

// ── Email verification ────────────────────────────────────────────────────

export async function verifyEmail(input) {
  const emailAddress = cleanEmail(input.email);
  const code = requireString(input.code, "Enter the 6-digit code").replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) throw new AppError("The code is 6 digits", 400, "CODE_INCORRECT");

  const user = await prisma.user.findUnique({ where: { email: emailAddress } });
  if (!user) throw new AppError("This code has expired. Request a new one.", 400, "CODE_EXPIRED");
  if (user.email_verified_at) throw new AppError("This email is already confirmed. You can log in.", 409, "ALREADY_VERIFIED");

  const verified = await tokens.useVerificationCode(user, code);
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

// ── Forgotten password ────────────────────────────────────────────────────

/** Always answers the same way, whether or not the email has an account. */
export async function forgotPassword(input) {
  const emailAddress = cleanEmail(input.email);
  const user = await prisma.user.findUnique({ where: { email: emailAddress } });
  if (user) {
    const linkToken = await tokens.createResetToken(user.id);
    // Not awaited: waiting for Brevo would make "account exists" answers measurably slower.
    if (linkToken) email.sendPasswordReset(user, linkToken);
  }
  return { message: "If an account uses that email, we've sent a link to reset the password." };
}

const RESET_LINK_INVALID = () =>
  new AppError("This reset link is invalid or has expired. Ask for a new one.", 400, "RESET_LINK_INVALID");

export async function checkResetLink(input) {
  if (!(await tokens.findResetToken(input.token))) throw RESET_LINK_INVALID();
  return { valid: true };
}

export async function resetPassword(input) {
  const password = checkNewPassword(input.password);
  const token = await tokens.findResetToken(input.token);
  if (!token) throw RESET_LINK_INVALID();

  const password_hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const user = await prisma.$transaction(async (tx) => {
    if (!(await tokens.spendResetToken(tx, token.id))) throw RESET_LINK_INVALID();
    return tx.user.update({
      where: { id: token.user_id },
      data: {
        password_hash,
        token_version: { increment: 1 }, // signs out every existing session
        email_verified_at: token.user.email_verified_at ?? new Date(), // the link proved they own the inbox
      },
    });
  });

  await email.sendPasswordChanged(user);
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
export async function signInWithGoogle(profile, roleForNewAccount) {
  if (!profile.emailVerified) {
    throw new AppError("Your Google account's email isn't verified, so it can't be used here.", 400, "GOOGLE_EMAIL_UNVERIFIED");
  }

  const byGoogleId = await prisma.user.findUnique({ where: { google_id: profile.googleId } });
  if (byGoogleId) return session(byGoogleId);

  const byEmail = await prisma.user.findUnique({ where: { email: profile.email } });
  if (byEmail) return session(await linkGoogle(byEmail, profile));

  const user = await prisma.user.create({
    data: {
      name: cleanName(profile.name),
      email: profile.email,
      role: roleForNewAccount === "VENDOR" ? "VENDOR" : "STUDENT",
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
