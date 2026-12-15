// Offline import of Production packages (validation report §B.1, §B.3, §G.3–§G.6; D-6, D-10).
//
// Order of work, all after full package verification (signature, key, seal, hashes, files,
// schema, allowlists) — a package that fails any check changes nothing:
//   1. idempotency: same manifest_id + same payload hash -> the original result; different
//      content under a known manifest_id -> refused
//   2. deferred records from earlier imports are retried first (3 attempts, then IMPORT_FAILED)
//   3. records in dependency order, each in its own transaction, matched by stable identity
//      (user_ref / sync_ref / production_id — never local ids); a missing parent defers the
//      record; an identity collision records IMPORT_FAILED and continues
//   4. hard deletions, children first, each checked against the protected-data rule (§G.6):
//      a protected mirror is kept and PROTECTED_REMOVAL is recorded
//   5. checkpoints advance per entity type only when that type had no unexpected failure
// The importer never writes outbox entries (import-loop guarantee, §G.9 rule 3), never reads
// or writes VendorLocalOverlay, and marks what it writes sync_source = 'PRODUCTION'.
import path from "node:path";
import prisma from "../utils/prisma.js";
import * as audit from "../platform/audit.js";
import { authorize, auditActor, auditDetails, parseReason, CONFLICT } from "../platform/actors.js";
import { AppError } from "../utils/errors.js";
import { MIRROR_ORDER, checkMirrorPayload, PolicyError } from "./entities.js";
import { requireSyncRole } from "./environment.js";
import { sealedOpener, trustedPeerSigners } from "./keys.js";
import { verifyPackage, peekManifest, PackageVerificationError } from "./package.js";
import { finishRun, startRun } from "./runs.js";
import { markSyncImport } from "./actorContext.js";
import { materializeImages, localizeRecords } from "./images.js";
import { routineReason } from "../platform/reasons.js";

class Deferral extends Error { constructor(message) { super(message); this.kind = "DEFERRED"; } }
class ImportFailure extends Error { constructor(code, message) { super(message); this.code = code; this.kind = "IMPORT_FAILED"; } }
const d = (v) => (v === null || v === undefined ? null : new Date(v));
const MAX_DEFERRALS = 3;

// ── Identity resolution (never local primary keys from the package) ──
async function userId(tx, ref) {
  const u = await tx.user.findUnique({ where: { user_ref: String(ref) }, select: { id: true } });
  if (!u) throw new Deferral(`User ${ref} is not in the local mirror yet.`);
  return u.id;
}
async function vendorId(tx, ref) {
  const v = await tx.vendor.findUnique({ where: { sync_ref: ref }, select: { id: true } });
  if (!v) throw new Deferral(`Vendor ${ref} is not in the local mirror yet.`);
  return v.id;
}
async function menuItemId(tx, ref) {
  const m = await tx.menuItem.findUnique({ where: { sync_ref: ref }, select: { id: true } });
  if (!m) throw new Deferral(`Menu item ${ref} is not in the local mirror yet.`);
  return m.id;
}
async function orderId(tx, productionId) {
  const o = await tx.order.findUnique({ where: { production_id: productionId }, select: { id: true } });
  if (!o) throw new Deferral(`Order #${productionId} (Production) is not in the local mirror yet.`);
  return o.id;
}

