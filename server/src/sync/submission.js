// Offline -> Production submissions (validation report §B.4, §B.5, §G.5, §G.7, §G.8;
// Corrections 7, 8, 9, 10; D-4 a, D-12 b). Owner-only on both sides.
//
// Offline:     assemble -> (export) -> transfer   ...   confirm <receipt>      (abandon, requeue)
// Production:  receive <package>  -> review -> apply  (writes a signed result receipt)
//
// Production never trusts offline authority: the submitter recorded in the manifest is
// attribution only. Every entry is re-validated against Production's own rules and applied by
// the Production Owner (current authenticator code), each change audited with BOTH the
// Production actor (authority) and the original offline actor (attribution, §G.7).
import fs from "node:fs";
import path from "node:path";
import prisma from "../utils/prisma.js";
import * as audit from "../platform/audit.js";
import { authorize, auditActor, auditDetails, parseReason, CONFLICT, NOT_FOUND } from "../platform/actors.js";
import { AppError } from "../utils/errors.js";
import { UPLOAD_DIR } from "../middleware/upload.js";
import { canonicalBytes } from "./canonical.js";
import { sha256Hex } from "./crypto.js";
import { SUBMIT_ORDER, checkSubmitEntry, PolicyError } from "./entities.js";
import { requireSyncRole, packagesDir, receiptsDir, inboxDir } from "./environment.js";
import { activeSelfSigner, trustedPeerSigners, ownSigners } from "./keys.js";
import { writePackage, verifyPackage, peekManifest, fileEligible, PackageVerificationError, SCHEMA_VERSION } from "./package.js";
import { newManifestId } from "./extract.js";
import { finishRun, startRun, processInstanceId } from "./runs.js";
import { assertCapacity } from "../operations/storage.js";
import { routineReason } from "../platform/reasons.js";

const MAX_RETRIES = 5;
const pkgShape = (p) => p && ({ manifestId: p.manifest_id, type: p.package_type, direction: p.direction, environment: p.environment_id, status: p.status, entityCount: p.entity_count, payloadHash: p.payload_hash, signedBy: p.signing_key_fingerprint, submittedBy: p.origin_actor_label, assembledAt: p.assembled_at, exportedAt: p.exported_at, transferredAt: p.transferred_at, receivedAt: p.received_at, validatedAt: p.validated_at, acceptedAt: p.accepted_at, rejectedAt: p.rejected_at, abandonedAt: p.abandoned_at, importedAt: p.imported_at, confirmedAt: p.confirmed_at, rejectionReason: p.rejection_reason, path: p.package_path, sealed: p.sealed });

async function packageOr404(manifestId) {
  const p = manifestId ? await prisma.syncPackage.findUnique({ where: { manifest_id: String(manifestId) } }) : null;
  if (!p) throw NOT_FOUND("Package");
  return p;
}

// ═════════════════════════════ OFFLINE ═════════════════════════════

/** What `assemble` would package, without changing anything. */
export async function assemblePreview(actor) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  requireSyncRole("OFFLINE");
  const pending = await prisma.syncOutbox.findMany({ where: { status: "PENDING" }, orderBy: { id: "asc" } });
  const byType = {};
  for (const e of pending) byType[`${e.entity_type} ${e.operation}`] = (byType[`${e.entity_type} ${e.operation}`] || 0) + 1;
  return { pendingEntries: pending.length, byType, entries: pending.slice(0, 50).map((e) => ({ id: e.id, entityType: e.entity_type, operation: e.operation, syncRef: e.sync_ref, capturedAt: e.captured_at, actor: e.actor_label || e.actor_role })) };
}

/** The Production updated_at last confirmed for this sync_ref (stale-update base, Correction 7). */
async function lastAcceptedBase(syncRef) {
  const last = await prisma.syncOutbox.findFirst({ where: { sync_ref: syncRef, status: "ACCEPTED" }, orderBy: { resolved_at: "desc" }, select: { manifest_id: true } });
  if (!last?.manifest_id) return null;
  const pkg = await prisma.syncPackage.findUnique({ where: { manifest_id: last.manifest_id }, select: { result_receipt: true } });
  const entry = pkg?.result_receipt?.entries?.find((e) => e.sync_ref === syncRef && e.outcome === "ACCEPTED");
  return entry?.production_updated_at ?? null;
}

