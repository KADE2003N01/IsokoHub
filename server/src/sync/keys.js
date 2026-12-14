// Synchronization keys (D-5, D-8, D-9 as recorded in validation report §F.3).
//
// Each environment generates its OWN key pairs; private keys never leave it:
//   SELF SIGNING (Ed25519)  signs this environment's packages, requests and receipts
//   SELF SEALING (X25519)   offline only: Production seals full/incremental packages to it
// The peer's PUBLIC keys are installed explicitly (PEER rows), after the Owner compares the
// fingerprint shown on both machines. Private keys are stored encrypted with a key derived
// from this environment's PLATFORM_SECRET_KEY (purpose "sync-keys"), so a database backup
// never contains a usable private key on its own. Revoking a key stops it being trusted
// immediately; packages it signed are refused from then on.
import crypto from "node:crypto";
import prisma from "../utils/prisma.js";
import * as audit from "../platform/audit.js";
import { authorize, auditActor, auditDetails, parseReason, CONFLICT, NOT_FOUND } from "../platform/actors.js";
import { key as derivedKey } from "../platform/auth/totp.js";
import { AppError } from "../utils/errors.js";
import { generateKeyPair, fingerprintOf, publicKeyFromRaw, privateKeyFromDer, openSealed } from "./crypto.js";
import { requireSyncRole, syncRole } from "./environment.js";

function encryptPrivateKey(der) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", derivedKey("sync-keys"), iv);
  const ct = Buffer.concat([cipher.update(der), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), ct].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

function decryptPrivateKey(stored) {
  const [v, iv, tag, ct] = String(stored || "").split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new AppError("A stored sync private key is unreadable.", 500, "SYNC_KEY_UNREADABLE");
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", derivedKey("sync-keys"), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return privateKeyFromDer(Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]));
  } catch {
    throw new AppError("A stored sync private key cannot be decrypted with this environment's PLATFORM_SECRET_KEY.", 500, "SYNC_KEY_UNREADABLE");
  }
}

const shape = (k) => ({ id: k.id, ownership: k.ownership, environment: k.environment, purpose: k.purpose, algorithm: k.algorithm, fingerprint: k.fingerprint, publicKey: k.public_key, status: k.status, label: k.label, createdAt: k.created_at, retiredAt: k.retired_at, revokedAt: k.revoked_at, revokedReason: k.revoked_reason });

export async function list(actor) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  const role = syncRole();
  const keys = await prisma.syncKey.findMany({ orderBy: [{ status: "asc" }, { created_at: "desc" }] });
  return { syncRole: role, keys: keys.map(shape) };
}

/** Generates this environment's key for `purpose`; an existing active key is retired (rotation). */
export async function generate(actor, { purpose, reason: rawReason }, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  const role = requireSyncRole("ANY");
  const reason = parseReason(rawReason);
  if (!["SIGNING", "SEALING"].includes(purpose)) throw new AppError("Choose --purpose SIGNING or SEALING.", 400, "VALIDATION");
  if (purpose === "SEALING" && role !== "OFFLINE") throw new AppError("Only the offline workspace needs a sealing key (Production seals packages to it).", 409, "SYNC_WRONG_ENVIRONMENT");
  const algorithm = purpose === "SIGNING" ? "ed25519" : "x25519";
  const pair = generateKeyPair(algorithm);
  return prisma.$transaction(async (tx) => {
    const previous = await tx.syncKey.findFirst({ where: { ownership: "SELF", environment: role, purpose, status: "ACTIVE" } });
    if (previous) await tx.syncKey.update({ where: { id: previous.id }, data: { status: "RETIRED", retired_at: new Date() } });
    const created = await tx.syncKey.create({ data: { ownership: "SELF", environment: role, purpose, algorithm, public_key: pair.publicKey, private_key_enc: encryptPrivateKey(pair.privateKeyDer), fingerprint: pair.fingerprint, label: `${role} ${purpose.toLowerCase()} key` } });
    await audit.record({ actor: auditActor(actor), action: "sync.key.generated", target: { type: "SyncKey", id: created.id }, reason, details: auditDetails(actor, { purpose, algorithm, fingerprint: pair.fingerprint, retired_fingerprint: previous?.fingerprint ?? null }), req }, tx);
    return { key: shape(created), retired: previous ? shape(previous) : null, next: `Give the public key and fingerprint to the ${role === "OFFLINE" ? "Production" : "offline"} Owner, who installs it with sync:key:install after comparing the fingerprint with you.` };
  });
}