// ── Per-entity upserts ──
const APPLY = {
  async User(tx, r) {
    const existing = await tx.user.findUnique({ where: { user_ref: r.user_ref }, select: { id: true, sync_source: true } });
    if (existing && existing.sync_source !== "PRODUCTION_MIRROR") throw new ImportFailure("USER_REF_COLLISION", `Account ID ${r.user_ref} already belongs to an account created in this workspace. It was not overwritten.`);
    const clash = r.email ? await tx.user.findFirst({ where: { email: r.email, ...(existing ? { id: { not: existing.id } } : {}) }, select: { id: true } }) : null;
    if (clash) throw new ImportFailure("EMAIL_COLLISION", `Account ID ${r.user_ref}: its email address is already used by another local account.`);
    const data = { name: r.name, role: r.role, email: r.email, suspended_at: d(r.suspended_at) };
    if (existing) return tx.user.update({ where: { id: existing.id }, data });
    return tx.user.create({ data: { ...data, user_ref: r.user_ref, created_at: d(r.created_at), sync_source: "PRODUCTION_MIRROR" } });
  },
  async Category(tx, r) {
    const existing = await tx.category.findUnique({ where: { sync_ref: r.sync_ref }, select: { id: true } });
    const clash = await tx.category.findFirst({ where: { OR: [{ name: r.name }, { slug: r.slug }], ...(existing ? { id: { not: existing.id } } : {}) }, select: { id: true } });
    if (clash) throw new ImportFailure("CATEGORY_NAME_COLLISION", `Category "${r.name}" collides with a different local category of the same name or slug.`);
    const data = { name: r.name, slug: r.slug, description: r.description, is_active: r.is_active, sort_order: r.sort_order, is_local_only: false, sync_source: "PRODUCTION" };
    if (existing) return tx.category.update({ where: { id: existing.id }, data });
    return tx.category.create({ data: { ...data, sync_ref: r.sync_ref, created_at: d(r.created_at) } });
  },
  async Vendor(tx, r) {
    const ownerId = await userId(tx, r.owner_user_ref);
    const existing = await tx.vendor.findUnique({ where: { sync_ref: r.sync_ref }, select: { id: true, user_id: true } });
    if (existing && existing.user_id !== ownerId) throw new ImportFailure("VENDOR_OWNER_MISMATCH", `Business ${r.sync_ref} has a different owner locally.`);
    if (!existing) {
      const other = await tx.vendor.findUnique({ where: { user_id: ownerId }, select: { id: true } });
      if (other) throw new ImportFailure("VENDOR_OWNER_HAS_LOCAL_VENDOR", `The owner of business ${r.sync_ref} already owns a different local business.`);
    }
    const pidClash = await tx.vendor.findFirst({ where: { production_id: r.production_id, ...(existing ? { id: { not: existing.id } } : {}) }, select: { id: true } });
    if (pidClash) throw new ImportFailure("PRODUCTION_ID_COLLISION", `Production business #${r.production_id} is already mirrored by a different local row.`);
    // Production-owned columns only. The overlay (local suspension, notes) is never touched.
    const data = { production_id: r.production_id, shop_name: r.shop_name, description: r.description, cuisine: r.cuisine, location: r.location, phone: r.phone, is_open: r.is_open, image_url: r.image_url, cover_url: r.cover_url, opens_at: r.opens_at, closes_at: r.closes_at, prep_minutes: r.prep_minutes, slot_capacity: r.slot_capacity, fixed_hours: r.fixed_hours, pickup_slots: r.pickup_slots, pickup_arranged: r.pickup_arranged, delivery_arranged: r.delivery_arranged, lead_days: r.lead_days ?? null, rating_avg: r.rating_avg, rating_count: r.rating_count, approval_status: r.approval_status, approval_basis: r.approval_basis, submitted_at: d(r.submitted_at), reviewed_at: d(r.reviewed_at), identity_verified_at: d(r.identity_verified_at), ownership_verified_at: d(r.ownership_verified_at), suspended_at: d(r.suspended_at), suspended_reason: r.suspended_reason, is_local_only: false, sync_source: "PRODUCTION" };
    if (existing) return tx.vendor.update({ where: { id: existing.id }, data });
    return tx.vendor.create({ data: { ...data, sync_ref: r.sync_ref, user_id: ownerId, created_at: d(r.created_at) } });
  },
  async MenuItem(tx, r) {
    const vid = await vendorId(tx, r.vendor_sync_ref);
    const existing = await tx.menuItem.findUnique({ where: { sync_ref: r.sync_ref }, select: { id: true } });
    const pidClash = await tx.menuItem.findFirst({ where: { production_id: r.production_id, ...(existing ? { id: { not: existing.id } } : {}) }, select: { id: true } });
    if (pidClash) throw new ImportFailure("PRODUCTION_ID_COLLISION", `Production menu item #${r.production_id} is already mirrored by a different local row.`);
    const data = { vendor_id: vid, production_id: r.production_id, name: r.name, description: r.description, price: r.price, category: r.category, image_url: r.image_url, is_available: r.is_available, is_archived: r.is_archived, kind: r.kind, removed_at: d(r.removed_at), removed_reason: r.removed_reason, is_local_only: false, sync_source: "PRODUCTION" };
    if (existing) return tx.menuItem.update({ where: { id: existing.id }, data });
    return tx.menuItem.create({ data: { ...data, sync_ref: r.sync_ref, created_at: d(r.created_at) } });
  },
  async Collection(tx, r) {
    const items = [];
    for (const i of r.items) items.push({ menu_item_id: await menuItemId(tx, i.menu_item_sync_ref), position: i.position, added_at: d(i.added_at) });
    const existing = await tx.collection.findUnique({ where: { sync_ref: r.sync_ref }, select: { id: true } });
    const clash = await tx.collection.findFirst({ where: { slug: r.slug, ...(existing ? { id: { not: existing.id } } : {}) }, select: { id: true } });
    if (clash) throw new ImportFailure("COLLECTION_SLUG_COLLISION", `Collection "${r.slug}" collides with a different local collection.`);
    const data = { title: r.title, slug: r.slug, description: r.description, cover_url: r.cover_url, status: r.status, show_on_home: r.show_on_home, home_position: r.home_position, published_at: d(r.published_at), archived_at: d(r.archived_at), is_local_only: false, sync_source: "PRODUCTION" };
    const row = existing
      ? await tx.collection.update({ where: { id: existing.id }, data })
      : await tx.collection.create({ data: { ...data, sync_ref: r.sync_ref, created_at: d(r.created_at) } });
    await tx.collectionItem.deleteMany({ where: { collection_id: row.id } });
    if (items.length) await tx.collectionItem.createMany({ data: items.map((i) => ({ ...i, collection_id: row.id })) });
    return row;
  },
  async Order(tx, r) {
    const customer = await userId(tx, r.customer_user_ref);
    const vid = await vendorId(tx, r.vendor_sync_ref);
    const items = [];
    for (const i of r.items) items.push({ menu_item_id: await menuItemId(tx, i.menu_item_sync_ref), quantity: i.quantity, unit_price: i.unit_price, subtotal: i.subtotal });
    const existing = await tx.order.findUnique({ where: { production_id: r.production_id }, select: { id: true } });
    const clash = await tx.order.findFirst({ where: { code: r.code, ...(existing ? { id: { not: existing.id } } : {}) }, select: { id: true } });
    if (clash) throw new ImportFailure("ORDER_CODE_COLLISION", `Order code ${r.code} is already used by a different local order.`);
    const data = { code: r.code, customer_id: customer, vendor_id: vid, status: r.status, pickup_time: d(r.pickup_time), subtotal: r.subtotal, discount: r.discount, total_amount: r.total_amount, promo_code: r.promo_code, payment_method: r.payment_method, payment_status: r.payment_status, note: r.note, cancel_reason: r.cancel_reason, cancelled_by: r.cancelled_by, accepted_at: d(r.accepted_at), ready_at: d(r.ready_at), completed_at: d(r.completed_at), fulfilment: r.fulfilment, schedule_status: r.schedule_status, requested_for: d(r.requested_for), proposal_for: d(r.proposal_for), proposal_by: r.proposal_by, appointment_for: d(r.appointment_for), production_from: d(r.production_from), production_to: d(r.production_to), ready_by: d(r.ready_by), schedule_note: r.schedule_note, schedule_version: r.schedule_version, sync_source: "PRODUCTION" };
    const row = existing
      ? await tx.order.update({ where: { id: existing.id }, data })
      : await tx.order.create({ data: { ...data, production_id: r.production_id, created_at: d(r.created_at) } });
    await tx.orderItem.deleteMany({ where: { order_id: row.id } });
    if (items.length) await tx.orderItem.createMany({ data: items.map((i) => ({ ...i, order_id: row.id })) });
    // Scheduling history: Production's copy is authoritative and complete (append-only there),
    // so the local copy is replaced as a whole, keeping every original timestamp and actor.
    await tx.orderScheduleEvent.deleteMany({ where: { order_id: row.id } });
    if (r.schedule_events.length) {
      await tx.orderScheduleEvent.createMany({ data: r.schedule_events.map((e) => ({ order_id: row.id, kind: e.kind, status_after: e.status_after, for_at: d(e.for_at), production_from: d(e.production_from), production_to: d(e.production_to), ready_by: d(e.ready_by), reason: e.reason, actor_role: e.actor_role, actor_label: e.actor_label, environment: e.environment, notice_status: e.notice_status, created_at: d(e.created_at) })) });
    }
    return row;
  },
  async Review(tx, r) {
    const oid = await orderId(tx, r.order_production_id);
    const uid = await userId(tx, r.user_ref);
    const vid = await vendorId(tx, r.vendor_sync_ref);
    const existing = await tx.review.findUnique({ where: { production_id: r.production_id }, select: { id: true } });
    const clash = await tx.review.findFirst({ where: { order_id: oid, ...(existing ? { id: { not: existing.id } } : {}) }, select: { id: true } });
    if (clash) throw new ImportFailure("REVIEW_ORDER_COLLISION", `The order of review #${r.production_id} already has a different local review.`);
    const data = { order_id: oid, user_id: uid, vendor_id: vid, rating: r.rating, comment: r.comment, vendor_reply: r.vendor_reply, replied_at: d(r.replied_at), hidden_at: d(r.hidden_at), hidden_reason: r.hidden_reason, sync_source: "PRODUCTION" };
    const row = existing
      ? await tx.review.update({ where: { id: existing.id }, data })
      : await tx.review.create({ data: { ...data, production_id: r.production_id, created_at: d(r.created_at) } });
    await tx.reviewPhoto.deleteMany({ where: { review_id: row.id } });
    if (r.photos.length) await tx.reviewPhoto.createMany({ data: r.photos.map((p) => ({ review_id: row.id, url: p.url })) });
    return row;
  },
  async Promo(tx, r) {
    const vid = await vendorId(tx, r.vendor_sync_ref);
    const existing = await tx.promo.findUnique({ where: { production_id: r.production_id }, select: { id: true } });
    const clash = await tx.promo.findFirst({ where: { vendor_id: vid, code: r.code, ...(existing ? { id: { not: existing.id } } : {}) }, select: { id: true } });
    if (clash) throw new ImportFailure("PROMO_CODE_COLLISION", `Promo code ${r.code} collides with a different local promo of the same business.`);
    const data = { vendor_id: vid, code: r.code, percent_off: r.percent_off, min_order: r.min_order, max_uses: r.max_uses, used_count: r.used_count, expires_at: d(r.expires_at), is_active: r.is_active, sync_source: "PRODUCTION" };
    if (existing) return tx.promo.update({ where: { id: existing.id }, data });
    return tx.promo.create({ data: { ...data, production_id: r.production_id, created_at: d(r.created_at) } });
  },
  async Favorite(tx, r) {
    const uid = await userId(tx, r.user_ref);
    const vid = await vendorId(tx, r.vendor_sync_ref);
    return tx.favorite.upsert({ where: { user_id_vendor_id: { user_id: uid, vendor_id: vid } }, create: { user_id: uid, vendor_id: vid, created_at: d(r.created_at) }, update: {} });
  },
};

