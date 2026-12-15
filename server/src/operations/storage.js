// Storage management: usage, quotas, file inventory, protected-file rules, cleanup and
// integrity, for the five storage areas of THIS environment (Production, offline or a test
// database each have their own folders). Shared by the terminal (storage:*) and the Owner
// Control Room (/api/v1/platform/operations/storage). Nothing here runs at startup; scans
// happen only when an Owner asks.
//
// Cleanup never deletes outright: files move to a quarantine folder (storage/quarantine/<batch>)
// and can be restored until purged. Every move is audited with the file list.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import prisma from "../utils/prisma.js";
import { config } from "../config/env.js";
import * as audit from "../platform/audit.js";
import { authorize, auditActor, auditDetails, parseReason, CONFLICT, NOT_FOUND } from "../platform/actors.js";
import { AppError } from "../utils/errors.js";
import { UPLOAD_DIR } from "../middleware/upload.js";
import { PRIVATE_DIR } from "../middleware/privateUpload.js";
import { RUNTIME_DIR } from "../utils/runtimeStatus.js";
import { storageRoot, syncDir } from "../sync/environment.js";
import { routineReason } from "../platform/reasons.js";

export const AREAS = ["PUBLIC_UPLOADS", "PRIVATE_DOCUMENTS", "SYNC_PACKAGES", "BACKUPS", "RUNTIME"];
const LABEL = { PUBLIC_UPLOADS: "Public marketplace images", PRIVATE_DOCUMENTS: "Private recruitment documents", SYNC_PACKAGES: "Synchronization packages", BACKUPS: "Database backups", RUNTIME: "Runtime files" };
export const backupsDir = () => path.join(storageRoot(), "backups");
export const quarantineDir = () => path.join(storageRoot(), "quarantine");
export function areaDir(area) {
  switch (area) {
    case "PUBLIC_UPLOADS": return UPLOAD_DIR;
    case "PRIVATE_DOCUMENTS": return PRIVATE_DIR;
    case "SYNC_PACKAGES": return syncDir();
    case "BACKUPS": return backupsDir();
    case "RUNTIME": return RUNTIME_DIR;
    default: throw new AppError(`Storage area must be one of ${AREAS.join(", ")}.`, 400, "VALIDATION");
  }
}
const areaArg = (a) => { const v = String(a || "").toUpperCase(); areaDir(v); return v; };
const ownerRead = (actor) => authorize(actor, { ownerOnly: true, kind: "read" });
const ownerChange = (actor) => authorize(actor, { ownerOnly: true, kind: "grant" });

// ── Walking a folder (bounded: area folders only, no symlinks followed) ──
function walk(dir, base = dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walk(p, base, out);
    else if (e.isFile()) {
      const st = fs.statSync(p);
      out.push({ path: p, rel: path.relative(base, p).split(path.sep).join("/"), name: e.name, size: st.size, mtime: st.mtime });
    }
  }
  return out;
}
const sum = (files) => files.reduce((a, f) => a + f.size, 0);

// ── Quotas: cached usage so enforcement never scans a folder per request ──
const usageCache = new Map(); // area -> { bytes, at }
const CACHE_MS = 5 * 60 * 1000;
function cachedBytes(area) {
  const c = usageCache.get(area);
  if (c && Date.now() - c.at < CACHE_MS) return c.bytes;
  const bytes = sum(walk(areaDir(area)));
  usageCache.set(area, { bytes, at: Date.now() });
  return bytes;
}
const noteAdded = (area, bytes) => { const c = usageCache.get(area); if (c) c.bytes += bytes; };
export const invalidateUsage = (area) => (area ? usageCache.delete(area) : usageCache.clear());

/**
 * Throws STORAGE_QUOTA_EXCEEDED when adding `bytes` to `area` would pass its quota. No quota row
 * = no limit (the default; nothing changes until the Owner sets one). `essential` operations
 * (safety backups before a restore, receipts) are never blocked; they only warn.
 */
export async function assertCapacity(area, bytes, { essential = false } = {}) {
  const q = await prisma.storageQuota.findUnique({ where: { area } });
  if (!q) return { limited: false };
  const used = cachedBytes(area);
  const limit = Number(q.limit_bytes);
  if (used + bytes > limit && !essential) {
    throw new AppError(`Storage for ${LABEL[area].toLowerCase()} is full (${mb(used)} of ${mb(limit)} used). Free space (storage:cleanup) or raise the quota. Nothing was saved.`, 507, "STORAGE_QUOTA_EXCEEDED");
  }
  noteAdded(area, bytes);
  return { limited: true, used: used + bytes, limit, warn: (used + bytes) / limit * 100 >= q.warn_percent };
}
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

