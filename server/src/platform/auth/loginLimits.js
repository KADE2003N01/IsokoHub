// Failed-password limits for the Admin Portal sign-in, stored in PostgreSQL (pgRateLimit.js).
//
//   1. Per IP, every attempt:            10 per 15 min   (express-rate-limit in the route)
//   2. Per email + IP, failed attempts:   5 per 15 min
//   3. Per email (all IPs), failed:      20 per 15 min, then only IPs with NO failure for this
//      email in the window may still try.
//
// Rule 3 stops a guesser from spreading attempts over many addresses, without letting an
// attacker lock the Owner out: the Owner, from a network that hasn't failed, can still sign
// in with the right password while an attack is going on. All counters expire after
// 15 minutes; nothing here locks an account permanently. Reaching a session also always
// needs a two-factor code, which has its own per-account lock (mfaState.js).
import { ipKeyGenerator } from "express-rate-limit";
import { AppError } from "../../utils/errors.js";
import { normaliseEmail } from "../../utils/validation.js";
import { bump, peek, reset } from "../../utils/pgRateLimit.js";

export const WINDOW_MS = 15 * 60_000;
export const PER_EMAIL_IP = 5;
export const PER_EMAIL = 20;

const TOO_MANY = () =>
  new AppError("Too many failed sign-in attempts. Wait 15 minutes and try again.", 429, "TOO_MANY_FAILED_LOGINS");

function keys(req) {
  const email = normaliseEmail(req.body?.email);
  if (!email) return null;
  const ip = ipKeyGenerator(req.ip || "unknown");
  return { pair: `platform-login-fail:${email}|${ip}`, email: `platform-login-fail:${email}` };
}

/** Runs before the password is checked. */
export async function assertLoginAllowed(req) {
  const k = keys(req);
  if (!k) return;
  const [pair, total] = await Promise.all([peek(k.pair), peek(k.email)]);
  if (pair >= PER_EMAIL_IP) throw TOO_MANY();
  if (total >= PER_EMAIL && pair > 0) throw TOO_MANY();
}

/** After a wrong password (or an unknown / non-platform email: same answer, same counting). */
export async function noteLoginFailure(req) {
  const k = keys(req);
  if (!k) return;
  await Promise.all([bump(k.pair, WINDOW_MS), bump(k.email, WINDOW_MS)]);
}

/** After a correct password: this network's failures for the email are forgotten. */
export async function noteLoginSuccess(req) {
  const k = keys(req);
  if (k) await reset(k.pair);
}

/** Terminal recovery: clears the all-networks failure counter for this email. */
export async function clearEmail(email) {
  await reset(`platform-login-fail:${normaliseEmail(email)}`);
}