const identityOf = (entity, r) => ({
  production_id: Number.isSafeInteger(r.production_id) ? r.production_id : null,
  sync_ref: r.sync_ref ?? r.user_ref ?? null,
  entity_key: entity === "Favorite" ? { user_ref: r.user_ref, vendor_sync_ref: r.vendor_sync_ref } : entity === "User" ? { user_ref: r.user_ref } : null,
});

async function applyOne(entity, record) {
  try {
    await prisma.$transaction(async (tx) => { await markSyncImport(tx); return APPLY[entity](tx, record); });
    return { outcome: "applied" };
  } catch (err) {
    if (err instanceof Deferral) return { outcome: "deferred", message: err.message };
    if (err instanceof ImportFailure) return { outcome: "failed", code: err.code, message: err.message };
    return { outcome: "error", code: err?.code || "UNEXPECTED", message: `Unexpected database error (${err?.code || err?.name || "error"}).` };
  }
}

async function recordError(entity, record, result, manifestId) {
  const id = identityOf(entity, record);
  await prisma.syncImportError.create({ data: { kind: result.outcome === "deferred" ? "DEFERRED" : "IMPORT_FAILED", entity_type: entity, production_id: id.production_id, sync_ref: id.sync_ref, entity_key: id.entity_key ?? undefined, record, error_message: result.message, manifest_id: manifestId } });
}

