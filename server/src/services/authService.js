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
import * as settings from "../platform/settings.js";
import { isDemoUser } from "../utils/demo.js";

// Owner settings (Admin Portal -> Settings -> Sign-up): an ON/OFF switch plus the account
// types it applies to. An account must confirm its email only when the switch is ON and
// its type is ticked.
const VERIFIABLE_ROLES = ["CUSTOMER", "VENDOR", "CANDIDATE"];

async function verificationRoles() {
  if ((await settings.get("accounts.email_verification_required")) === false) return [];
  const roles = await settings.get("accounts.email_verification_roles");
  return Array.isArray(roles) ? roles : VERIFIABLE_ROLES;
}

/** Must an account of this role confirm its email before signing in? */
export async function emailVerificationRequired(role) {
  return (await verificationRoles()).includes(role);
}

/** Public: what the sign-up page needs to know, per account type. */
export async function signupOptions() {
  const roles = await verificationRoles();
  return { emailVerificationRequired: Object.fromEntries(VERIFIABLE_ROLES.map((r) => [r, roles.includes(r)])) };
}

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

async function registerAccount(input, role) {
  const data = {
    name: cleanName(input.name),
    email: cleanEmail(input.email),
    phone: cleanPhone(input.phone),
    role,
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

  // Email confirmation switched off by the owner: sign in now; the person can confirm
  // their email later from their account settings.
  if (!(await emailVerificationRequired(user.role))) return { status: "SIGNED_IN", email: user.email, ...session(user) };

  // The account exists even if the email fails; the person can ask for a new code.
  const emailVia = await sendNewVerificationCode(user);
  return { status: "VERIFICATION_REQUIRED", email: user.email, emailVia };
}

export async function register(input) {
  return registerAccount(input, cleanRole(input.role));
}

/** Candidate role is fixed by this dedicated endpoint, never accepted from request data. */
export async function registerCandidate(input) {
  return registerAccount(input, "CANDIDATE");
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

  if (!user.email_verified_at && (await emailVerificationRequired(user.role))) {
    // The password was right, so it's safe to say why. A code that is still valid is
    // kept: logging in again must not silently replace it (the person asks for a new
    // one with "Send a new code"). Only when no usable code is left is a new one sent.
    let codeSent = false;
    if (!(await tokens.hasUsableCode(user.id, "VERIFY_EMAIL"))) {
      codeSent = Boolean(await sendNewVerificationCode(user).catch(() => null)); // a 429 just means one was sent recently
    }
    const err = codeSent
      ? NOT_VERIFIED()
      : new AppError("Please confirm your email first. Use the code we already emailed you, or ask for a new one.", 403, "EMAIL_NOT_VERIFIED");
    err.extra = { codeSent };
    throw err;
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
  // Demo accounts (utils/demo.js) are never emailed and their password never changes: no code,
  // same answer.
  if (user && !(await isDemoUser(user.id))) {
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
  // A demo account's password never changes, even with a code issued before it became demo.
  if (!user || (await isDemoUser(user.id))) throw RESET_CODE_INVALID();

  const result = await tokens.useCode(user.id, "RESET_PASSWORD", code);
  if (!result.ok) throw RESET_CODE_INVALID();
  return tokens.createResetTicket(user);
}

/** Step 3: set the new password. The ticket works once (the change bumps token_version). */
export async function resetPassword(input, req = null) {
  const ticket = tokens.readResetTicket(input.resetToken);
  if (!ticket) throw RESET_TICKET_INVALID();
  // Demo accounts never change password (also for a ticket issued before the account was listed).
  if (await isDemoUser(ticket.userId)) throw RESET_TICKET_INVALID();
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

/**
 * Profile fields only. Role, email, password, 2FA and every other security field are never
 * accepted here (they are not read from `input` at all); email and password have their own flows.
 */
export async function updateAccount(userId, input) {
  const data = { name: cleanName(input.name), phone: cleanPhone(input.phone) };
  if (input.address !== undefined) data.address = cleanAddress(input.address);
  const user = await prisma.user.update({ where: { id: userId }, data });
  return { user: publicUser(user) };
}

function cleanAddress(raw) {
  if (raw === null) return null;
  const v = String(raw).replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  if (!v) return null;
  if (v.length > 200) throw new AppError("Keep the address under 200 characters.", 400, "VALIDATION");
  return v;
}

/** Sets or clears the profile photo (an image already stored under /uploads). */
export async function setAvatar(userId, image) {
  const data = image ? { avatar_url: image.url, avatar_file_id: image.fileId, avatar_storage_provider: image.provider } : { avatar_url: null, avatar_file_id: null, avatar_storage_provider: null };
  const user = await prisma.user.update({ where: { id: userId }, data });
  return { user: publicUser(user) };
}

// ── Changing the sign-in email ────────────────────────────────────────────
// Needs the current password; a 6-digit code goes to the NEW address and the change happens only
// when that code is confirmed. Until then the old email keeps working. On success every other
// session is signed out (token_version) and the OLD address is told about the change.

const EMAIL_CHANGE_ROLES = ["CUSTOMER", "VENDOR", "CANDIDATE"];

export async function requestEmailChange(userId, input) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new AppError("User not found", 404);
  if (!EMAIL_CHANGE_ROLES.includes(user.role)) throw new AppError("Platform accounts change their email through the platform owner.", 403, "NOT_ALLOWED");
  if (!user.password_hash) throw new AppError("Add a password first (use \"Forgot password\"), then change your email.", 400, "NO_PASSWORD");
  if (!(await bcrypt.compare(String(input.current_password || ""), user.password_hash))) {
    throw new AppError("Current password is incorrect", 400, "WRONG_PASSWORD");
  }
  const next = cleanEmail(input.new_email);
  if (next === user.email) throw new AppError("That is already your email.", 400, "SAME_EMAIL");
  if (await prisma.user.findUnique({ where: { email: next }, select: { id: true } })) throw EMAIL_TAKEN();

  await tokens.cancelCodes(user.id, "CHANGE_EMAIL");
  const code = await tokens.createCode(user.id, "CHANGE_EMAIL");
  await prisma.user.update({ where: { id: user.id }, data: { pending_email: next } });
  const { via } = await email.sendNotice(
    { id: user.id, email: next, name: user.name },
    {
      kind: "email-change-code",
      subject: `Your IsokoHub code: ${code}`,
      heading: "Confirm your new email",
      lines: [`Enter this code in IsokoHub to make this your sign-in email: ${code}`, "If you didn't ask for this, ignore this email; nothing changes."],
    },
  );
  await email.sendNotice(user, {
    kind: "email-change-requested",
    subject: "A change of your IsokoHub email was requested",
    heading: "Email change requested",
    lines: ["Someone signed in to your IsokoHub account asked to change its sign-in email. It changes only after the code sent to the new address is entered.", "If this wasn't you, change your password now."],
  });
  if (!via) throw new AppError("We couldn't send the code. Please try again in a few minutes.", 503, "EMAIL_DELIVERY_FAILED");
  return { message: `We sent a 6-digit code to ${next}.`, pending_email: next };
}

async function activePlatformAdminForEmail(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { platform_admin: true } });
  if (!user || user.role !== "PLATFORM_ADMIN" || user.platform_admin?.status !== "ACTIVE") {
    throw new AppError("Only an active administrator can add a sign-in email.", 403, "NOT_ALLOWED");
  }
  return user;
}

/** An active administrator can add a sign-in email to their own Account ID login. */
export async function requestPlatformAdminEmailChange(userId, input, req = null) {
  const user = await activePlatformAdminForEmail(userId);
  if (!user.password_hash) throw new AppError("Set a password before adding a sign-in email.", 400, "NO_PASSWORD");
  if (!(await bcrypt.compare(String(input.current_password || ""), user.password_hash))) {
    throw new AppError("Current password is incorrect", 400, "WRONG_PASSWORD");
  }
  const next = cleanEmail(input.new_email);
  if (next === user.platform_admin.signin_email) throw new AppError("That is already your Admin Portal sign-in email.", 400, "SAME_EMAIL");
  const [collision, otherAdminEmail] = await Promise.all([prisma.platformAdmin.findFirst({
    where: { OR: [{ signin_email: next }, { pending_signin_email: next }], user_id: { not: user.id } },
    select: { user_id: true },
  }), prisma.user.findFirst({ where: { role: { in: ["PLATFORM_OWNER", "PLATFORM_ADMIN"] }, email: next, id: { not: user.id } }, select: { id: true } })]);
  if (collision || otherAdminEmail) throw EMAIL_TAKEN();

  await tokens.cancelCodes(user.id, "CHANGE_EMAIL");
  const code = await tokens.createCode(user.id, "CHANGE_EMAIL");
  await prisma.platformAdmin.update({ where: { user_id: user.id }, data: { pending_signin_email: next, pending_signin_email_verified_at: null } });
  const { via } = await email.sendNotice({ id: user.id, email: next, name: user.name }, {
    kind: "email-change-code",
    subject: `Your IsokoHub code: ${code}`,
    heading: "Confirm your Admin Portal sign-in email",
    lines: [`Enter this code in the Admin Portal to verify ${next} as your requested sign-in email: ${code}`, "The Platform Owner must approve the request before this email can be used to sign in. Your Account ID remains active."],
  });
  if (!via) throw new AppError("We couldn't send the code. Please try again in a few minutes.", 503, "EMAIL_DELIVERY_FAILED");
  if (user.email) await email.sendNotice(user, {
    kind: "email-change-requested",
    subject: "A change to your Admin Portal sign-in was requested",
    heading: "Sign-in email change requested",
    lines: ["Someone signed in to your Admin Portal account and requested a new sign-in email. It becomes usable only after you verify it and the Platform Owner approves it.", "If this wasn't you, change your password now."],
  });
  await audit.record({ actor: { id: user.id, role: user.role, label: user.email ?? user.user_ref }, action: "platform.admin.signin_email.requested", target: { type: "User", id: user.id }, req });
  return { message: `We sent a 6-digit code to ${next}. The email will work for Admin Portal sign-in after the Platform Owner approves it.`, pending_email: next };
}

/** Confirms control of the requested mailbox. It remains unusable until owner approval. */
export async function confirmPlatformAdminEmailChange(userId, input, req = null) {
  const code = cleanCode(input.code);
  const user = await activePlatformAdminForEmail(userId);
  if (!user.platform_admin.pending_signin_email) throw new AppError("There is no email request waiting. Start again.", 400, "NO_PENDING_EMAIL");
  const result = await tokens.useCode(user.id, "CHANGE_EMAIL", code);
  if (result.reason === "incorrect") {
    const left = result.attemptsLeft;
    throw new AppError(`That code is incorrect. ${left} ${left === 1 ? "attempt" : "attempts"} left.`, 400, "CODE_INCORRECT");
  }
  if (!result.ok) throw new AppError("This code has expired or was used too many times. Request a new one.", 400, "CODE_EXPIRED");
  const { count } = await prisma.platformAdmin.updateMany({
    where: { user_id: user.id, pending_signin_email: user.platform_admin.pending_signin_email },
    data: { pending_signin_email_verified_at: new Date() },
  });
  if (!count) throw new AppError("The email request was cancelled. Start again.", 409, "NO_PENDING_EMAIL");
  await audit.record({ actor: { id: user.id, role: user.role, label: user.email ?? user.user_ref }, action: "platform.admin.signin_email.verified", target: { type: "User", id: user.id }, req });
  return { message: "Email verified. It will become an Admin Portal sign-in option after the Platform Owner approves it.", pending_email: user.platform_admin.pending_signin_email, awaitingApproval: true };
}

export async function cancelPlatformAdminEmailChange(userId) {
  const user = await activePlatformAdminForEmail(userId);
  await tokens.cancelCodes(userId, "CHANGE_EMAIL");
  await prisma.platformAdmin.update({ where: { user_id: userId }, data: { pending_signin_email: null, pending_signin_email_verified_at: null } });
  await audit.record({ actor: { id: user.id, role: user.role, label: user.email ?? user.user_ref }, action: "platform.admin.signin_email.cancelled", target: { type: "User", id: userId } });
  return { message: "The pending email change was cancelled." };
}

export async function confirmEmailChange(userId, input) {
  const code = cleanCode(input.code);
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.pending_email) throw new AppError("There is no email change waiting. Start again.", 400, "NO_PENDING_EMAIL");
  const result = await tokens.useCode(user.id, "CHANGE_EMAIL", code);
  if (result.reason === "incorrect") {
    const left = result.attemptsLeft;
    throw new AppError(`That code is incorrect. ${left} ${left === 1 ? "attempt" : "attempts"} left.`, 400, "CODE_INCORRECT");
  }
  if (!result.ok) throw new AppError("This code has expired or was used too many times. Request a new one.", 400, "CODE_EXPIRED");
  const oldEmail = user.email;
  let updated;
  try {
    updated = await prisma.user.update({
      where: { id: user.id, pending_email: user.pending_email },
      data: { email: user.pending_email, pending_email: null, email_verified_at: new Date(), token_version: { increment: 1 } },
    });
  } catch (e) {
    if (e?.code === "P2002") throw EMAIL_TAKEN();
    if (e?.code === "P2025") throw new AppError("The email change was cancelled. Start again.", 409, "NO_PENDING_EMAIL");
    throw e;
  }
  await audit.record({ actor: { id: user.id, role: user.role, label: null }, action: "account.email_changed", target: { type: "User", id: user.id } });
  await email.sendNotice({ id: user.id, email: oldEmail, name: user.name }, {
    kind: "email-changed",
    subject: "Your IsokoHub sign-in email was changed",
    heading: "Your sign-in email changed",
    lines: [`Your IsokoHub account now signs in with ${updated.email}. Other devices were signed out.`, "If you didn't do this, contact IsokoHub support immediately."],
  });
  return { message: "Email changed", ...session(updated) };
}

export async function cancelEmailChange(userId) {
  await tokens.cancelCodes(userId, "CHANGE_EMAIL");
  const user = await prisma.user.update({ where: { id: userId }, data: { pending_email: null } });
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
    if (await isDemoUser(byGoogleId.id)) throw new AppError("Demo accounts can't sign in with Google.", 403, "DEMO_LOCKED");
    return session(byGoogleId);
  }

  const byEmail = await prisma.user.findUnique({ where: { email: profile.email } });
  if (byEmail) {
    if (isPlatform(byEmail)) throw await googleRefused(byEmail); // checked BEFORE linking
    if (byEmail.suspended_at) throw SUSPENDED();
    // Demo accounts keep their sign-in details: never linked to a Google account.
    if (await isDemoUser(byEmail.id)) throw new AppError("Demo accounts can't sign in with Google.", 403, "DEMO_LOCKED");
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