// ── What may never be removed ──
const UPLOAD_REF = /\/uploads\/([A-Za-z0-9._-]+)/g;
/** Set of public upload file names referenced anywhere a record or protected item can point. */
async function publicReferences() {
  const sources = [
    `SELECT avatar_url AS v FROM "User" WHERE avatar_url LIKE '%/uploads/%'`,
    `SELECT image_url FROM "Vendor" WHERE image_url LIKE '%/uploads/%' UNION ALL SELECT cover_url FROM "Vendor" WHERE cover_url LIKE '%/uploads/%'`,
    `SELECT image_url FROM "MenuItem" WHERE image_url LIKE '%/uploads/%'`,
    `SELECT cover_url FROM "Collection" WHERE cover_url LIKE '%/uploads/%'`,
    `SELECT url FROM "ReviewPhoto" WHERE url LIKE '%/uploads/%'`,
    `SELECT value::text FROM "PlatformSetting" WHERE value::text LIKE '%/uploads/%'`,
    `SELECT payload::text FROM "SyncOutbox" WHERE status IN ('PENDING','PACKAGED','SUBMITTED','FAILED','REJECTED') AND payload::text LIKE '%/uploads/%'`,
    `SELECT record::text FROM "SyncImportError" WHERE resolved_at IS NULL AND record::text LIKE '%/uploads/%'`,
    `SELECT content::text FROM "InvestigationEvidence" WHERE content::text LIKE '%/uploads/%'`,
    `SELECT details::text FROM "AuditLog" WHERE details::text LIKE '%/uploads/%'`,
  ];
  const refs = new Set();
  for (const sql of sources) {
    for (const row of await prisma.$queryRawUnsafe(sql)) {
      for (const m of String(Object.values(row)[0] ?? "").matchAll(UPLOAD_REF)) refs.add(m[1]);
    }
  }
  for (const r of await prisma.mirroredFile.findMany({ select: { stored_name: true } })) refs.add(r.stored_name);
  return refs;
}
async function privateReferences() {
  const rows = await prisma.$queryRawUnsafe(`SELECT stored_name FROM "VacancyAttachment" UNION SELECT stored_name FROM "ApplicationDocument"`);
  return new Set(rows.map((r) => r.stored_name));
}
const ACTIVE_PACKAGE = new Set(["ASSEMBLED", "EXPORTED", "TRANSFERRED", "RECEIVED", "VALIDATED"]);
async function packageStates() {
  const rows = await prisma.syncPackage.findMany({ select: { manifest_id: true, status: true } });
  return new Map(rows.map((r) => [r.manifest_id, r.status]));
}
async function latestVerifiedBackup() {
  return prisma.backupRecord.findFirst({ where: { status: "VERIFIED", deleted_at: null }, orderBy: { created_at: "desc" } });
}