/** Retries unresolved DEFERRED records (oldest first). */
async function retryDeferred(manifestId, tally) {
  const pending = await prisma.syncImportError.findMany({ where: { kind: "DEFERRED", resolved_at: null }, orderBy: { id: "asc" } });
  for (const e of pending.sort((a, b) => MIRROR_ORDER.indexOf(a.entity_type) - MIRROR_ORDER.indexOf(b.entity_type))) {
    const result = await applyOne(e.entity_type, e.record);
    if (result.outcome === "applied") {
      await prisma.syncImportError.update({ where: { id: e.id }, data: { resolved_at: new Date(), resolution: `Applied on retry (package ${manifestId}).` } });
      tally.retriedApplied++;
    } else {
      const attempts = e.attempt_count + 1;
      await prisma.syncImportError.update({ where: { id: e.id }, data: { attempt_count: attempts, import_attempt_at: new Date(), error_message: result.message, ...(attempts >= MAX_DEFERRALS || result.outcome !== "deferred" ? { kind: "IMPORT_FAILED" } : {}) } });
      tally.retriedStillPending++;
    }
  }
}

// ── Deletions with the protected-data rule (§G.6) ──
async function unacceptedOutbox(syncRefs) {
  if (!syncRefs.length) return 0;
  return prisma.syncOutbox.count({ where: { sync_ref: { in: syncRefs }, status: { not: "ACCEPTED" } } });
}