function localUploadFile(url) {
  const m = /^\/uploads\/([^/?#]+)$/.exec(String(url || ""));
  if (!m) return null;
  const p = path.join(UPLOAD_DIR, m[1]);
  return fs.existsSync(p) ? { stored_name: m[1], sourcePath: p } : null;
}
const MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

export async function assemble(actor, { reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = parseReason(rawReason);
  const pending = await prisma.syncOutbox.findMany({ where: { status: "PENDING" }, orderBy: { id: "asc" } });
  if (!pending.length) throw CONFLICT("There are no pending local changes to package.");
  await assertCapacity("SYNC_PACKAGES", 0);
  const signer = await activeSelfSigner();
  const manifestId = newManifestId("SUB");
  const entries = [];
  const files = [];
  for (const e of pending) {
    entries.push({ outbox_entry_id: e.id, entity_type: e.entity_type, sync_ref: e.sync_ref, operation: e.operation, captured_at: e.captured_at.toISOString(), entity_updated_at: e.entity_updated_at ? e.entity_updated_at.toISOString() : null, base_production_updated_at: e.operation === "INSERT" ? null : await lastAcceptedBase(e.sync_ref), origin: { environment: "OFFLINE", actor_role: e.actor_role, actor_label: e.actor_label ?? null }, payload: e.payload ?? null });
    // Correction 9: only public images directly attached to the submitted entity.
    for (const field of ["image_url", "cover_url"]) {
      const f = e.payload ? localUploadFile(e.payload[field]) : null;
      if (!f) continue;
      const entry = { ...f, original_name: f.stored_name, mime_type: MIME[f.stored_name.split(".").pop()], entity_ref: e.sync_ref, field };
      if (fileEligible(entry) && !files.some((x) => x.stored_name === entry.stored_name)) files.push(entry);
    }
  }
  const dir = path.join(packagesDir(), manifestId);
  const written = writePackage(dir, {
    manifest: { manifest_id: manifestId, created_at: new Date().toISOString(), environment_id: "OFFLINE", entity_count: entries.length, schema_version: SCHEMA_VERSION, package_type: "SUBMISSION", direction: "OFFLINE_TO_PRODUCTION", signing_key_fingerprint: signer.fingerprint, submitted_by: { actor_role: auditActor(actor).role, actor_label: actor.label }, snapshot_at: null },
    payload: { entries }, files, signingKey: signer.privateKey,
  });
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.syncOutbox.updateMany({ where: { id: { in: pending.map((e) => e.id) }, status: "PENDING" }, data: { status: "PACKAGED", manifest_id: manifestId } });
    if (count !== pending.length) throw CONFLICT("The outbox changed while the package was being assembled. Nothing was packaged; try again.");
    const row = await tx.syncPackage.create({ data: { manifest_id: manifestId, environment_id: "OFFLINE", package_type: "SUBMISSION", direction: "OFFLINE_TO_PRODUCTION", status: "ASSEMBLED", payload_hash: written.payloadHash, entity_count: entries.length, signing_key_fingerprint: signer.fingerprint, origin_actor_label: actor.label, submitted_by_id: auditActor(actor).id, package_path: dir } });
    await audit.record({ actor: auditActor(actor), action: "sync.package.assembled", target: { type: "SyncPackage", id: manifestId }, reason, details: auditDetails(actor, { manifest_id: manifestId, entries: entries.length, files: files.length }), req }, tx);
    return { package: pkgShape(row), files: files.length, next: "Copy the package to the transfer medium with sync:package:export, carry it to Production, then record the hand-over with sync:package:transfer." };
  });
}

/** Copies the signed package to a transfer folder (e.g. a USB drive). */
export async function exportPackage(actor, { manifestId, to, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = parseReason(rawReason);
  const p = await packageOr404(manifestId);
  if (!["ASSEMBLED", "EXPORTED"].includes(p.status)) throw CONFLICT(`A ${p.status} package cannot be exported.`);
  if (!to) throw new AppError("Give the destination folder: --to <folder>.", 400, "VALIDATION");
  const dest = path.join(path.resolve(String(to)), p.manifest_id);
  if (fs.existsSync(dest)) throw CONFLICT("The destination already holds this package. Nothing was copied.");
  fs.cpSync(p.package_path, dest, { recursive: true, errorOnExist: true });
  // Verify the copy before recording it (never report success before it is checked).
  verifyPackage(dest, { trustedKeys: await ownSigners(), expected: { direction: "OFFLINE_TO_PRODUCTION", packageTypes: new Set(["SUBMISSION"]) } });
  return prisma.$transaction(async (tx) => {
    const row = await tx.syncPackage.update({ where: { id: p.id }, data: { status: "EXPORTED", exported_at: new Date() } });
    await audit.record({ actor: auditActor(actor), action: "sync.package.exported", target: { type: "SyncPackage", id: p.manifest_id }, reason, details: auditDetails(actor, { manifest_id: p.manifest_id, verified_copy: true }), req }, tx);
    return { package: pkgShape(row), copiedTo: dest, verified: true };
  });
}

/** Records the physical hand-over to Production (Owner code). Entries become SUBMITTED. */
export async function transfer(actor, { manifestId, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = parseReason(rawReason);
  const p = await packageOr404(manifestId);
  if (p.package_type !== "SUBMISSION" || !["ASSEMBLED", "EXPORTED", "TRANSFERRED"].includes(p.status)) throw CONFLICT(`A ${p.status} package cannot be marked transferred.`);
  if (p.status === "TRANSFERRED") return { package: pkgShape(p), alreadyTransferred: true, note: "Already recorded. Re-delivering the same package to Production is safe (Correction 10)." };
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    await tx.syncOutbox.updateMany({ where: { manifest_id: p.manifest_id, status: "PACKAGED" }, data: { status: "SUBMITTED", submitted_at: now } });
    const row = await tx.syncPackage.update({ where: { id: p.id }, data: { status: "TRANSFERRED", transferred_at: now } });
    await audit.record({ actor: auditActor(actor), action: "sync.package.transferred", target: { type: "SyncPackage", id: p.manifest_id }, reason, details: auditDetails(actor, { manifest_id: p.manifest_id }), req }, tx);
    return { package: pkgShape(row) };
  });
}

/** ASSEMBLED/EXPORTED only (I-5): entries return to PENDING. */
export async function abandon(actor, { manifestId, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = parseReason(rawReason);
  const p = await packageOr404(manifestId);
  if (!["ASSEMBLED", "EXPORTED"].includes(p.status)) throw CONFLICT(`Only an ASSEMBLED or EXPORTED package can be abandoned; this one is ${p.status}. Once transferred, Production may already hold it.`);
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.syncOutbox.updateMany({ where: { manifest_id: p.manifest_id, status: "PACKAGED" }, data: { status: "PENDING", manifest_id: null } });
    const row = await tx.syncPackage.update({ where: { id: p.id }, data: { status: "ABANDONED", abandoned_at: new Date() } });
    await audit.record({ actor: auditActor(actor), action: "sync.package.abandoned", target: { type: "SyncPackage", id: p.manifest_id }, reason, details: auditDetails(actor, { manifest_id: p.manifest_id, entries_returned: count }), req }, tx);
    return { package: pkgShape(row), entriesReturnedToPending: count, note: "Delete any exported copy of this package from the transfer medium." };
  });
}