/** Classifies every file of an area: { status: REFERENCED | PROTECTED | ORPHANED | EXPIRED, why }. */
async function inventory(area) {
  const files = walk(areaDir(area));
  const quota = await prisma.storageQuota.findUnique({ where: { area } });
  const retentionMs = (quota?.retention_days ?? null) != null ? quota.retention_days * 86400000 : null;
  const graceMs = 7 * 86400000; // a fresh unreferenced upload may belong to a form still being filled
  const now = Date.now();
  const old = (f, ms) => now - f.mtime.getTime() > ms;
  if (area === "PUBLIC_UPLOADS") {
    const refs = await publicReferences();
    return files.map((f) => refs.has(f.name) ? { ...f, status: "REFERENCED", why: "used by a record, setting, pending submission, evidence or audit entry" }
      : old(f, Math.max(graceMs, retentionMs ?? 0)) ? { ...f, status: "ORPHANED", why: "no record refers to it" }
      : { ...f, status: "PROTECTED", why: "unreferenced but newer than the grace period" });
  }
  if (area === "PRIVATE_DOCUMENTS") {
    const refs = await privateReferences();
    return files.map((f) => refs.has(f.name) ? { ...f, status: "REFERENCED", why: "an application or vacancy document" }
      : old(f, graceMs) ? { ...f, status: "ORPHANED", why: "no application or vacancy refers to it" }
      : { ...f, status: "PROTECTED", why: "unreferenced but newer than the grace period" });
  }
  if (area === "SYNC_PACKAGES") {
    const states = await packageStates();
    return files.map((f) => {
      const top = f.rel.split("/").slice(0, 2); // packages/<id>/..., inbox/<id>/..., receipts/RCPT-<id>/...
      const id = (top[1] || "").replace(/^RCPT-/, "");
      const st = states.get(id);
      if (top[0] === "requests") return old(f, retentionMs ?? 30 * 86400000) ? { ...f, status: "EXPIRED", why: "incremental request older than retention" } : { ...f, status: "PROTECTED", why: "recent incremental request" };
      if (!st) return { ...f, status: "PROTECTED", why: "not linked to a recorded package; kept for review" };
      if (ACTIVE_PACKAGE.has(st)) return { ...f, status: "PROTECTED", why: `package is ${st} (still in use)` };
      if (retentionMs != null && old(f, retentionMs)) return { ...f, status: "EXPIRED", why: `package ${st}, older than ${quota.retention_days} days` };
      return { ...f, status: "REFERENCED", why: `package ${st}, within retention` };
    });
  }
  if (area === "BACKUPS") {
    const records = await prisma.backupRecord.findMany({ where: { deleted_at: null } });
    const latest = await latestVerifiedBackup();
    const byName = new Map(records.map((r) => [r.file_name, r]));
    return files.map((f) => {
      const name = f.name.replace(/\.json$/, "");
      const r = byName.get(name);
      if (!r) return { ...f, status: "PROTECTED", why: "not a recorded backup; kept for review" };
      if (latest && r.id === latest.id) return { ...f, status: "PROTECTED", why: "the latest verified backup" };
      if (r.protected) return { ...f, status: "PROTECTED", why: "marked protected" };
      if (retentionMs != null && old(f, retentionMs)) return { ...f, status: "EXPIRED", why: `older than ${quota.retention_days} days` };
      return { ...f, status: "REFERENCED", why: "within retention" };
    });
  }
  return files.map((f) => ({ ...f, status: "PROTECTED", why: "runtime files are managed by the application" }));
}

// ── Read views ──
export async function usage(actor) {
  ownerRead(actor);
  const quotas = new Map((await prisma.storageQuota.findMany()).map((q) => [q.area, q]));
  const weekAgo = Date.now() - 7 * 86400000, monthAgo = Date.now() - 30 * 86400000;
  const areas = AREAS.map((area) => {
    const files = walk(areaDir(area));
    const bytes = sum(files);
    usageCache.set(area, { bytes, at: Date.now() });
    const q = quotas.get(area);
    const limit = q ? Number(q.limit_bytes) : null;
    const percent = limit ? Math.round((bytes / limit) * 1000) / 10 : null;
    return {
      area, label: LABEL[area], folder: path.relative(storageRoot(), areaDir(area)) || ".", files: files.length, bytes,
      quota: q ? { limitBytes: limit, warnPercent: q.warn_percent, retentionDays: q.retention_days, updatedAt: q.updated_at, updatedBy: q.updated_by_label } : null,
      percentOfQuota: percent, state: percent == null ? "NO_QUOTA" : percent >= 100 ? "FULL" : percent >= q.warn_percent ? "WARNING" : "OK",
      growth: { last7Days: sum(files.filter((f) => f.mtime.getTime() >= weekAgo)), last30Days: sum(files.filter((f) => f.mtime.getTime() >= monthAgo)) },
      largest: files.sort((a, b) => b.size - a.size).slice(0, 5).map((f) => ({ file: f.rel, bytes: f.size, modifiedAt: f.mtime })),
    };
  });
  let disk = null;
  try { const s = fs.statfsSync(storageRoot()); disk = { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) }; } catch { /* not supported */ }
  return { environment: config.databaseTarget.environment, storageRoot: storageRoot(), totalBytes: areas.reduce((a, x) => a + x.bytes, 0), disk, areas };
}