async function protectionReasons(entity, row) {
  const reasons = [];
  if (entity === "Vendor") {
    if (await prisma.vendorLocalOverlay.findUnique({ where: { vendor_id: row.id } })) reasons.push("it has a local overlay (local suspension or note)");
    const localItems = await prisma.menuItem.findMany({ where: { vendor_id: row.id, is_local_only: true }, select: { sync_ref: true } });
    if (localItems.length) reasons.push(`${localItems.length} local-only menu item(s) depend on it`);
    if (await unacceptedOutbox([row.sync_ref, ...localItems.map((i) => i.sync_ref)])) reasons.push("unsubmitted or unconfirmed local changes exist");
    if (await prisma.supportCase.count({ where: { vendor_id: row.id } })) reasons.push("local support cases refer to it");
  } else if (entity === "MenuItem") {
    if (await unacceptedOutbox([row.sync_ref])) reasons.push("unsubmitted or unconfirmed local changes exist");
    if (await prisma.collectionItem.count({ where: { menu_item_id: row.id, collection: { is_local_only: true } } })) reasons.push("a local-only collection contains it");
  } else if (entity === "Collection" || entity === "Category") {
    if (await unacceptedOutbox([row.sync_ref])) reasons.push("unsubmitted or unconfirmed local changes exist");
  } else if (entity === "Order") {
    if (await prisma.supportCase.count({ where: { order_id: row.id } })) reasons.push("local support cases refer to it");
  } else if (entity === "User") {
    if (await prisma.vendor.count({ where: { user_id: row.id } })) reasons.push("the account still owns a business here");
    if (await prisma.supportCase.count({ where: { opened_by_id: row.id } })) reasons.push("local support cases were opened by it");
  }
  const syncRef = row.sync_ref ?? row.user_ref ?? null;
  if (syncRef && await prisma.syncImportError.count({ where: { sync_ref: syncRef, resolved_at: null, kind: { not: "PROTECTED_REMOVAL" } } })) reasons.push("unresolved import errors refer to it");
  return reasons;
}

const DELETE_ORDER = ["Favorite", "Promo", "Review", "Order", "Collection", "MenuItem", "Vendor", "Category", "User"];
const MODEL = { Promo: "promo", Review: "review", Order: "order", Collection: "collection", MenuItem: "menuItem", Vendor: "vendor", Category: "category", User: "user" };

