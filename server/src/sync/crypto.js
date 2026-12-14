// Cryptography for synchronization packages, using only node:crypto (no new dependency).
//   Signatures: pure Ed25519 over the exact manifest bytes (§G.1). Not pre-hashed.
//   Fingerprint: SHA-256 hex of the raw 32-byte public key (§G.10).
//   Sealing (D-8 c): X25519 ECDH with an ephemeral key + HKDF-SHA-256 + AES-256-GCM.
//   Keys at rest are handled by keys.js (this module never reads configuration).
import crypto from "node:crypto";

export const sha256Hex = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

const CURVES = { ed25519: "Ed25519", x25519: "X25519" };

export function rawPublicKey(publicKeyObject) {
  return Buffer.from(publicKeyObject.export({ format: "jwk" }).x, "base64url");
}

export function publicKeyFromRaw(raw, algorithm) {
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), "base64url");
  if (bytes.length !== 32) throw new Error("A public key must be 32 bytes");
  return crypto.createPublicKey({ key: { kty: "OKP", crv: CURVES[algorithm], x: bytes.toString("base64url") }, format: "jwk" });
}

export const fingerprintOf = (rawPublic) => sha256Hex(Buffer.isBuffer(rawPublic) ? rawPublic : Buffer.from(String(rawPublic), "base64url"));

/** A new key pair: { publicKey (base64url raw), privateKeyDer (Buffer, pkcs8), fingerprint }. */
export function privateKeyFromDer(der) {
  return crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}

export function generateKeyPair(algorithm) {
  if (!CURVES[algorithm]) throw new Error("Unsupported algorithm");
  const { publicKey, privateKey } = crypto.generateKeyPairSync(algorithm);
  const raw = rawPublicKey(publicKey);
  return { publicKey: raw.toString("base64url"), privateKeyDer: privateKey.export({ format: "der", type: "pkcs8" }), fingerprint: fingerprintOf(raw) };
}

export function signBytes(bytes, privateKeyObject) {
  return crypto.sign(null, bytes, privateKeyObject).toString("base64url");
}

export function verifyBytes(bytes, signatureB64, publicKeyObject) {
  let sig;
  try { sig = Buffer.from(String(signatureB64).trim(), "base64url"); } catch { return false; }
  if (sig.length !== 64) return false;
  try { return crypto.verify(null, bytes, publicKeyObject, sig); } catch { return false; }
}

const SEAL_INFO = Buffer.from("isokohub-sync-seal-v1");

function sealKey(shared, epkRaw, recipientRaw) {
  return Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.concat([epkRaw, recipientRaw]), SEAL_INFO, 32));
}

/** Encrypts `plaintext` to the recipient's X25519 public key. Returns { envelope, ciphertext }. */
export function seal(plaintext, recipientRawPublic) {
  const recipientRaw = Buffer.from(recipientRawPublic, "base64url");
  const recipient = publicKeyFromRaw(recipientRaw, "x25519");
  const eph = crypto.generateKeyPairSync("x25519");
  const epkRaw = rawPublicKey(eph.publicKey);
  const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: recipient });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", sealKey(shared, epkRaw, recipientRaw), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    envelope: { v: 1, alg: "X25519-HKDF-SHA256-AES256GCM", epk: epkRaw.toString("base64url"), iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), recipient_fingerprint: fingerprintOf(recipientRaw) },
    ciphertext,
  };
}

/** Decrypts a sealed payload with this environment's X25519 private key. Throws on any tampering. */
export function openSealed(envelope, ciphertext, recipientPrivateKey, recipientRawPublic) {
  if (envelope?.v !== 1 || envelope.alg !== "X25519-HKDF-SHA256-AES256GCM") throw new Error("Unsupported seal format");
  const recipientRaw = Buffer.from(recipientRawPublic, "base64url");
  const epkRaw = Buffer.from(envelope.epk, "base64url");
  const shared = crypto.diffieHellman({ privateKey: recipientPrivateKey, publicKey: publicKeyFromRaw(epkRaw, "x25519") });
  const decipher = crypto.createDecipheriv("aes-256-gcm", sealKey(shared, epkRaw, recipientRaw), Buffer.from(envelope.iv, "base64url"));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64url"));
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