/** Reads Production's signed result receipt and applies the §B.4 entry transitions. */
export async function confirm(actor, { receiptPath, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = parseReason(rawReason);
  const verified = verifyPackage(path.resolve(String(receiptPath || "")), { trustedKeys: await trustedPeerSigners(), expected: { direction: "PRODUCTION_TO_OFFLINE", packageTypes: new Set(["RECEIPT"]) } });
  const receipt = verified.payload;
  const receiptHash = verified.manifest.payload_hash;
  const p = await packageOr404(receipt.manifest_id);
  if (p.status === "CONFIRMED") {
    if (p.result_receipt_hash === receiptHash) return { package: pkgShape(p), alreadyConfirmed: true };
    throw CONFLICT("A different receipt was already confirmed for this package. This one was refused.");
  }
  if (p.status !== "TRANSFERRED") throw CONFLICT(`The receipt is for a package that is ${p.status}, not TRANSFERRED.`);
  if (receipt.payload_hash !== p.payload_hash) throw CONFLICT("The receipt does not match this package's content (payload hash). Nothing was changed.");
  const ids = new Set((await prisma.syncOutbox.findMany({ where: { manifest_id: p.manifest_id }, select: { id: true } })).map((e) => e.id));
  for (const e of receipt.entries) if (!ids.has(e.outbox_entry_id)) throw CONFLICT("The receipt names an outbox entry that is not part of this package. Nothing was changed.");
  return prisma.$transaction(async (tx) => {
    const tally = { ACCEPTED: 0, REJECTED: 0, PENDING: 0, FAILED: 0 };
    for (const e of receipt.entries) {
      const row = await tx.syncOutbox.findUnique({ where: { id: e.outbox_entry_id } });
      let data;
      if (e.outcome === "ACCEPTED") data = { status: "ACCEPTED", production_id: e.production_id ?? null, outcome_reason: e.reason_code ?? null, resolved_at: new Date() };
      else if (e.outcome === "REJECTED_FINAL") data = { status: "REJECTED", outcome_reason: e.reason_code, last_error: e.message ?? null };
      else {
        const retries = row.retry_count + 1;
        data = retries >= MAX_RETRIES
          ? { status: "FAILED", retry_count: retries, outcome_reason: e.reason_code, last_error: e.message ?? null }
          : { status: "PENDING", retry_count: retries, manifest_id: null, outcome_reason: e.reason_code, last_error: e.message ?? null };
      }
      await tx.syncOutbox.update({ where: { id: row.id }, data });
      tally[data.status]++;
    }
    const updated = await tx.syncPackage.update({ where: { id: p.id }, data: { status: "CONFIRMED", confirmed_at: new Date(), result_receipt: receipt, result_receipt_hash: receiptHash } });
    await audit.record({ actor: auditActor(actor), action: "sync.package.confirmed", target: { type: "SyncPackage", id: p.manifest_id }, reason, details: auditDetails(actor, { manifest_id: p.manifest_id, production_status: receipt.package_status, tally, receipt_hash: receiptHash }), req }, tx);
    return { package: pkgShape(updated), productionStatus: receipt.package_status, entries: tally };
  });
}

/** REJECTED / FAILED entry back to PENDING after correction (Owner code). */
export async function requeue(actor, { id: rawId, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = await routineReason(rawReason);
  const id = Number(rawId);
  const row = Number.isSafeInteger(id) ? await prisma.syncOutbox.findUnique({ where: { id } }) : null;
  if (!row) throw NOT_FOUND("Outbox entry");
  if (!["REJECTED", "FAILED"].includes(row.status)) throw CONFLICT(`Only REJECTED or FAILED entries can be re-queued; this one is ${row.status}.`);
  return prisma.$transaction(async (tx) => {
    const updated = await tx.syncOutbox.update({ where: { id }, data: { status: "PENDING", retry_count: 0, manifest_id: null } });
    await audit.record({ actor: auditActor(actor), action: "sync.outbox.requeued", target: { type: "SyncOutbox", id }, reason, details: auditDetails(actor, { previous_status: row.status, previous_reason: row.outcome_reason }), req }, tx);
    return { id: updated.id, status: updated.status };
  });
}

// ═════════════════════════════ PRODUCTION ═════════════════════════════

/** Verifies and records an offline package (idempotent; Correction 10). */
export async function receive(actor, { path: dir, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("PRODUCTION");
  const reason = parseReason(rawReason);
  const src = path.resolve(String(dir || ""));
  const peek = (() => { try { return peekManifest(src); } catch { return null; } })();
  let verified;
  try {
    verified = verifyPackage(src, { trustedKeys: await trustedPeerSigners(), expected: { direction: "OFFLINE_TO_PRODUCTION", packageTypes: new Set(["SUBMISSION"]) } });
  } catch (err) {
    if (!(err instanceof PackageVerificationError)) throw err;
    await audit.record({ actor: auditActor(actor), action: "sync.package.refused", target: { type: "SyncPackage", id: peek?.manifest_id ?? null }, reason, details: auditDetails(actor, { code: err.code }), req });
    throw new AppError(`${err.message} Nothing was received.`, 422, err.code);
  }
  const { manifest, payload } = verified;
  const known = await prisma.syncPackage.findUnique({ where: { manifest_id: manifest.manifest_id } });
  if (known) {
    if (known.payload_hash !== manifest.payload_hash) {
      await audit.record({ actor: auditActor(actor), action: "sync.package.refused", target: { type: "SyncPackage", id: manifest.manifest_id }, reason, details: auditDetails(actor, { code: "MANIFEST_CONTENT_MISMATCH" }), req });
      throw new AppError("A different package with this manifest ID was already received. This one was refused (Correction 10).", 409, "MANIFEST_CONTENT_MISMATCH");
    }
    return { package: pkgShape(known), alreadyReceived: true, receiptPath: known.result_receipt ? path.join(receiptsDir(), `RCPT-${known.manifest_id}`) : null };
  }
  let invalid = null;
  try { for (const e of payload.entries || []) checkSubmitEntry(e); } catch (err) { if (err instanceof PolicyError) invalid = err; else throw err; }
  const dest = path.join(inboxDir(), manifest.manifest_id);
  if (!fs.existsSync(dest)) fs.cpSync(src, dest, { recursive: true });
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const row = await tx.syncPackage.create({ data: { manifest_id: manifest.manifest_id, environment_id: "PRODUCTION", package_type: "SUBMISSION", direction: "OFFLINE_TO_PRODUCTION", status: invalid ? "REJECTED" : "VALIDATED", payload_hash: manifest.payload_hash, entity_count: manifest.entity_count, signing_key_fingerprint: manifest.signing_key_fingerprint, origin_actor_label: manifest.submitted_by?.actor_label ?? null, received_at: now, validated_at: invalid ? null : now, rejected_at: invalid ? now : null, rejection_reason: invalid ? `${invalid.code}: ${invalid.message}` : null, package_path: dest } });
    await audit.record({ actor: auditActor(actor), action: "sync.package.received", target: { type: "SyncPackage", id: manifest.manifest_id }, reason, details: auditDetails(actor, { manifest_id: manifest.manifest_id, signing_key_fingerprint: manifest.signing_key_fingerprint, origin: { environment: "OFFLINE", ...manifest.submitted_by }, entries: manifest.entity_count }), req }, tx);
    await audit.record({ actor: auditActor(actor), action: invalid ? "sync.package.rejected" : "sync.package.validated", target: { type: "SyncPackage", id: manifest.manifest_id }, reason, details: auditDetails(actor, { manifest_id: manifest.manifest_id, ...(invalid ? { code: invalid.code } : {}) }), req }, tx);
    return { package: pkgShape(row), next: invalid ? "The package was rejected: it contains data that may not be submitted. Nothing was applied." : "Review it with sync:package:review, then apply it with sync:package:apply." };
  });
}

// ── Production apply ──
class Outcome { constructor(outcome, reason_code, message, production_id = null, production_updated_at = null) { Object.assign(this, { outcome, reason_code, message, production_id, production_updated_at }); } }
const rejectFinal = (code, msg) => new Outcome("REJECTED_FINAL", code, msg);
const retryable = (code, msg) => new Outcome("RETRYABLE", code, msg);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const text = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;

function staleOrForeign(existing, entry) {
  if (!existing) return null;
  if (existing.sync_source !== "OFFLINE_IMPORT") return rejectFinal("PRODUCTION_OWNED", "Production owns this record; offline changes to it are not accepted.");
  if (entry.base_production_updated_at && existing.updated_at > new Date(entry.base_production_updated_at)) return rejectFinal("STALE_UPDATE", "Production changed this record after the offline change was based on it.");
  return null;
}

async function copyFiles(files, syncRef) {
  for (const f of files.filter((x) => x.entity_ref === syncRef)) {
    const target = path.join(UPLOAD_DIR, f.stored_name);
    if (!fs.existsSync(target)) fs.copyFileSync(f.path, target);
  }
}
function imageFor(url, field, syncRef, files) {
  if (!url) return null;
  if (/^https:\/\//.test(url)) return url;
  const m = /^\/uploads\/([^/?#]+)$/.exec(url);
  return m && files.some((f) => f.entity_ref === syncRef && f.field === field && f.stored_name === m[1]) ? url : null;
}

const APPLY = {
  async Category(tx, e) {
    const p = e.payload;
    const existing = await tx.category.findUnique({ where: { sync_ref: e.sync_ref } });
    if (e.operation === "DELETE") {
      if (!existing) return new Outcome("ACCEPTED", "NOT_PRESENT", "Nothing to remove on Production.");
      if (existing.sync_source !== "OFFLINE_IMPORT") return rejectFinal("PRODUCTION_OWNED", "Production owns this category.");
      const u = await tx.category.update({ where: { id: existing.id }, data: { is_active: false } });
      return new Outcome("ACCEPTED", "DEACTIVATED", "Category deactivated (never hard-deleted).", u.id, u.updated_at);
    }
    const blocked = staleOrForeign(existing, e); if (blocked) return blocked;
    if (!text(p.name, 80) || !SLUG.test(p.slug || "")) return rejectFinal("VALIDATION", "Category name or slug is invalid.");
    const clash = await tx.category.findFirst({ where: { OR: [{ name: p.name }, { slug: p.slug }], ...(existing ? { id: { not: existing.id } } : {}) } });
    if (clash) return rejectFinal("NAME_CONFLICT", "A Production category already uses this name or slug.");
    const data = { name: p.name, slug: p.slug, description: p.description, is_active: p.is_active, sort_order: p.sort_order, is_local_only: false, sync_source: "OFFLINE_IMPORT" };
    const row = existing ? await tx.category.update({ where: { id: existing.id }, data }) : await tx.category.create({ data: { ...data, sync_ref: e.sync_ref } });
    return new Outcome("ACCEPTED", existing ? "UPDATED" : "CREATED", null, row.id, row.updated_at);
  },
  async Vendor(tx, e, files) {
    const p = e.payload;
    const existing = await tx.vendor.findUnique({ where: { sync_ref: e.sync_ref } });
    if (e.operation === "DELETE") return rejectFinal("VENDOR_DELETE_NOT_SUPPORTED", "Businesses are never deleted through synchronization (D-12). Suspend it instead.");
    const blocked = staleOrForeign(existing, e); if (blocked) return blocked;
    const owner = await tx.user.findUnique({ where: { user_ref: String(p.owner_user_ref) }, select: { id: true, role: true } });
    if (!owner) return rejectFinal("OWNER_NOT_ON_PRODUCTION", "The business owner's account does not exist on Production. Accounts are never created through synchronization.");
    if (owner.role !== "VENDOR") return rejectFinal("OWNER_NOT_VENDOR", "The owner's Production account is not a vendor account.");
    const other = await tx.vendor.findUnique({ where: { user_id: owner.id } });
    if (other && other.sync_ref !== e.sync_ref) return rejectFinal("OWNER_HAS_BUSINESS", "The owner already has a different business on Production.");
    if (!text(p.shop_name, 120) || !text(p.location, 200) || !text(p.phone, 40)) return rejectFinal("VALIDATION", "Business name, location and phone are required.");
    await copyFiles(files, e.sync_ref);
    const data = { shop_name: p.shop_name, description: p.description, cuisine: p.cuisine, location: p.location, phone: p.phone, opens_at: p.opens_at, closes_at: p.closes_at, prep_minutes: p.prep_minutes, slot_capacity: p.slot_capacity, image_url: imageFor(p.image_url, "image_url", e.sync_ref, files), cover_url: imageFor(p.cover_url, "cover_url", e.sync_ref, files), is_local_only: false, sync_source: "OFFLINE_IMPORT" };
    // A new business always waits for Production's own approval (Correction 8).
    const row = existing ? await tx.vendor.update({ where: { id: existing.id }, data }) : await tx.vendor.create({ data: { ...data, sync_ref: e.sync_ref, user_id: owner.id, approval_status: "PENDING", submitted_at: new Date() } });
    return new Outcome("ACCEPTED", existing ? "UPDATED" : "CREATED_PENDING_APPROVAL", existing ? null : "Created; it waits for approval on Production.", row.id, row.updated_at);
  },
  async MenuItem(tx, e, files) {
    const p = e.payload;
    const existing = await tx.menuItem.findUnique({ where: { sync_ref: e.sync_ref } });
    if (e.operation === "DELETE") {
      if (!existing) return new Outcome("ACCEPTED", "NOT_PRESENT", "Nothing to remove on Production.");
      if (existing.sync_source !== "OFFLINE_IMPORT") return rejectFinal("PRODUCTION_OWNED", "Production owns this menu item.");
      const u = await tx.menuItem.update({ where: { id: existing.id }, data: { removed_at: new Date(), removed_reason: "Removed in the offline workspace", is_available: false } });
      return new Outcome("ACCEPTED", "REMOVED", "Marked removed (never hard-deleted).", u.id, u.updated_at);
    }
    const blocked = staleOrForeign(existing, e); if (blocked) return blocked;
    const vendor = await tx.vendor.findUnique({ where: { sync_ref: p.vendor_sync_ref }, select: { id: true } });
    if (!vendor) return retryable("VENDOR_NOT_ON_PRODUCTION", "Its business is not on Production yet. It will be retried with the next package.");
    if (!text(p.name, 120) || !Number.isSafeInteger(p.price) || p.price < 0) return rejectFinal("VALIDATION", "Item name or price is invalid.");
    await copyFiles(files, e.sync_ref);
    const data = { vendor_id: vendor.id, name: p.name, description: p.description, price: p.price, category: p.category, kind: p.kind, image_url: imageFor(p.image_url, "image_url", e.sync_ref, files), is_available: p.is_available, is_archived: p.is_archived, removed_at: p.removed_at ? new Date(p.removed_at) : null, removed_reason: p.removed_reason, is_local_only: false, sync_source: "OFFLINE_IMPORT" };
    const row = existing ? await tx.menuItem.update({ where: { id: existing.id }, data }) : await tx.menuItem.create({ data: { ...data, sync_ref: e.sync_ref } });
    return new Outcome("ACCEPTED", existing ? "UPDATED" : "CREATED", null, row.id, row.updated_at);
  },
  async Collection(tx, e) {
    const p = e.payload;
    const existing = await tx.collection.findUnique({ where: { sync_ref: e.sync_ref } });
    if (e.operation === "DELETE") {
      if (!existing) return new Outcome("ACCEPTED", "NOT_PRESENT", "Nothing to remove on Production.");
      if (existing.sync_source !== "OFFLINE_IMPORT") return rejectFinal("PRODUCTION_OWNED", "Production owns this collection.");
      const u = await tx.collection.update({ where: { id: existing.id }, data: { status: "ARCHIVED", archived_at: new Date() } });
      return new Outcome("ACCEPTED", "ARCHIVED", "Archived (never hard-deleted).", u.id, u.updated_at);
    }
    const blocked = staleOrForeign(existing, e); if (blocked) return blocked;
    if (!text(p.title, 120) || !SLUG.test(p.slug || "")) return rejectFinal("VALIDATION", "Collection title or slug is invalid.");
    const clash = await tx.collection.findFirst({ where: { slug: p.slug, ...(existing ? { id: { not: existing.id } } : {}) } });
    if (clash) return rejectFinal("SLUG_CONFLICT", "A Production collection already uses this slug.");
    const items = [];
    for (const i of p.items) {
      const m = await tx.menuItem.findUnique({ where: { sync_ref: i.menu_item_sync_ref }, select: { id: true } });
      if (!m) return retryable("MENU_ITEM_NOT_ON_PRODUCTION", "A listed item is not on Production yet. It will be retried with the next package.");
      items.push({ menu_item_id: m.id, position: i.position });
    }
    // Submitted collections start as drafts on Production; publishing is Production's decision.
    const data = { title: p.title, slug: p.slug, description: p.description, cover_url: /^https:\/\//.test(p.cover_url || "") ? p.cover_url : null, show_on_home: false, home_position: p.home_position, is_local_only: false, sync_source: "OFFLINE_IMPORT" };
    const row = existing ? await tx.collection.update({ where: { id: existing.id }, data }) : await tx.collection.create({ data: { ...data, sync_ref: e.sync_ref, status: "DRAFT" } });
    await tx.collectionItem.deleteMany({ where: { collection_id: row.id } });
    if (items.length) await tx.collectionItem.createMany({ data: items.map((i) => ({ ...i, collection_id: row.id })) });
    return new Outcome("ACCEPTED", existing ? "UPDATED" : "CREATED_AS_DRAFT", null, row.id, row.updated_at);
  },
};

/** What `apply` would do, per entry, without writing. */
export async function review(actor, { manifestId }) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  requireSyncRole("PRODUCTION");
  const p = await packageOr404(manifestId);
  const verified = verifyPackage(p.package_path, { trustedKeys: await trustedPeerSigners(), expected: { direction: "OFFLINE_TO_PRODUCTION", packageTypes: new Set(["SUBMISSION"]) } });
  const entries = verified.payload.entries.map((e) => ({ outboxEntryId: e.outbox_entry_id, entityType: e.entity_type, operation: e.operation, syncRef: e.sync_ref, origin: e.origin, name: e.payload?.name ?? e.payload?.shop_name ?? e.payload?.title ?? null }));
  return { package: pkgShape(p), entries, files: verified.files.length, note: "Applying re-validates every entry against Production's own rules; offline approval is never trusted." };
}

async function writeReceipt(receipt, signer) {
  const dir = path.join(receiptsDir(), `RCPT-${receipt.manifest_id}`);
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  writePackage(dir, {
    manifest: { manifest_id: `RCPT-${receipt.manifest_id}`, created_at: new Date().toISOString(), environment_id: "PRODUCTION", entity_count: receipt.entries.length, schema_version: SCHEMA_VERSION, package_type: "RECEIPT", direction: "PRODUCTION_TO_OFFLINE", signing_key_fingerprint: signer.fingerprint, submitted_by: null, snapshot_at: null },
    payload: receipt, signingKey: signer.privateKey,
  });
  return dir;
}

export async function apply(actor, { manifestId, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("PRODUCTION");
  const reason = parseReason(rawReason);
  const p = await packageOr404(manifestId);
  if (["ACCEPTED", "PARTIAL", "REJECTED"].includes(p.status) && p.result_receipt) {
    return { package: pkgShape(p), alreadyApplied: true, receipt: p.result_receipt, receiptPath: path.join(receiptsDir(), `RCPT-${p.manifest_id}`) };
  }
  if (p.status !== "VALIDATED") throw CONFLICT(`Only a VALIDATED package can be applied; this one is ${p.status}.`);
  const verified = verifyPackage(p.package_path, { trustedKeys: await trustedPeerSigners(), expected: { direction: "OFFLINE_TO_PRODUCTION", packageTypes: new Set(["SUBMISSION"]) } });
  const signer = await activeSelfSigner();
  const run = await startRun({ kind: "APPLY_SUBMISSION", direction: "OFFLINE_TO_PRODUCTION", manifestId: p.manifest_id, actorLabel: actor.label });
  const entries = [...verified.payload.entries].sort((a, b) => SUBMIT_ORDER.indexOf(a.entity_type) - SUBMIT_ORDER.indexOf(b.entity_type) || a.outbox_entry_id - b.outbox_entry_id);
  const results = [];
  for (const e of entries) {
    let outcome;
    try {
      checkSubmitEntry(e);
      outcome = await prisma.$transaction(async (tx) => {
        const o = await APPLY[e.entity_type](tx, e, verified.files);
        if (o.outcome === "ACCEPTED") {
          await audit.record({
            actor: auditActor(actor), action: `sync.applied.${e.entity_type.toLowerCase()}.${e.operation.toLowerCase()}`, target: { type: e.entity_type, id: o.production_id }, reason,
            details: auditDetails(actor, { origin: { environment: "OFFLINE", actor_role: e.origin?.actor_role ?? null, actor_label: e.origin?.actor_label ?? null, captured_at: e.captured_at, outbox_entry_id: e.outbox_entry_id }, manifest_id: p.manifest_id, signing_key_fingerprint: p.signing_key_fingerprint, sync_ref: e.sync_ref, operation: e.operation, result: o.reason_code, application: { instance_id: processInstanceId } }), req,
          }, tx);
        }
        return o;
      });
    } catch (err) {
      outcome = err instanceof PolicyError ? rejectFinal(err.code, err.message) : retryable("TRANSIENT_FAILURE", `Production could not apply this entry (${err?.code || err?.name || "error"}).`);
    }
    results.push({ outbox_entry_id: e.outbox_entry_id, sync_ref: e.sync_ref, operation: e.operation, outcome: outcome.outcome, production_id: outcome.production_id ?? null, production_updated_at: outcome.production_updated_at ? new Date(outcome.production_updated_at).toISOString() : null, reason_code: outcome.reason_code ?? null, message: outcome.message ?? null });
  }
  const accepted = results.filter((r) => r.outcome === "ACCEPTED").length;
  const packageStatus = accepted === results.length ? "ACCEPTED" : accepted === 0 ? "REJECTED" : "PARTIAL";
  const receipt = { manifest_id: p.manifest_id, payload_hash: p.payload_hash, package_status: packageStatus, processed_at: new Date().toISOString(), entries: results.sort((a, b) => a.outbox_entry_id - b.outbox_entry_id) };
  const receiptDir = await writeReceipt(receipt, signer);
  const receiptHash = sha256Hex(canonicalBytes(receipt));
  const now = new Date();
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.syncPackage.update({ where: { id: p.id }, data: { status: packageStatus, accepted_at: packageStatus !== "REJECTED" ? now : null, rejected_at: packageStatus === "REJECTED" ? now : null, result_receipt: receipt, result_receipt_hash: receiptHash } });
    await audit.record({ actor: auditActor(actor), action: `sync.package.${packageStatus.toLowerCase()}`, target: { type: "SyncPackage", id: p.manifest_id }, reason, details: auditDetails(actor, { manifest_id: p.manifest_id, accepted, total: results.length, receipt_hash: receiptHash, application: { instance_id: processInstanceId } }), req }, tx);
    return updated;
  });
  await finishRun(run.id, { status: packageStatus === "ACCEPTED" ? "SUCCEEDED" : packageStatus === "PARTIAL" ? "PARTIAL" : "FAILED", counts: { accepted, total: results.length } });
  return { package: pkgShape(row), receipt, receiptPath: receiptDir, next: "Carry the receipt folder back to the offline machine and run sync:package:confirm --receipt <folder>." };
}

export { pkgShape };