async function findMirror(del) {
  if (del.entity_type === "Favorite") {
    const k = del.entity_key || {};
    const u = await prisma.user.findUnique({ where: { user_ref: String(k.user_ref) }, select: { id: true } });
    const v = k.vendor_sync_ref ? await prisma.vendor.findUnique({ where: { sync_ref: k.vendor_sync_ref }, select: { id: true } }) : null;
    return u && v ? await prisma.favorite.findUnique({ where: { user_id_vendor_id: { user_id: u.id, vendor_id: v.id } } }) : null;
  }
  if (del.entity_type === "User") {
    const u = await prisma.user.findUnique({ where: { user_ref: String(del.entity_key?.user_ref) }, select: { id: true, user_ref: true, sync_source: true } });
    return u?.sync_source === "PRODUCTION_MIRROR" ? u : null; // never delete an account created here
  }
  const model = prisma[MODEL[del.entity_type]];
  if (!model) return null;
  if (["Vendor", "MenuItem", "Category", "Collection"].includes(del.entity_type)) {
    const row = del.sync_ref ? await model.findUnique({ where: { sync_ref: del.sync_ref } }) : null;
    return row && !row.is_local_only ? row : null; // only mirrors; local-only rows are never removed by sync
  }
  return del.production_id ? model.findUnique({ where: { production_id: del.production_id } }) : null;
}

async function applyDeletions(deletions, manifestId, tally) {
  const sorted = [...deletions].sort((a, b) => DELETE_ORDER.indexOf(a.entity_type) - DELETE_ORDER.indexOf(b.entity_type));
  for (const del of sorted) {
    const row = await findMirror(del);
    if (!row) { tally.deletionsNotPresent++; continue; }
    const reasons = del.entity_type === "Favorite" ? [] : await protectionReasons(del.entity_type, row);
    if (reasons.length) {
      const already = await prisma.syncImportError.findFirst({ where: { kind: "PROTECTED_REMOVAL", entity_type: del.entity_type, sync_ref: del.sync_ref ?? del.entity_key?.user_ref ?? null, production_id: del.production_id ?? null, resolved_at: null } });
      if (!already) await prisma.syncImportError.create({ data: { kind: "PROTECTED_REMOVAL", entity_type: del.entity_type, production_id: del.production_id ?? null, sync_ref: del.sync_ref ?? del.entity_key?.user_ref ?? null, entity_key: del.entity_key ?? undefined, record: del, error_message: `Production removed this record, but the local mirror was kept because ${reasons.join("; ")}.`, manifest_id: manifestId } });
      tally.deletionsProtected++;
      continue;
    }
    try {
      await prisma.$transaction(async (tx) => {
        await markSyncImport(tx);
        if (del.entity_type === "Favorite") await tx.favorite.delete({ where: { user_id_vendor_id: { user_id: row.user_id, vendor_id: row.vendor_id } } });
        else await tx[MODEL[del.entity_type]].delete({ where: { id: row.id } });
      });
      tally.deletionsApplied++;
    } catch (err) {
      await prisma.syncImportError.create({ data: { kind: "IMPORT_FAILED", entity_type: del.entity_type, production_id: del.production_id ?? null, sync_ref: del.sync_ref ?? null, entity_key: del.entity_key ?? undefined, record: del, error_message: `The local mirror could not be removed (${err?.code || "error"}).`, manifest_id: manifestId } });
      tally.deletionsFailed++;
    }
  }
}

// ── D-6: rows that existed before the first full import ──
const CATEGORY_A_MODELS = [["Vendor", "vendor"], ["MenuItem", "menuItem"], ["Category", "category"], ["Collection", "collection"]];
const unpreparedWhere = { is_local_only: false, sync_source: null };

export async function preparePreview(actor) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  requireSyncRole("OFFLINE");
  const counts = {};
  for (const [name, model] of CATEGORY_A_MODELS) counts[name] = await prisma[model].count({ where: unpreparedWhere });
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { counts, total, effect: total ? "These rows were created in this workspace before the first synchronization. Preparing marks them as local-only drafts (is_local_only = true): they keep their identity, are never overwritten by Production, and can be submitted later." : "Nothing to prepare: no unclassified rows." };
}

