// Passkeys and hardware security keys (WebAuthn) as an ADDITIONAL second factor for platform
// accounts. The authenticator app (TOTP), recovery codes and every recovery procedure stay.
//
//   register   signed in + fresh two-factor (step-up) → add a key. Several keys allowed.
//   sign in    after the password, instead of the 6-digit code: the "verify" ticket + a key.
//   step-up    a key instead of a code for sensitive actions.
//   revoke     the owner/admin removes one of their keys (step-up); a 2FA reset, admin
//              revocation or owner recovery revokes all of them.
//
// Each challenge is stored (PlatformAuthState.webauthn_challenge), lasts 5 minutes and is
// claimed atomically, so it works once. Wrong or failed assertions count toward the same
// 5-failures lock-out as wrong codes. The signature counter must increase when the key
// reports one (cloned-key detection).
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import prisma from "../../utils/prisma.js";
import { config } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";
import * as audit from "../audit.js";
import * as mfa from "./mfaState.js";
import { cleanText, parseId, NOT_FOUND } from "../actors.js";

const CHALLENGE_MINUTES = 5;
const FAILED = () => new AppError("That security key couldn't be verified. Try again, or use your authenticator code.", 400, "WEBAUTHN_FAILED");
const rp = () => config.platform.webauthn;

async function storeChallenge(userId, challenge) {
  const expires = new Date(Date.now() + CHALLENGE_MINUTES * 60_000);
  await prisma.platformAuthState.upsert({
    where: { user_id: userId },
    create: { user_id: userId, webauthn_challenge: challenge, webauthn_challenge_expires_at: expires },
    update: { webauthn_challenge: challenge, webauthn_challenge_expires_at: expires },
  });
}

/** Single use: returns the stored challenge and clears it in one conditional update, or null. */
async function claimChallenge(userId) {
  const row = await prisma.platformAuthState.findUnique({ where: { user_id: userId }, select: { webauthn_challenge: true, webauthn_challenge_expires_at: true } });
  if (!row?.webauthn_challenge || !(row.webauthn_challenge_expires_at > new Date())) return null;
  const { count } = await prisma.platformAuthState.updateMany({ where: { user_id: userId, webauthn_challenge: row.webauthn_challenge }, data: { webauthn_challenge: null, webauthn_challenge_expires_at: null } });
  return count === 1 ? row.webauthn_challenge : null;
}

const active = (userId) => prisma.webAuthnCredential.findMany({ where: { user_id: userId, revoked_at: null } });
const actorOf = (u) => audit.actorOf(u);

async function fail(user, req, context) {
  await audit.record({ actor: actorOf(user), action: "platform.webauthn.failed", target: { type: "User", id: user.id }, details: { context }, req });
  const { lockedNow } = await mfa.noteFailure(user.id);
  if (lockedNow) await audit.record({ actor: actorOf(user), action: "platform.codes.locked", target: { type: "User", id: user.id }, details: { minutes: mfa.LOCK_MINUTES }, req });
  throw FAILED();
}

// ── Registration (signed in, step-up checked by the route) ──
export async function registrationOptions(platform) {
  const user = platform.user;
  const existing = await active(user.id);
  if (existing.length >= 10) throw new AppError("You can register up to 10 security keys. Remove one first.", 409, "WEBAUTHN_LIMIT");
  const options = await generateRegistrationOptions({
    rpName: rp().rpName,
    rpID: rp().rpId,
    userName: user.email || `account-${user.user_ref ?? user.id}`,
    userDisplayName: user.name,
    userID: new TextEncoder().encode(`isokohub-platform-${user.id}`),
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({ id: c.credential_id, transports: c.transports })),
    authenticatorSelection: { residentKey: "discouraged", userVerification: "preferred" },
  });
  await storeChallenge(user.id, options.challenge);
  return { options };
}