export async function files(actor, { area, status, q, page = 1, pageSize = 25 } = {}) {
  ownerRead(actor);
  const a = areaArg(area);
  let rows = await inventory(a);
  if (status) rows = rows.filter((r) => r.status === String(status).toUpperCase());
  if (q) rows = rows.filter((r) => r.rel.toLowerCase().includes(String(q).toLowerCase()));
  rows.sort((x, y) => y.mtime - x.mtime);
  const size = Math.min(100, Math.max(1, Number(pageSize) || 25)); const p = Math.max(1, Number(page) || 1);
  const counts = rows.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] || 0) + 1 }), {});
  return { area: a, total: rows.length, page: p, pages: Math.max(1, Math.ceil(rows.length / size)), counts, items: rows.slice((p - 1) * size, p * size).map((r) => ({ file: r.rel, bytes: r.size, modifiedAt: r.mtime, status: r.status, why: r.why })) };
}

// ── Quotas ──
export async function setQuota(actor, { area, limitBytes, warnPercent = 80, retentionDays = null, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  const a = areaArg(area);
  const limit = Number(limitBytes);
  if (!Number.isSafeInteger(limit) || limit < 1048576) throw new AppError("The quota must be at least 1 MB (give bytes).", 400, "VALIDATION");
  const warn = Number(warnPercent);
  if (!Number.isInteger(warn) || warn < 1 || warn > 100) throw new AppError("The warning level must be 1–100 (%).", 400, "VALIDATION");
  const keep = retentionDays === null || retentionDays === "" || retentionDays === undefined ? null : Number(retentionDays);
  if (keep !== null && (!Number.isInteger(keep) || keep < 1)) throw new AppError("Retention must be a whole number of days (1 or more), or empty for none.", 400, "VALIDATION");
  if (a === "RUNTIME" && keep !== null) throw new AppError("Runtime files have no retention policy.", 400, "VALIDATION");
  return prisma.$transaction(async (tx) => {
    const before = await tx.storageQuota.findUnique({ where: { area: a } });
    const data = { limit_bytes: BigInt(limit), warn_percent: warn, retention_days: keep, updated_at: new Date(), updated_by_label: actor.label };
    const row = await tx.storageQuota.upsert({ where: { area: a }, create: { area: a, ...data }, update: data });
    await audit.record({ actor: auditActor(actor), action: "storage.quota.set", target: { type: "StorageQuota", id: a }, reason, details: auditDetails(actor, { before: before && { limit_bytes: Number(before.limit_bytes), warn_percent: before.warn_percent, retention_days: before.retention_days }, after: { limit_bytes: limit, warn_percent: warn, retention_days: keep } }), req }, tx);
    return { area: a, limitBytes: Number(row.limit_bytes), warnPercent: row.warn_percent, retentionDays: row.retention_days };
  });
}

export async function removeQuota(actor, { area, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  const a = areaArg(area);
  return prisma.$transaction(async (tx) => {
    const before = await tx.storageQuota.findUnique({ where: { area: a } });
    if (!before) throw CONFLICT("This area has no quota.");
    await tx.storageQuota.delete({ where: { area: a } });
    await audit.record({ actor: auditActor(actor), action: "storage.quota.removed", target: { type: "StorageQuota", id: a }, reason, details: auditDetails(actor, { before: { limit_bytes: Number(before.limit_bytes), warn_percent: before.warn_percent, retention_days: before.retention_days } }), req }, tx);
    return { area: a, removed: true };
  });
}

// ── Cleanup (preview, then move to quarantine) ──
const CLEANABLE = new Set(["ORPHANED", "EXPIRED"]);
const token = (items) => crypto.createHash("sha256").update(items.map((i) => `${i.rel}:${i.size}`).sort().join("|")).digest("hex").slice(0, 16);

export async function cleanupPreview(actor, { area }) {
  ownerRead(actor);
  const a = areaArg(area);
  if (a === "RUNTIME") return { area: a, candidates: [], bytes: 0, token: token([]), protectedCount: 0, note: "Runtime files are never cleaned here." };
  const inv = await inventory(a);
  const candidates = inv.filter((f) => CLEANABLE.has(f.status));
  return {
    area: a, token: token(candidates), bytes: sum(candidates),
    candidates: candidates.map((f) => ({ file: f.rel, bytes: f.size, modifiedAt: f.mtime, status: f.status, why: f.why })),
    kept: inv.filter((f) => !CLEANABLE.has(f.status)).reduce((m, f) => ({ ...m, [f.status]: (m[f.status] || 0) + 1 }), {}),
    effect: candidates.length ? `${candidates.length} file(s), ${mb(sum(candidates))}, move to quarantine. They can be restored with storage:quarantine:restore until purged.` : "Nothing to clean.",
  };
}

/** `token` must be the one the preview showed: if the candidate set changed, nothing moves. */
export async function cleanup(actor, { area, token: expected, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const preview = await cleanupPreview(actor, { area });
  if (!preview.candidates.length) throw CONFLICT("Nothing to clean.");
  if (!expected || expected !== preview.token) throw CONFLICT("The files to clean changed since the preview. Preview again; nothing was moved.");
  const batch = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${crypto.randomBytes(3).toString("hex")}`;
  const root = areaDir(preview.area);
  const dest = path.join(quarantineDir(), batch);
  const moved = [];
  try {
    for (const c of preview.candidates) {
      const from = path.join(root, ...c.file.split("/"));
      const to = path.join(dest, preview.area, ...c.file.split("/"));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
      moved.push({ ...c, from, to });
    }
  } catch (err) {
    for (const m of moved.reverse()) { try { fs.renameSync(m.to, m.from); } catch { /* reported below */ } }
    throw new AppError(`Cleanup stopped: a file could not be moved (${err.code || err.name}). Files already moved were put back. Nothing was removed.`, 500, "STORAGE_CLEANUP_FAILED");
  }
  fs.writeFileSync(path.join(dest, "batch.json"), JSON.stringify({ batch, area: preview.area, movedAt: new Date().toISOString(), by: actor.label, files: moved.map((m) => ({ file: m.file, bytes: m.bytes, status: m.status })) }, null, 2));
  if (preview.area === "BACKUPS") {
    const names = [...new Set(moved.map((m) => path.basename(m.file).replace(/\.json$/, "")))];
    await prisma.backupRecord.updateMany({ where: { file_name: { in: names } }, data: { status: "DELETED", deleted_at: new Date() } });
  }
  invalidateUsage(preview.area);
  await audit.record({ actor: auditActor(actor), action: "storage.cleanup", target: { type: "StorageArea", id: preview.area }, reason, details: auditDetails(actor, { batch, files: moved.length, bytes: sum(moved.map((m) => ({ size: m.bytes }))), list: moved.slice(0, 200).map((m) => m.file) }), req });
  return { area: preview.area, batch, moved: moved.length, bytes: preview.bytes, recoverable: true };
}

export async function quarantine(actor) {
  ownerRead(actor);
  const dir = quarantineDir();
  const batches = fs.existsSync(dir) ? fs.readdirSync(dir).filter((b) => fs.existsSync(path.join(dir, b, "batch.json"))) : [];
  return { batches: batches.sort().reverse().map((b) => { const j = JSON.parse(fs.readFileSync(path.join(dir, b, "batch.json"), "utf8")); return { batch: b, area: j.area, movedAt: j.movedAt, by: j.by, files: j.files.length, bytes: j.files.reduce((a, f) => a + f.bytes, 0) }; }) };
}

function batchOr404(batch) {
  if (!/^\d{14}-[a-f0-9]{6}$/.test(String(batch || ""))) throw NOT_FOUND("Quarantine batch");
  const dir = path.join(quarantineDir(), batch);
  if (!fs.existsSync(path.join(dir, "batch.json"))) throw NOT_FOUND("Quarantine batch");
  return { dir, info: JSON.parse(fs.readFileSync(path.join(dir, "batch.json"), "utf8")) };
}

export async function restoreQuarantine(actor, { batch, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  const { dir, info } = batchOr404(batch);
  const root = areaDir(info.area);
  const conflicts = info.files.filter((f) => fs.existsSync(path.join(root, ...f.file.split("/"))));
  if (conflicts.length) throw CONFLICT(`${conflicts.length} file(s) already exist again at their original place. Nothing was restored.`);
  for (const f of info.files) {
    const to = path.join(root, ...f.file.split("/"));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(path.join(dir, info.area, ...f.file.split("/")), to);
  }
  if (info.area === "BACKUPS") {
    const names = [...new Set(info.files.map((f) => path.basename(f.file).replace(/\.json$/, "")))];
    await prisma.backupRecord.updateMany({ where: { file_name: { in: names } }, data: { status: "CREATED", deleted_at: null } });
  }
  fs.rmSync(dir, { recursive: true, force: true });
  invalidateUsage(info.area);
  await audit.record({ actor: auditActor(actor), action: "storage.quarantine.restored", target: { type: "StorageArea", id: info.area }, reason, details: auditDetails(actor, { batch, files: info.files.length }), req });
  return { batch, restored: info.files.length, area: info.area, note: info.area === "BACKUPS" ? "Restored backups are marked CREATED; verify them again with backup:verify." : null };
}

export async function purgeQuarantine(actor, { batch, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const { dir, info } = batchOr404(batch);
  fs.rmSync(dir, { recursive: true, force: true });
  await audit.record({ actor: auditActor(actor), action: "storage.quarantine.purged", target: { type: "StorageArea", id: info.area }, reason, details: auditDetails(actor, { batch, files: info.files.length, permanent: true }), req });
  return { batch, purged: info.files.length, permanent: true };
}

// ── Integrity ──
const SIGNATURE = { jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), webp: (b) => b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP", pdf: (b) => b.subarray(0, 5).toString("ascii") === "%PDF-", mp4: (b) => b.subarray(4, 8).toString("ascii") === "ftyp", webm: (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) };
const head = (p) => { const fd = fs.openSync(p, "r"); try { const b = Buffer.alloc(12); fs.readSync(fd, b, 0, 12, 0); return b; } finally { fs.closeSync(fd); } };
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

export async function verifyIntegrity(actor, { area }) {
  ownerRead(actor);
  const a = areaArg(area);
  const problems = [];
  let checked = 0;
  if (a === "PUBLIC_UPLOADS" || a === "PRIVATE_DOCUMENTS") {
    const mirrored = new Map((await prisma.mirroredFile.findMany()).map((m) => [m.stored_name, m.sha256]));
    for (const f of walk(areaDir(a))) {
      checked++;
      const ext = f.name.split(".").pop().toLowerCase().replace("jpeg", "jpg");
      if (!SIGNATURE[ext]) { problems.push({ file: f.rel, problem: "unexpected file type" }); continue; }
      if (f.size === 0 || !SIGNATURE[ext](head(f.path))) problems.push({ file: f.rel, problem: "content does not match its file type" });
      else if (mirrored.has(f.name) && sha(f.path) !== mirrored.get(f.name)) problems.push({ file: f.rel, problem: "differs from the synchronized Production image (hash mismatch)" });
    }
  } else if (a === "SYNC_PACKAGES") {
    const { peekManifest } = await import("../sync/package.js");
    for (const kind of ["packages", "inbox", "receipts", "requests"]) {
      const dir = syncDir(kind);
      for (const id of fs.readdirSync(dir)) {
        const p = path.join(dir, id);
        if (!fs.statSync(p).isDirectory()) continue;
        checked++;
        try {
          const m = peekManifest(p);
          const payload = fs.existsSync(path.join(p, "payload.json")) ? path.join(p, "payload.json") : path.join(p, "payload.sealed");
          if (!fs.existsSync(path.join(p, "manifest.sig"))) problems.push({ file: `${kind}/${id}`, problem: "signature file missing" });
          else if (!m.sealed && sha(payload) !== m.payload_hash) problems.push({ file: `${kind}/${id}`, problem: "payload does not match the manifest hash" });
          for (const f of m.files || []) if (!fs.existsSync(path.join(p, "files", f.sha256)) || sha(path.join(p, "files", f.sha256)) !== f.sha256) problems.push({ file: `${kind}/${id}/files/${f.sha256.slice(0, 12)}`, problem: "attached file missing or altered" });
        } catch (e) { problems.push({ file: `${kind}/${id}`, problem: e.message }); }
      }
    }
  } else if (a === "BACKUPS") {
    for (const r of await prisma.backupRecord.findMany({ where: { deleted_at: null } })) {
      checked++;
      const p = path.join(backupsDir(), r.file_name);
      if (!fs.existsSync(p)) problems.push({ file: r.file_name, problem: "backup file missing" });
      else if (sha(p) !== r.sha256) problems.push({ file: r.file_name, problem: "checksum does not match the record (altered or corrupted)" });
    }
  }
  return { area: a, checked, problems, healthy: problems.length === 0 };
}
