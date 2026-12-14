// Production → Offline images (limitation B of the first sync report).
//
// Production: for each Vendor / MenuItem / Collection sent in a package, its image_url and
// cover_url are attached as files when they are
//   - a local public upload (/uploads/<name>), read from the uploads folder, or
//   - an https image on the configured ImageKit endpoint (or ik.imagekit.io), downloaded with a
//     timeout, a size limit and a content check.
// Nothing else is ever attached: private recruitment documents live in another folder and are
// never referenced by these fields; avatars, review photos and website media are not sent.
// Files travel signed (the manifest lists each SHA-256); they are public marketplace images, so
// they are not sealed. The payload (with every record) stays sealed.
//
// Offline: each file is stored in the uploads folder under its package name, recorded in
// MirroredFile with the ORIGINAL Production reference, and the mirrored row points at the local
// copy. Later packages reuse the copy by original URL, so an unchanged image is not needed again.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { UPLOAD_DIR } from "../middleware/upload.js";

export const IMAGE_ENTITIES = { Vendor: ["image_url", "cover_url"], MenuItem: ["image_url"], Collection: ["cover_url"] };
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 2000;
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const SIG = { "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, "image/png": (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/webp": (b) => b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP" };
const LOCAL = /^\/uploads\/(\d{10,16}-[a-f0-9]{12}\.(jpg|png|webp))$/;
const sniff = (buf) => Object.keys(SIG).find((m) => SIG[m](buf)) || null;
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

/** Hosts images may be downloaded from (https only). */
export function allowedImageHosts(env = process.env) {
  const hosts = new Set(["ik.imagekit.io"]);
  try { if (env.IMAGEKIT_URL_ENDPOINT) hosts.add(new URL(env.IMAGEKIT_URL_ENDPOINT).hostname); } catch { /* ignored */ }
  return hosts;
}
export function remoteAllowed(raw, hosts = allowedImageHosts()) {
  try { const u = new URL(raw); return u.protocol === "https:" && hosts.has(u.hostname) && !u.username && !u.password; } catch { return false; }
}

async function download(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const res = await fetch(url, { signal: ctl.signal, redirect: "error" });
    if (!res.ok) return null;
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > MAX_BYTES) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 && buf.length <= MAX_BYTES ? buf : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

/**
 * Production: package file entries for the images of `entities` (records as sent). Returns
 * { files: [{ stored_name, original_name, mime_type, entity_ref, field, original_url, sourcePath }], unavailable }.
 * Downloaded images are written to `tmpDir` first.
 */
export async function collectImages(entities, tmpDir, { fetchRemote = true } = {}) {
  const files = [], seen = new Map();
  let unavailable = 0;
  const hosts = allowedImageHosts();
  for (const [entity, fields] of Object.entries(IMAGE_ENTITIES)) {
    for (const r of entities[entity] || []) {
      for (const field of fields) {
        const url = r[field];
        if (!url || files.length >= MAX_FILES) continue;
        if (seen.has(url)) { files.push({ ...seen.get(url), entity_type: entity, entity_ref: r.sync_ref, field }); continue; }
        let buf = null, name = null;
        const local = LOCAL.exec(url);
        if (local) {
          const p = path.join(UPLOAD_DIR, local[1]);
          if (fs.existsSync(p) && fs.statSync(p).size <= MAX_BYTES) { buf = fs.readFileSync(p); name = local[1]; }
        } else if (fetchRemote && remoteAllowed(url, hosts)) {
          buf = await download(url);
        }
        const mime = buf && sniff(buf);
        if (!mime) { unavailable++; continue; }
        const hash = sha256(buf);
        if (!name || name.split(".").pop() !== EXT[mime]) name = `${Date.now()}-${hash.slice(0, 12)}.${EXT[mime]}`;
        fs.mkdirSync(tmpDir, { recursive: true });
        const sourcePath = path.join(tmpDir, `${hash}.${EXT[mime]}`);
        if (!fs.existsSync(sourcePath)) fs.writeFileSync(sourcePath, buf);
        const entry = { stored_name: name, original_name: name, mime_type: mime, original_url: url, sourcePath };
        seen.set(url, entry);
        files.push({ ...entry, entity_type: entity, entity_ref: r.sync_ref, field });
      }
    }
  }
  // writePackage stores one copy per hash; one entry per (record, field) keeps ownership explicit.
  return { files, unavailable };
}

/**
 * Offline: stores the package's images and returns Map<original_url, "/uploads/<name>"> for every
 * image available locally (new or already mirrored). `db` = prisma client.
 */
export async function materializeImages(db, verifiedFiles, manifestId) {
  const map = new Map();
  for (const m of await db.mirroredFile.findMany({ select: { original_url: true, stored_name: true } })) {
    if (fs.existsSync(path.join(UPLOAD_DIR, m.stored_name))) map.set(m.original_url, `/uploads/${m.stored_name}`);
  }
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  for (const f of verifiedFiles) {
    if (!f.original_url || !IMAGE_ENTITIES[entityOf(f)] ) continue;
    const existing = await db.mirroredFile.findUnique({ where: { original_url: f.original_url } });
    if (existing && existing.sha256 === f.sha256 && fs.existsSync(path.join(UPLOAD_DIR, existing.stored_name))) { map.set(f.original_url, `/uploads/${existing.stored_name}`); continue; }
    let name = f.stored_name;
    const target = () => path.join(UPLOAD_DIR, name);
    if (fs.existsSync(target()) && sha256(fs.readFileSync(target())) !== f.sha256) name = `${Date.now()}-${f.sha256.slice(0, 12)}.${name.split(".").pop()}`;
    if (!fs.existsSync(target())) fs.copyFileSync(f.path, target());
    const size = fs.statSync(target()).size;
    const data = { stored_name: name, sha256: f.sha256, size_bytes: size, mime_type: f.mime_type, entity_type: f.entity_type || "Vendor", entity_ref: f.entity_ref, field: f.field, manifest_id: manifestId, imported_at: new Date() };
    await db.mirroredFile.upsert({ where: { original_url: f.original_url }, create: { original_url: f.original_url, ...data }, update: data });
    map.set(f.original_url, `/uploads/${name}`);
  }
  return map;
}
const entityOf = (f) => f.entity_type || "Vendor";

/** Offline: rewrites image fields of mirror records to their local copies (original kept in MirroredFile). */
export function localizeRecords(entities, map) {
  let localized = 0;
  for (const [entity, fields] of Object.entries(IMAGE_ENTITIES)) {
    for (const r of entities[entity] || []) for (const field of fields) {
      if (r[field] && map.has(r[field])) { r[field] = map.get(r[field]); localized++; }
    }
  }
  return localized;
}