/** Installs the peer environment's public key, after the Owner has compared its fingerprint. */
export async function installPeer(actor, { environment, purpose, publicKey, fingerprint, reason: rawReason }, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  const role = requireSyncRole("ANY");
  const reason = parseReason(rawReason);
  const peer = role === "OFFLINE" ? "PRODUCTION" : "OFFLINE";
  if (environment !== peer) throw new AppError(`This environment trusts ${peer} keys only.`, 400, "VALIDATION");
  if (!["SIGNING", "SEALING"].includes(purpose)) throw new AppError("Choose SIGNING or SEALING.", 400, "VALIDATION");
  if (purpose === "SEALING" && peer !== "OFFLINE") throw new AppError("Only an offline sealing key can be installed (on Production).", 400, "VALIDATION");
  const algorithm = purpose === "SIGNING" ? "ed25519" : "x25519";
  let raw;
  try { raw = Buffer.from(String(publicKey || "").trim(), "base64url"); publicKeyFromRaw(raw, algorithm); }
  catch { throw new AppError("The public key is not a valid base64url 32-byte key.", 400, "VALIDATION"); }
  const actual = fingerprintOf(raw);
  if (String(fingerprint || "").trim().toLowerCase() !== actual) throw new AppError("The fingerprint you typed does not match this public key. Compare it again with the other machine. Nothing was installed.", 400, "FINGERPRINT_MISMATCH");
  if (await prisma.syncKey.findUnique({ where: { fingerprint: actual } })) throw CONFLICT("This key is already known here (installed, retired or revoked).");
  return prisma.$transaction(async (tx) => {
    const previous = await tx.syncKey.findFirst({ where: { ownership: "PEER", environment: peer, purpose, status: "ACTIVE" } });
    if (previous) await tx.syncKey.update({ where: { id: previous.id }, data: { status: "RETIRED", retired_at: new Date() } });
    const created = await tx.syncKey.create({ data: { ownership: "PEER", environment: peer, purpose, algorithm, public_key: raw.toString("base64url"), fingerprint: actual, label: `${peer} ${purpose.toLowerCase()} key (peer)` } });
    await audit.record({ actor: auditActor(actor), action: "sync.key.installed", target: { type: "SyncKey", id: created.id }, reason, details: auditDetails(actor, { environment: peer, purpose, fingerprint: actual, retired_fingerprint: previous?.fingerprint ?? null }), req }, tx);
    return { key: shape(created), retired: previous ? shape(previous) : null };
  });
}

/** Compromise or loss response: the key stops being trusted (or used) at once. */
export async function revoke(actor, { id: rawId, reason: rawReason }, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("ANY");
  const reason = parseReason(rawReason);
  const id = Number(rawId);
  const k = Number.isSafeInteger(id) ? await prisma.syncKey.findUnique({ where: { id } }) : null;
  if (!k) throw NOT_FOUND("Sync key");
  if (k.status === "REVOKED") throw CONFLICT("This key is already revoked.");
  return prisma.$transaction(async (tx) => {
    const updated = await tx.syncKey.update({ where: { id }, data: { status: "REVOKED", revoked_at: new Date(), revoked_reason: reason } });
    await audit.record({ actor: auditActor(actor), action: "sync.key.revoked", target: { type: "SyncKey", id }, reason, details: auditDetails(actor, { fingerprint: k.fingerprint, ownership: k.ownership, purpose: k.purpose }), req }, tx);
    return { key: shape(updated), next: k.ownership === "SELF" ? "Generate a replacement with sync:key:generate and install its public key on the other side." : "Packages signed by this key are now refused. Install the replacement key with sync:key:install." };
  });
}

// ── Used by the engine (no actor: callers have already authorized) ──

export async function activeSelfSigner(db = prisma) {
  const role = requireSyncRole("ANY");
  const k = await db.syncKey.findFirst({ where: { ownership: "SELF", environment: role, purpose: "SIGNING", status: "ACTIVE" } });
  if (!k) throw new AppError("This environment has no active signing key. Create one with sync:key:generate --purpose SIGNING.", 409, "SYNC_NO_SIGNING_KEY");
  return { fingerprint: k.fingerprint, privateKey: decryptPrivateKey(k.private_key_enc) };
}

/** Map<fingerprint, publicKeyObject> of the peer's ACTIVE signing keys. */
export async function trustedPeerSigners(db = prisma) {
  const role = requireSyncRole("ANY");
  const peer = role === "OFFLINE" ? "PRODUCTION" : "OFFLINE";
  const rows = await db.syncKey.findMany({ where: { ownership: "PEER", environment: peer, purpose: "SIGNING", status: "ACTIVE" } });
  return new Map(rows.map((k) => [k.fingerprint, publicKeyFromRaw(k.public_key, "ed25519")]));
}

/** Production: the offline sealing key packages must be sealed to (D-8 c). */
export async function peerSealingKey(db = prisma) {
  const k = await db.syncKey.findFirst({ where: { ownership: "PEER", environment: "OFFLINE", purpose: "SEALING", status: "ACTIVE" } });
  if (!k) throw new AppError("No offline sealing key is installed. Production → Offline packages carry customer data and must be sealed: install the offline sealing key with sync:key:install.", 409, "SYNC_NO_SEALING_KEY");
  return { fingerprint: k.fingerprint, publicKey: k.public_key };
}

/** Offline: opens packages sealed to any of this environment's non-revoked sealing keys. */
export async function sealedOpener(db = prisma) {
  const rows = await db.syncKey.findMany({ where: { ownership: "SELF", purpose: "SEALING", status: { in: ["ACTIVE", "RETIRED"] } } });
  const byFp = new Map(rows.map((k) => [k.fingerprint, k]));
  return ({ envelope, ciphertext, fingerprint }) => {
    const k = byFp.get(fingerprint);
    if (!k) throw new Error("Sealed to an unknown key");
    return openSealed(envelope, ciphertext, decryptPrivateKey(k.private_key_enc), k.public_key);
  };
}

/** Map<fingerprint, publicKeyObject> of this environment's own signing keys (to verify a copy we wrote). */
export async function ownSigners(db = prisma) {
  const role = requireSyncRole("ANY");
  const rows = await db.syncKey.findMany({ where: { ownership: "SELF", environment: role, purpose: "SIGNING", status: { in: ["ACTIVE", "RETIRED"] } } });
  return new Map(rows.map((k) => [k.fingerprint, publicKeyFromRaw(k.public_key, "ed25519")]));
}
