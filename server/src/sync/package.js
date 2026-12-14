// Package format and verification (validation report §G.1, Correction 9, D-8).
//
//   <dir>/manifest.json   canonical bytes (signed)
//   <dir>/manifest.sig    base64url Ed25519 signature over the exact manifest bytes
//   <dir>/payload.json    canonical bytes                       (unsealed packages)
//   <dir>/payload.sealed  + <dir>/seal.json                     (sealed packages, D-8 c)
//   <dir>/files/<sha256>  raw bytes of each files[] entry (public marketplace images only)
//
// The manifest carries payload_hash = SHA-256 of the PLAINTEXT canonical payload bytes, so a
// sealed package is checked for integrity after decryption, and the signature covers both.
import fs from "node:fs";
import path from "node:path";
import { canonicalBytes } from "./canonical.js";
import { sha256Hex, signBytes, verifyBytes, seal, openSealed } from "./crypto.js";

export const SCHEMA_VERSION = 1;
export const SUPPORTED_SCHEMA_VERSIONS = new Set([1]);

export class PackageVerificationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.statusCode = 422;
  }
}
const fail = (code, message) => { throw new PackageVerificationError(code, message); };

// Correction 9: only public marketplace images directly attached to submitted entities. Stored
// names follow middleware/upload.js (<ms>-<12 hex>.<ext>); private documents (32 hex + .pdf)
// and anything with a path never match.
const ELIGIBLE_NAME = /^\d{10,16}-[a-f0-9]{12}\.(jpg|png|webp)$/;
const ELIGIBLE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const ELIGIBLE_FIELDS = new Set(["image_url", "cover_url"]);
export function fileEligible(entry) {
  return ELIGIBLE_NAME.test(String(entry?.stored_name || "")) && ELIGIBLE_MIME.has(entry?.mime_type) && ELIGIBLE_FIELDS.has(entry?.field);
}

/**
 * Writes a signed (and optionally sealed) package directory. `files` entries carry `sourcePath`
 * (not written to the manifest). Returns { manifest, manifestBytes, payloadHash }.
 */
export function writePackage(dir, { manifest, payload, files = [], signingKey, sealTo = null }) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) fail("PACKAGE_DIR_NOT_EMPTY", "The package folder already exists and is not empty.");
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  const payloadBytes = canonicalBytes(payload);
  const fileEntries = [];
  for (const f of files) {
    const bytes = fs.readFileSync(f.sourcePath);
    const entry = { stored_name: f.stored_name, original_name: f.original_name ?? f.stored_name, mime_type: f.mime_type, size_bytes: bytes.length, sha256: sha256Hex(bytes), entity_ref: f.entity_ref, field: f.field, ...(f.entity_type ? { entity_type: f.entity_type } : {}), ...(f.original_url ? { original_url: f.original_url } : {}) };
    if (!fileEligible(entry)) fail("FILE_NOT_ELIGIBLE", `File ${entry.stored_name} is not eligible for a package.`);
    fs.writeFileSync(path.join(dir, "files", entry.sha256), bytes);
    fileEntries.push(entry);
  }
  const full = { ...manifest, payload_hash: sha256Hex(payloadBytes), files: fileEntries, sealed: Boolean(sealTo), seal_recipient_fingerprint: sealTo?.fingerprint ?? null };
  const manifestBytes = canonicalBytes(full);
  fs.writeFileSync(path.join(dir, "manifest.json"), manifestBytes);
  fs.writeFileSync(path.join(dir, "manifest.sig"), signBytes(manifestBytes, signingKey));
  if (sealTo) {
    const { envelope, ciphertext } = seal(payloadBytes, sealTo.publicKey);
    fs.writeFileSync(path.join(dir, "payload.sealed"), ciphertext);
    fs.writeFileSync(path.join(dir, "seal.json"), canonicalBytes(envelope));
  } else {
    fs.writeFileSync(path.join(dir, "payload.json"), payloadBytes);
  }
  return { manifest: full, manifestBytes, payloadHash: full.payload_hash };
}

function readRequired(dir, name) {
  const p = path.join(dir, name);
  if (!fs.existsSync(p)) fail("PACKAGE_INCOMPLETE", `The package is missing ${name}.`);
  return fs.readFileSync(p);
}

/** Reads the manifest without trusting it (for previews and idempotency lookups). */
export function peekManifest(dir) {
  try { return JSON.parse(readRequired(dir, "manifest.json").toString("utf8")); }
  catch (e) { if (e instanceof PackageVerificationError) throw e; fail("MANIFEST_UNREADABLE", "manifest.json is not valid JSON."); }
}