export async function prepare(actor, { reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = parseReason(rawReason);
  return prisma.$transaction(async (tx) => {
    const counts = {};
    for (const [name, model] of CATEGORY_A_MODELS) counts[name] = (await tx[model].updateMany({ where: unpreparedWhere, data: { is_local_only: true } })).count;
    await audit.record({ actor: auditActor(actor), action: "sync.full.prepared", target: { type: "SyncWorkspace", id: "local" }, reason, details: auditDetails(actor, { classified_local_only: counts }), req }, tx);
    return { classifiedLocalOnly: counts };
  });
}

// ── The import ──
export async function importPreview(actor, { path: dir }) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  requireSyncRole("OFFLINE");
  const verified = verifyPackage(path.resolve(String(dir || "")), { trustedKeys: await trustedPeerSigners(), expected: { direction: "PRODUCTION_TO_OFFLINE", packageTypes: new Set(["FULL", "INCREMENTAL"]) }, opener: await sealedOpener() });
  checkMirrorPayload(verified.payload);
  const known = await prisma.syncPackage.findUnique({ where: { manifest_id: verified.manifest.manifest_id } });
  return {
    manifestId: verified.manifest.manifest_id, packageType: verified.manifest.package_type, snapshotAt: verified.manifest.snapshot_at,
    signedBy: verified.manifest.signing_key_fingerprint, verified: true,
    counts: Object.fromEntries(Object.entries(verified.payload.entities).map(([k, v]) => [k, v.length])), deletions: verified.payload.deletions.length,
    alreadyImported: known ? known.payload_hash === verified.manifest.payload_hash : false,
  };
}

