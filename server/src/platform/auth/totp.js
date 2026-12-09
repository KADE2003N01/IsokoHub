// Time-based one-time passwords (RFC 6238: HMAC-SHA1, 6 digits, 30-second steps), the
// standard used by Google Authenticator, Microsoft Authenticator, 1Password, Authy etc.
// Built on node:crypto only. Secrets are stored encrypted (AES-256-GCM) with a key derived
// from PLATFORM_SECRET_KEY, never in plain text.
import crypto from "node:crypto";
import { config } from "../../config/env.js";

const STEP_SECONDS = 30;
const DIGITS = 6;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

// ── Base32 (RFC 4648, no padding), the format authenticator apps expect ──
export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error("Invalid base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The code for one 30-second step. `secret` is a Buffer. `digits` is 6 except in RFC tests. */
export function codeAt(secret, step, digits = DIGITS) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP_SECONDS);

/**
 * Checks a 6-digit code against the secret, allowing one step of clock drift either way.
 * Returns the matched step number (used to refuse replays), or null.
 */
export function verifyCode(secret, code, now = Date.now()) {
  const clean = String(code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(clean)) return null;
  const step = currentStep(now);
  for (const s of [step - 1, step, step + 1]) {
    const expected = codeAt(secret, s);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(clean))) return s;
  }
  return null;
}

export function newSecret() {
  return crypto.randomBytes(20); // 160 bits, as RFC 4226 recommends
}

export const ISSUER = "IsokoHub";

/**
 * Key URI for authenticator apps (Google Authenticator "Key Uri Format"):
 *   otpauth://totp/IsokoHub:Platform%20Owner?secret=...&issuer=IsokoHub&algorithm=SHA1&digits=6&period=30
 * The label names the role, not the email, so a lost phone doesn't reveal the address.
 * Issuer and account are encoded separately around a literal ":", which every major app reads.
 * SHA1 / 6 digits / 30 s is the configuration all standard apps support.
 */
export function otpauthUrl(secret, accountLabel) {
  const label = `${encodeURIComponent(ISSUER)}:${encodeURIComponent(accountLabel)}`;
  const params = new URLSearchParams({ secret: base32Encode(secret), issuer: ISSUER, algorithm: "SHA1", digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${params}`;
}

// ── Encryption at rest ──
export function key(purpose) {
  if (!config.platform.secretKey) throw new Error("PLATFORM_SECRET_KEY is not set");
  return crypto.createHash("sha256").update(`isokohub:${purpose}:${config.platform.secretKey}`).digest();
}

/** "v1.<iv>.<tag>.<ciphertext>" (base64url). */
export function encryptSecret(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key("totp"), iv);
  const ct = Buffer.concat([cipher.update(secret), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), ct].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

export function decryptSecret(stored) {
  const [v, iv, tag, ct] = String(stored || "").split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Unreadable two-factor secret");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key("totp"), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]);
}

// ── Recovery codes ──
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/o, 1/l/i

/** Ten codes like "k7m2p-x9qrt" (50 bits each). */
export function newRecoveryCodes(count = 10) {
  return Array.from({ length: count }, () => {
    const chars = Array.from(crypto.randomBytes(10), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
}

export function normaliseRecoveryCode(code) {
  return String(code || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Keyed hash; only this is stored. */
export function hashRecoveryCode(userId, code) {
  return crypto.createHmac("sha256", key("recovery")).update(`${userId}:${normaliseRecoveryCode(code)}`).digest("hex");
}