export async function register(platform, input = {}, req = null) {
  const user = platform.user;
  const name = cleanText(input.name, { field: "Key name", max: 60, optional: true }) || "Security key";
  const challenge = await claimChallenge(user.id);
  if (!challenge) throw new AppError("The registration took too long. Start again.", 400, "WEBAUTHN_CHALLENGE_EXPIRED");
  let v;
  try {
    v = await verifyRegistrationResponse({ response: input.response, expectedChallenge: challenge, expectedOrigin: rp().origins, expectedRPID: rp().rpId, requireUserVerification: false });
  } catch {
    v = null;
  }
  if (!v?.verified || !v.registrationInfo) return fail(user, req, "register");
  const c = v.registrationInfo.credential;
  if (await prisma.webAuthnCredential.findUnique({ where: { credential_id: c.id } })) throw new AppError("This security key is already registered.", 409, "WEBAUTHN_DUPLICATE");
  const saved = await prisma.$transaction(async (tx) => {
    const saved = await tx.webAuthnCredential.create({ data: { user_id: user.id, credential_id: c.id, public_key: Buffer.from(c.publicKey), counter: BigInt(c.counter || 0), transports: c.transports || input.response?.response?.transports || [], name } });
    await audit.record({ actor: actorOf(platform), action: "platform.webauthn.registered", target: { type: "User", id: user.id }, details: { key_id: saved.id, name }, req }, tx);
    return saved;
  });
  return { key: { id: saved.id, name: saved.name, createdAt: saved.created_at } };
}

export async function list(platform) {
  const rows = await prisma.webAuthnCredential.findMany({ where: { user_id: platform.id }, orderBy: { id: "asc" } });
  return { keys: rows.map((k) => ({ id: k.id, name: k.name, createdAt: k.created_at, lastUsedAt: k.last_used_at, revokedAt: k.revoked_at, transports: k.transports })) };
}

export async function revoke(platform, rawId, req = null) {
  const id = parseId(rawId, "Security key");
  const { count } = await prisma.webAuthnCredential.updateMany({ where: { id, user_id: platform.id, revoked_at: null }, data: { revoked_at: new Date() } });
  if (count !== 1) throw NOT_FOUND("Security key");
  await audit.record({ actor: actorOf(platform), action: "platform.webauthn.revoked", target: { type: "User", id: platform.id }, details: { key_id: id }, req });
  return list(platform);
}

// ── Authentication (sign-in second factor, or step-up) ──
export async function authenticationOptions(user) {
  await mfa.assertNotLocked(user.id);
  const keys = await active(user.id);
  if (!keys.length) throw new AppError("No security key is registered for this account. Use your authenticator code.", 400, "WEBAUTHN_NONE");
  const options = await generateAuthenticationOptions({ rpID: rp().rpId, allowCredentials: keys.map((k) => ({ id: k.credential_id, transports: k.transports })), userVerification: "preferred" });
  await storeChallenge(user.id, options.challenge);
  return { options };
}

/** Verifies an assertion for `user`. Throws (and counts a failure) unless it is valid. */
export async function verifyAssertion(user, response, req, context) {
  await mfa.assertNotLocked(user.id);
  const challenge = await claimChallenge(user.id);
  if (!challenge) throw new AppError("This security-key prompt expired. Try again.", 400, "WEBAUTHN_CHALLENGE_EXPIRED");
  const key = response?.id ? await prisma.webAuthnCredential.findUnique({ where: { credential_id: String(response.id) } }) : null;
  if (!key || key.user_id !== user.id || key.revoked_at) return fail(user, req, context);
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp().origins,
      expectedRPID: rp().rpId,
      credential: { id: key.credential_id, publicKey: new Uint8Array(key.public_key), counter: Number(key.counter), transports: key.transports },
      requireUserVerification: false,
    });
  } catch {
    v = null;
  }
  if (!v?.verified) return fail(user, req, context);
  const next = BigInt(v.authenticationInfo.newCounter || 0);
  // Counter must move forward when the key keeps one (0 = key doesn't use a counter).
  const { count } = await prisma.webAuthnCredential.updateMany({ where: { id: key.id, counter: next > 0n ? { lt: next } : undefined, revoked_at: null }, data: { counter: next, last_used_at: new Date() } });
  if (count !== 1) return fail(user, req, `${context}_counter`);
  await mfa.clearFailures(user.id);
  return key;
}