/**
 * Verifies a package in the §G.1 order. Any failure throws and nothing is applied.
 *   trustedKeys: Map<fingerprint, publicKeyObject> of ACTIVE peer signing keys
 *   expected:    { direction, packageTypes:Set }
 *   opener:      ({ envelope, ciphertext, fingerprint }) => plaintext Buffer   (sealed packages)
 * Returns { manifest, payload, payloadBytes, files: [{ ...entry, path }] }.
 */
export function verifyPackage(dir, { trustedKeys, expected, opener }) {
  const manifestBytes = readRequired(dir, "manifest.json");
  const sig = readRequired(dir, "manifest.sig").toString("utf8");
  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString("utf8")); } catch { fail("MANIFEST_UNREADABLE", "manifest.json is not valid JSON."); }
  if (!Buffer.from(canonicalBytes(manifest)).equals(manifestBytes)) fail("MANIFEST_NOT_CANONICAL", "manifest.json is not in canonical form.");
  // 1–2. Signature by a trusted, active key whose fingerprint the manifest names.
  const key = trustedKeys.get(manifest.signing_key_fingerprint);
  if (!key) fail("UNTRUSTED_SIGNING_KEY", "The package is signed by a key this environment does not trust (unknown, retired or revoked fingerprint).");
  if (!verifyBytes(manifestBytes, sig, key)) fail("BAD_SIGNATURE", "The package signature is not valid. The package may have been altered.");
  if (expected?.direction && manifest.direction !== expected.direction) fail("WRONG_DIRECTION", `This package travels ${manifest.direction}; expected ${expected.direction}.`);
  if (expected?.packageTypes && !expected.packageTypes.has(manifest.package_type)) fail("WRONG_PACKAGE_TYPE", `Unexpected package type ${manifest.package_type}.`);
  // 3. Payload (decrypt first when sealed), then its hash.
  let payloadBytes;
  if (manifest.sealed) {
    if (!opener) fail("SEALED_NOT_SUPPORTED", "This package is sealed and no decryption key is available.");
    let envelope;
    try { envelope = JSON.parse(readRequired(dir, "seal.json").toString("utf8")); } catch (e) { if (e instanceof PackageVerificationError) throw e; fail("SEAL_UNREADABLE", "seal.json is unreadable."); }
    if (envelope.recipient_fingerprint !== manifest.seal_recipient_fingerprint) fail("SEAL_MISMATCH", "The seal does not match the manifest.");
    try { payloadBytes = opener({ envelope, ciphertext: readRequired(dir, "payload.sealed"), fingerprint: envelope.recipient_fingerprint }); }
    catch (e) { if (e instanceof PackageVerificationError) throw e; fail("UNSEAL_FAILED", "The package could not be decrypted with this environment's key."); }
  } else {
    payloadBytes = readRequired(dir, "payload.json");
  }
  if (sha256Hex(payloadBytes) !== manifest.payload_hash) fail("PAYLOAD_HASH_MISMATCH", "The payload does not match the manifest hash. The package may have been altered.");
  // 4–5. Files: exact set, sizes, hashes, eligibility.
  const declared = Array.isArray(manifest.files) ? manifest.files : [];
  const present = fs.existsSync(path.join(dir, "files")) ? fs.readdirSync(path.join(dir, "files")) : [];
  const declaredNames = new Set(declared.map((f) => f.sha256));
  for (const name of present) if (!declaredNames.has(name)) fail("UNDECLARED_FILE", "The package contains a file the manifest does not list.");
  const files = [];
  for (const entry of declared) {
    if (!/^[a-f0-9]{64}$/.test(String(entry.sha256))) fail("FILE_ENTRY_INVALID", "A file entry has an invalid hash.");
    const p = path.join(dir, "files", entry.sha256);
    if (!fs.existsSync(p)) fail("FILE_MISSING", `File ${entry.stored_name} is missing from the package.`);
    const bytes = fs.readFileSync(p);
    if (bytes.length !== entry.size_bytes || sha256Hex(bytes) !== entry.sha256) fail("FILE_HASH_MISMATCH", `File ${entry.stored_name} does not match its manifest entry.`);
    if (!fileEligible(entry)) fail("FILE_NOT_ELIGIBLE", `File ${entry.stored_name} is not eligible for synchronization.`);
    files.push({ ...entry, path: p });
  }
  // 6. Schema version.
  if (!SUPPORTED_SCHEMA_VERSIONS.has(manifest.schema_version)) fail("UNSUPPORTED_SCHEMA_VERSION", `Schema version ${manifest.schema_version} is not supported.`);
  let payload;
  try { payload = JSON.parse(payloadBytes.toString("utf8")); } catch { fail("PAYLOAD_UNREADABLE", "The payload is not valid JSON."); }
  return { manifest, payload, payloadBytes, files };
}

export { openSealed };