export async function importPackage(actor, { path: dir, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = parseReason(rawReason);
  const folder = path.resolve(String(dir || ""));
  let verified;
  try {
    verified = verifyPackage(folder, { trustedKeys: await trustedPeerSigners(), expected: { direction: "PRODUCTION_TO_OFFLINE", packageTypes: new Set(["FULL", "INCREMENTAL"]) }, opener: await sealedOpener() });
    checkMirrorPayload(verified.payload);
  } catch (err) {
    if (err instanceof PackageVerificationError || err instanceof PolicyError) {
      const peek = (() => { try { return peekManifest(folder); } catch { return null; } })();
      await audit.record({ actor: auditActor(actor), action: "sync.package.refused", target: { type: "SyncPackage", id: peek?.manifest_id ?? null }, reason, details: auditDetails(actor, { code: err.code }), req });
      throw new AppError(`${err.message} Nothing was imported.`, 422, err.code);
    }
    throw err;
  }
  const { manifest, payload } = verified;
  // Correction 10: same id + same hash -> original result; same id + different content -> refused.
  const known = await prisma.syncPackage.findUnique({ where: { manifest_id: manifest.manifest_id } });
  if (known) {
    if (known.payload_hash !== manifest.payload_hash) throw new AppError(`A different package with manifest ${manifest.manifest_id} was already imported. This one was refused and nothing was imported.`, 409, "MANIFEST_CONTENT_MISMATCH");
    return { alreadyImported: true, manifestId: manifest.manifest_id, result: known.result_receipt };
  }
  if (manifest.package_type === "FULL") {
    const preview = await preparePreview(actor);
    if (preview.total) throw new AppError(`This workspace holds ${preview.total} record(s) created before the first synchronization. Run sync:full:prepare first so they are kept as local-only drafts (decision D-6). Nothing was imported.`, 409, "SYNC_PREPARE_REQUIRED");
  } else if (!(await prisma.syncCheckpoint.count({ where: { direction: "INBOUND" } }))) {
    throw new AppError("Import the full synchronization package before any incremental package. Nothing was imported.", 409, "SYNC_FULL_REQUIRED");
  }

  const run = await startRun({ kind: `IMPORT_${manifest.package_type}`, direction: "PRODUCTION_TO_OFFLINE", manifestId: manifest.manifest_id, actorLabel: actor.label });
  const tally = { applied: {}, deferred: 0, failed: 0, unexpected: 0, retriedApplied: 0, retriedStillPending: 0, deletionsApplied: 0, deletionsProtected: 0, deletionsNotPresent: 0, deletionsFailed: 0 };
  const brokenTypes = new Set();
  try {
    // Images first, so mirrored rows point at local copies (limitation B).
    const imageMap = await materializeImages(prisma, verified.files, manifest.manifest_id);
    tally.imagesLocalized = localizeRecords(payload.entities, imageMap);
    tally.imagesStored = verified.files.length;
    await retryDeferred(manifest.manifest_id, tally);
    for (const entity of MIRROR_ORDER) {
      tally.applied[entity] = 0;
      for (const record of payload.entities[entity] || []) {
        const result = await applyOne(entity, record);
        if (result.outcome === "applied") { tally.applied[entity]++; continue; }
        if (result.outcome === "deferred") tally.deferred++;
        else if (result.outcome === "failed") tally.failed++;
        else { tally.unexpected++; brokenTypes.add(entity); }
        await recordError(entity, record, result, manifest.manifest_id);
      }
    }
    await applyDeletions(payload.deletions || [], manifest.manifest_id, tally);
    // Checkpoints: per type, only when the type had no unexpected failure.
    for (const [entity, cursor] of Object.entries(payload.cursors || {})) {
      if (brokenTypes.has(entity)) continue;
      await prisma.syncCheckpoint.upsert({
        where: { entity_type_direction: { entity_type: entity, direction: "INBOUND" } },
        create: { entity_type: entity, direction: "INBOUND", last_synced_at: new Date(cursor.at), last_synced_id: cursor.id, manifest_id: manifest.manifest_id },
        update: { last_synced_at: new Date(cursor.at), last_synced_id: cursor.id, manifest_id: manifest.manifest_id, updated_at: new Date() },
      });
    }
    const status = tally.unexpected || tally.failed || tally.deferred || tally.deletionsProtected || tally.deletionsFailed ? "PARTIAL" : "SUCCEEDED";
    const summary = { manifest_id: manifest.manifest_id, package_type: manifest.package_type, snapshot_at: manifest.snapshot_at, status, tally, checkpoints_held_back: [...brokenTypes] };
    await prisma.$transaction(async (tx) => {
      await tx.syncPackage.create({ data: { manifest_id: manifest.manifest_id, environment_id: "OFFLINE", package_type: manifest.package_type, direction: "PRODUCTION_TO_OFFLINE", status: "IMPORTED", payload_hash: manifest.payload_hash, entity_count: manifest.entity_count, signing_key_fingerprint: manifest.signing_key_fingerprint, snapshot_at: d(manifest.snapshot_at), received_at: new Date(), validated_at: new Date(), imported_at: new Date(), result_receipt: summary, package_path: folder, sealed: Boolean(manifest.sealed), origin_actor_label: "PRODUCTION" } });
      await audit.record({ actor: auditActor(actor), action: "sync.package.imported", target: { type: "SyncPackage", id: manifest.manifest_id }, reason, details: auditDetails(actor, { manifest_id: manifest.manifest_id, signing_key_fingerprint: manifest.signing_key_fingerprint, package_type: manifest.package_type, status, tally }), req }, tx);
    });
    await finishRun(run.id, { status: status === "SUCCEEDED" ? "SUCCEEDED" : "PARTIAL", counts: tally });
    return { alreadyImported: false, ...summary };
  } catch (err) {
    await finishRun(run.id, { status: "FAILED", error: err?.code || err?.message });
    throw err;
  }
}

/** Marks an import error resolved after the Owner has dealt with it (explicit, audited). */
export async function resolveError(actor, { id: rawId, resolution, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = await routineReason(rawReason);
  const id = Number(rawId);
  const row = Number.isSafeInteger(id) ? await prisma.syncImportError.findUnique({ where: { id } }) : null;
  if (!row) throw new AppError("Import error not found.", 404, "NOT_FOUND");
  if (row.resolved_at) throw CONFLICT("This import error is already resolved.");
  const text = String(resolution || reason || "").trim().slice(0, 500);
  if (!text) throw new AppError("Describe how the error was resolved (or give a reason).", 400, "VALIDATION");
  return prisma.$transaction(async (tx) => {
    const updated = await tx.syncImportError.update({ where: { id }, data: { resolved_at: new Date(), resolution: text } });
    await audit.record({ actor: auditActor(actor), action: "sync.import_error.resolved", target: { type: "SyncImportError", id }, reason, details: auditDetails(actor, { kind: row.kind, entity_type: row.entity_type }), req }, tx);
    return updated;
  });
}
