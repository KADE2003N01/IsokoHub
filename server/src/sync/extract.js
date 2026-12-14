// Production -> Offline packages (validation report §B.3, §G.1–§G.5; D-5, D-8 c).
//
//   OFFLINE:    sync:incremental:request  writes a signed request holding the offline cursors
//   PRODUCTION: sync:extract --type FULL                 consistent snapshot of the mirror scope
//               sync:extract --type INCREMENTAL --request <dir>   changes since the request's cursors
//
// Extraction runs inside one REPEATABLE READ transaction, so the package is one consistent
// snapshot; snapshot_at is the database clock at that moment. Every query is a positive
// projection (entities.js). The package is signed with Production's key and SEALED to the
// offline sealing key, because it carries customer data. Scope ("selective mirror"):
//   vendors APPROVED (or changed since the cursor), their items, orders, reviews, promos and
//   favourites; all categories; collections (items limited to mirrored menu items); and only
//   CUSTOMER/VENDOR users those records reference. Favourites are re-sent in full each time
//   (no cursor; removals travel as SyncDeletion entries).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import prisma from "../utils/prisma.js";
import * as audit from "../platform/audit.js";
import { authorize, auditActor, auditDetails, parseReason } from "../platform/actors.js";
import { AppError } from "../utils/errors.js";
import { MIRROR_ORDER, SELECT, TO_MIRROR } from "./entities.js";
import { requireSyncRole, packagesDir, requestsDir, overlapMinutes } from "./environment.js";
import { activeSelfSigner, peerSealingKey, trustedPeerSigners } from "./keys.js";
import { writePackage, verifyPackage, SCHEMA_VERSION } from "./package.js";
import { finishRun, startRun } from "./runs.js";
import { collectImages } from "./images.js";
import { assertCapacity } from "../operations/storage.js";

const CURSOR_ENTITIES = ["User", "Category", "Vendor", "MenuItem", "Collection", "Order", "Review", "Promo"];
export const newManifestId = (prefix) => `${prefix}-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${crypto.randomBytes(6).toString("hex")}`;

