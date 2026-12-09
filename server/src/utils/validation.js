// Small input validators shared by the auth routes. Each one returns the cleaned
// value or throws an AppError (400) with a message that can be shown to the user.
import { AppError } from "./errors.js";

export const PASSWORD_MIN = 8;
// bcrypt only uses the first 72 bytes of a password; longer ones are rejected so
// two different long passwords can never match the same hash.
const PASSWORD_MAX_BYTES = 72;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = ["CUSTOMER", "VENDOR"];

/**
 * The ONE email normalisation used everywhere (sign-up, sign-in, Google, reset):
 * trim spaces and lower-case. Stored emails are always in this form, so the unique
 * index on User.email also blocks "Ana@x.com" vs "ana@x.com" duplicates.
 */
export function normaliseEmail(value) {
  return String(value ?? "").trim().toLowerCase();
}

export function cleanEmail(value) {
  const email = normaliseEmail(value);
  if (!email) throw new AppError("Email is required", 400, "EMAIL_REQUIRED");
  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    throw new AppError("Enter a valid email address, like name@example.com", 400, "EMAIL_INVALID");
  }
  return email;
}

export function cleanName(value) {
  const name = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!name) throw new AppError("Name is required", 400);
  return name.slice(0, 80);
}

/** Rwandan mobile number like 0788123456, or null when left empty. */
export function cleanPhone(value) {
  if (value === undefined || value === null || value === "") return null;
  const phone = String(value).replace(/\s/g, "");
  if (!/^07\d{8}$/.test(phone)) throw new AppError("Phone should look like 0788123456", 400);
  return phone;
}

export function cleanRole(value) {
  if (!ROLES.includes(value)) throw new AppError("Role must be CUSTOMER or VENDOR", 400);
  return value;
}

/** Checks a NEW password. Existing passwords are only ever compared, never re-validated. */
export function checkNewPassword(value) {
  const password = typeof value === "string" ? value : "";
  if (!password) throw new AppError("Password is required", 400, "PASSWORD_REQUIRED");
  if (password.length < PASSWORD_MIN) {
    throw new AppError(`Password must be at least ${PASSWORD_MIN} characters`, 400);
  }
  if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES) {
    throw new AppError("Password is too long (72 characters maximum)", 400);
  }
  return password;
}

export function requireString(value, message) {
  if (typeof value !== "string" || !value.trim()) throw new AppError(message, 400);
  return value.trim();
}