// ── Offline: the request that tells Production where to continue ──
export async function createIncrementalRequest(actor, { reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = parseReason(rawReason);
  const checkpoints = await prisma.syncCheckpoint.findMany({ where: { direction: "INBOUND" } });
  if (!checkpoints.length) throw new AppError("No Production data has been imported yet. Run the full synchronization first (sync:extract --type FULL on Production, then sync:import here).", 409, "SYNC_NO_CHECKPOINT");
  const signer = await activeSelfSigner();
  const id = newManifestId("REQ");
  const cursors = Object.fromEntries(checkpoints.map((c) => [c.entity_type, { at: c.last_synced_at.toISOString(), id: c.last_synced_id }]));
  const dir = path.join(requestsDir(), id);
  writePackage(dir, {
    manifest: { manifest_id: id, created_at: new Date().toISOString(), environment_id: "OFFLINE", entity_count: 0, schema_version: SCHEMA_VERSION, package_type: "INCREMENTAL_REQUEST", direction: "OFFLINE_TO_PRODUCTION", signing_key_fingerprint: signer.fingerprint, submitted_by: { actor_role: auditActor(actor).role, actor_label: actor.label }, snapshot_at: null },
    payload: { cursors },
    signingKey: signer.privateKey,
  });
  await audit.record({ actor: auditActor(actor), action: "sync.request.created", target: { type: "SyncRequest", id }, reason, details: auditDetails(actor, { cursors }), req });
  return { requestId: id, path: dir, cursors, next: "Carry this folder to the Production machine and run sync:extract --type INCREMENTAL --request <folder> there." };
}

async function loadScope(tx, { since }) {
  const changed = (entity) => (since[entity] ? { updated_at: { gte: new Date(new Date(since[entity].at).getTime() - overlapMinutes() * 60000) } } : {});
  const incremental = Object.keys(since).length > 0;
  // Vendors: approved, or (incremental) changed since the cursor whatever their status.
  const vendorWhere = incremental ? changed("Vendor") : { approval_status: "APPROVED" };
  const vendors = await tx.vendor.findMany({ where: vendorWhere, select: SELECT.Vendor, orderBy: [{ updated_at: "asc" }, { id: "asc" }] });
  // All mirrored vendor ids (for scoping children), not only changed ones.
  const scopeVendorIds = new Set((await tx.vendor.findMany({ where: { approval_status: "APPROVED" }, select: { id: true } })).map((v) => v.id));
  for (const v of vendors) scopeVendorIds.add(v.id);
  const inVendors = { vendor_id: { in: [...scopeVendorIds] } };
  // A vendor delivered in this package (new to the mirror, or changed) brings ALL its children;
  // other in-scope vendors contribute only children changed since the cursor.
  const deliveredVendorIds = vendors.map((v) => v.id);
  const childWhere = (e) => (incremental ? { OR: [{ vendor_id: { in: deliveredVendorIds } }, { ...inVendors, ...changed(e) }] } : inVendors);
  const order = [{ updated_at: "asc" }, { id: "asc" }];
  const rows = {
    Vendor: vendors,
    Category: await tx.category.findMany({ where: changed("Category"), select: SELECT.Category, orderBy: order }),
    MenuItem: await tx.menuItem.findMany({ where: childWhere("MenuItem"), select: SELECT.MenuItem, orderBy: order }),
    Collection: await tx.collection.findMany({ where: changed("Collection"), select: SELECT.Collection, orderBy: order }),
    Order: await tx.order.findMany({ where: childWhere("Order"), select: SELECT.Order, orderBy: order }),
    Review: await tx.review.findMany({ where: childWhere("Review"), select: SELECT.Review, orderBy: order }),
    Promo: await tx.promo.findMany({ where: childWhere("Promo"), select: SELECT.Promo, orderBy: order }),
    Favorite: await tx.favorite.findMany({ where: { ...inVendors, user: { role: { in: ["CUSTOMER", "VENDOR"] } } }, select: SELECT.Favorite, orderBy: [{ created_at: "asc" }] }),
  };
  // Users: CUSTOMER/VENDOR accounts referenced by the records above, plus (incremental)
  // referenced accounts changed since the cursor (a suspension must reach the mirror).
  const referenced = new Set();
  for (const v of rows.Vendor) referenced.add(v.user_id);
  for (const o of rows.Order) referenced.add(o.customer_id);
  for (const r of rows.Review) referenced.add(r.user_id);
  for (const f of rows.Favorite) referenced.add(f.user_id);
  const userWhere = { role: { in: ["CUSTOMER", "VENDOR"] } };
  const users = await tx.user.findMany({ where: { ...userWhere, id: { in: [...referenced] } }, select: SELECT.User, orderBy: order });
  if (incremental && since.User) {
    const allReferenced = await tx.$queryRaw`
      SELECT DISTINCT u.id FROM "User" u
      WHERE u.role IN ('CUSTOMER','VENDOR') AND u.updated_at >= ${new Date(new Date(since.User.at).getTime() - overlapMinutes() * 60000)}
        AND (EXISTS (SELECT 1 FROM "Vendor" v WHERE v.user_id = u.id AND v.approval_status = 'APPROVED')
          OR EXISTS (SELECT 1 FROM "Order" o JOIN "Vendor" v ON v.id = o.vendor_id WHERE o.customer_id = u.id AND v.approval_status = 'APPROVED'))`;
    const extra = allReferenced.map((r) => r.id).filter((id) => !referenced.has(id));
    if (extra.length) users.push(...await tx.user.findMany({ where: { ...userWhere, id: { in: extra } }, select: SELECT.User, orderBy: order }));
  }
  rows.User = users;
  return { rows, scopeVendorIds };
}

/** Production: builds a FULL or INCREMENTAL package for the offline workspace. */
export async function extract(actor, { type, requestPath = null, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("PRODUCTION");
  const reason = parseReason(rawReason);
  if (!["FULL", "INCREMENTAL"].includes(type)) throw new AppError("Choose --type FULL or INCREMENTAL.", 400, "VALIDATION");
  let since = {};
  let requestId = null;
  if (type === "INCREMENTAL") {
    if (!requestPath) throw new AppError("An incremental package needs the offline request folder: --request <folder>.", 400, "VALIDATION");
    const verified = verifyPackage(path.resolve(requestPath), { trustedKeys: await trustedPeerSigners(), expected: { direction: "OFFLINE_TO_PRODUCTION", packageTypes: new Set(["INCREMENTAL_REQUEST"]) } });
    since = verified.payload.cursors || {};
    requestId = verified.manifest.manifest_id;
    for (const [k, v] of Object.entries(since)) {
      const knownEntity = CURSOR_ENTITIES.includes(k) || k === "SyncDeletion";
      if (!knownEntity || Number.isNaN(new Date(v?.at).getTime())) throw new AppError("The request holds an invalid cursor.", 422, "SYNC_REQUEST_INVALID");
    }
  }
  const signer = await activeSelfSigner();
  const sealTo = await peerSealingKey();
  const run = await startRun({ kind: `EXTRACT_${type}`, direction: "PRODUCTION_TO_OFFLINE", actorLabel: actor.label });
  try {
    const result = await prisma.$transaction(async (tx) => {
      const [{ now }] = await tx.$queryRaw`SELECT CURRENT_TIMESTAMP AS now`;
      const { rows, scopeVendorIds } = await loadScope(tx, { since });
      const mirrored = new Set((await tx.menuItem.findMany({ where: { vendor_id: { in: [...scopeVendorIds] } }, select: { sync_ref: true } })).map((m) => m.sync_ref));
      const entities = {};
      for (const e of MIRROR_ORDER) {
        entities[e] = rows[e].map((r) => (e === "Collection" ? TO_MIRROR.Collection(r, (mi) => mirrored.has(mi.sync_ref)) : TO_MIRROR[e](r)));
      }
      // Hard deletions since the request's deletion cursor (full: none needed; the snapshot is complete).
      let deletions = [];
      if (type === "INCREMENTAL") {
        const dc = since.SyncDeletion ? new Date(new Date(since.SyncDeletion.at).getTime() - overlapMinutes() * 60000) : new Date(0);
        const rowsDel = await tx.syncDeletion.findMany({ where: { deleted_at: { gte: dc } }, orderBy: [{ deleted_at: "asc" }, { id: "asc" }] });
        deletions = rowsDel.map((d) => ({ id: d.id, entity_type: d.entity_type, production_id: d.production_id, sync_ref: d.sync_ref, entity_key: d.entity_key ?? null, deleted_at: d.deleted_at.toISOString() }));
      }
      // Cursors: the last (updated_at, id) delivered per entity; unchanged entities keep the old cursor.
      const cursors = {};
      for (const e of CURSOR_ENTITIES) {
        const last = rows[e].at(-1);
        cursors[e] = last ? { at: last.updated_at.toISOString(), id: last.id } : since[e] ?? { at: now.toISOString(), id: 0 };
      }
      const lastDel = deletions.at(-1);
      cursors.SyncDeletion = lastDel ? { at: lastDel.deleted_at, id: lastDel.id } : since.SyncDeletion ?? { at: now.toISOString(), id: 0 };
      return { now, entities, deletions, cursors };
    }, { isolationLevel: "RepeatableRead", timeout: 120000 });

    const manifestId = newManifestId(type);
    const count = Object.values(result.entities).reduce((n, list) => n + list.length, 0) + result.deletions.length;
    const dir = path.join(packagesDir(), manifestId);
    const payload = { snapshot_at: result.now.toISOString(), since: type === "INCREMENTAL" ? since : null, cursors: result.cursors, entities: result.entities, deletions: result.deletions };
    // Eligible public images of the records sent (limitation B); fetched outside the snapshot transaction.
    const tmp = path.join(packagesDir(), `.images-${manifestId}`);
    const images = await collectImages(result.entities, tmp);
    await assertCapacity("SYNC_PACKAGES", 0);
    let written;
    try {
    written = writePackage(dir, {
      manifest: { manifest_id: manifestId, created_at: new Date().toISOString(), environment_id: "PRODUCTION", entity_count: count, schema_version: SCHEMA_VERSION, package_type: type, direction: "PRODUCTION_TO_OFFLINE", signing_key_fingerprint: signer.fingerprint, submitted_by: null, snapshot_at: result.now.toISOString(), request_id: requestId },
      payload, files: images.files, signingKey: signer.privateKey, sealTo,
    });
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    const counts = Object.fromEntries(Object.entries(result.entities).map(([k, v]) => [k, v.length]));
    counts.deletions = result.deletions.length;
    counts.images = new Set(images.files.map((f) => f.sourcePath)).size;
    counts.imagesUnavailable = images.unavailable;
    await prisma.$transaction(async (tx) => {
      await tx.syncPackage.create({ data: { manifest_id: manifestId, environment_id: "PRODUCTION", package_type: type, direction: "PRODUCTION_TO_OFFLINE", status: "EXPORTED", payload_hash: written.payloadHash, entity_count: count, signing_key_fingerprint: signer.fingerprint, snapshot_at: result.now, exported_at: new Date(), package_path: dir, sealed: true, origin_actor_label: actor.label } });
      await audit.record({ actor: auditActor(actor), action: "sync.package.extracted", target: { type: "SyncPackage", id: manifestId }, reason, details: auditDetails(actor, { manifest_id: manifestId, package_type: type, counts, request_id: requestId, sealed_to: sealTo.fingerprint, signing_key_fingerprint: signer.fingerprint }), req }, tx);
    });
    await finishRun(run.id, { status: "SUCCEEDED", manifestId, counts });
    return { manifestId, path: dir, packageType: type, snapshotAt: result.now, counts, sealed: true, next: "Carry this folder to the offline machine and run sync:import --path <folder> there." };
  } catch (err) {
    await finishRun(run.id, { status: "FAILED", error: err?.code || err?.message || "error" });
    throw err;
  }
}
