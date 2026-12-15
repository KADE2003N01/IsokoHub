// One step of the two-sided synchronization test, run in its own process so each side has its
// own environment (ISOKOHUB_SYNC_ROLE, database, storage root), like two real machines.
// Started only by tests/sync/sync-e2e.test.js, which has already validated the target database.
//   node driver.js '<json {step, args}>'   ->  last stdout line: @@RESULT <json> | @@ERROR <json>
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const { step, args = {} } = JSON.parse(process.argv[2]);

const prisma = (await import("../../src/utils/prisma.js")).default;
const { config } = await import("../../src/config/env.js");
const { terminalActor } = await import("../../src/platform/actors.js");
const keys = await import("../../src/sync/keys.js");
const extract = await import("../../src/sync/extract.js");
const importer = await import("../../src/sync/importer.js");
const submission = await import("../../src/sync/submission.js");
const { setActor, userActor } = await import("../../src/sync/actorContext.js");
const { syncRefusal } = await import("../../src/sync/dbRefusals.js");

// Belt and braces: the database must be an isokohub_local_test* database on loopback.
const [{ db }] = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
if (!/^isokohub_local_test_sync_e2e_/.test(db) || config.databaseTarget.environment !== "TESTING") {
  console.log(`@@ERROR ${JSON.stringify({ code: "WRONG_TARGET", message: "Refusing: not an e2e test database." })}`);
  process.exit(1);
}

// The Owner, as the CLI builds it after the authenticator code was verified (TOTP itself is
// covered by totp.unit.test.js; this test exercises what happens after verification).
async function owner() {
  let o = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" } });
  if (!o) o = await prisma.user.create({ data: { name: "E2E Owner", role: "PLATFORM_OWNER", email: `owner-${process.env.E2E_RUN}@example.test` } });
  return terminalActor("sync-e2e", { owner: o, host: "e2e" });
}
const R = "Synchronization end-to-end test";
const expectError = async (fn) => { try { await fn(); return null; } catch (e) { return { code: e.code ?? null, message: String(e.message || "").slice(0, 300), mapped: syncRefusal(e)?.code ?? null }; } };

const STEPS = {
  // ── Production fixtures (real rows; this database exists only for this run) ──
  async "P:setup"() {
    const run = process.env.E2E_RUN;
    const vendorUser = await prisma.user.create({ data: { name: "Mirror Vendor", role: "VENDOR", email: `v-${run}@example.test`, password_hash: "argon2-hash-must-never-sync", phone: "0780000001" } });
    const customer = await prisma.user.create({ data: { name: "Mirror Customer", role: "CUSTOMER", email: `c-${run}@example.test`, password_hash: "argon2-hash-must-never-sync" } });
    const category = await prisma.category.create({ data: { name: `Rice ${run}`, slug: `rice-${run}` } });
    const doomed = await prisma.category.create({ data: { name: `Temp ${run}`, slug: `temp-${run}` } });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
    const imageName = `${Date.now()}-${"a1b2c3d4e5f6"}.png`;
    fs.mkdirSync(process.env.ISOKOHUB_UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.ISOKOHUB_UPLOAD_DIR, imageName), png);
    const vendor = await prisma.vendor.create({ data: { user_id: vendorUser.id, shop_name: "Mirror Shop", location: "Huye", phone: "0780000001", approval_status: "APPROVED", image_url: `/uploads/${imageName}`, fixed_hours: false, delivery_arranged: true } });
    const m1 = await prisma.menuItem.create({ data: { vendor_id: vendor.id, name: "Rice bowl", price: 1500 } });
    const m2 = await prisma.menuItem.create({ data: { vendor_id: vendor.id, name: "Beans", price: 800 } });
    const order = await prisma.order.create({ data: { code: `E2E-${run}`, customer_id: customer.id, vendor_id: vendor.id, pickup_time: new Date(), subtotal: 1500, total_amount: 1500, items: { create: [{ menu_item_id: m1.id, quantity: 1, unit_price: 1500, subtotal: 1500 }] } } });
    // An arranged delivery order with a negotiated appointment (migration w).
    const day = (n) => new Date(Date.now() + n * 864e5);
    const arranged = await prisma.order.create({ data: {
      code: `E2E-A-${run}`, customer_id: customer.id, vendor_id: vendor.id, subtotal: 800, total_amount: 800, fulfilment: "DELIVERY_ARRANGED",
      schedule_status: "CONFIRMED", requested_for: day(3), appointment_for: day(5), production_from: day(1), production_to: day(4), ready_by: day(4),
      delivery_address: "Private address must never sync", schedule_note: "Gate code at the shop", schedule_version: 2,
      items: { create: [{ menu_item_id: m2.id, quantity: 1, unit_price: 800, subtotal: 800 }] },
      schedule_events: { create: [
        { kind: "REQUESTED", status_after: "REQUESTED", for_at: day(3), actor_id: customer.id, actor_role: "CUSTOMER", actor_label: `user ${customer.user_ref}`, environment: "PRODUCTION" },
        { kind: "PROPOSED", status_after: "PROPOSED", for_at: day(5), reason: "Paint drying", actor_id: vendorUser.id, actor_role: "VENDOR", actor_label: `user ${vendorUser.user_ref}`, environment: "PRODUCTION", notice_status: "SENT" },
        { kind: "ACCEPTED", status_after: "CONFIRMED", for_at: day(5), actor_id: customer.id, actor_role: "CUSTOMER", actor_label: `user ${customer.user_ref}`, environment: "PRODUCTION" },
      ] },
    } });
    return { arrangedCode: arranged.code, appointmentFor: arranged.appointment_for.toISOString(), imageUrl: `/uploads/${imageName}`, imageSha: crypto.createHash("sha256").update(png).digest("hex"), vendorUserRef: vendorUser.user_ref, customerRef: customer.user_ref, vendorSyncRef: vendor.sync_ref, vendorId: vendor.id, m1: { id: m1.id, syncRef: m1.sync_ref }, m2: { id: m2.id, syncRef: m2.sync_ref }, categorySyncRef: category.sync_ref, doomedCategory: { id: doomed.id, syncRef: doomed.sync_ref }, orderCode: order.code };
  },
  async "keygen"() {
    const actor = await owner();
    const out = {};
    for (const purpose of args.purposes) { const r = await keys.generate(actor, { purpose, reason: R }); out[purpose] = { publicKey: r.key.publicKey, fingerprint: r.key.fingerprint }; }
    return out;
  },
  async "install"() {
    const actor = await owner();
    for (const k of args.keys) await keys.installPeer(actor, { ...k, reason: R });
    const wrong = await expectError(() => keys.installPeer(actor, { ...args.keys[0], fingerprint: "0".repeat(64), reason: R }));
    return { installed: args.keys.length, wrongFingerprint: wrong };
  },
  async "P:extract"() {
    const actor = await owner();
    return extract.extract(actor, { type: args.type, requestPath: args.requestPath ?? null, reason: R });
  },
  async "O:prepare-and-import"() {
    const actor = await owner();
    const prepared = await importer.prepare(actor, { reason: R });
    const result = await importer.importPackage(actor, { path: args.path, reason: R });
    const again = await importer.importPackage(actor, { path: args.path, reason: R });
    return { prepared, result, againAlreadyImported: again.alreadyImported };
  },
  async "O:import"() {
    const actor = await owner();
    return importer.importPackage(actor, { path: args.path, reason: R });
  },
  async "O:inspect-mirror"() {
    const vendorUser = await prisma.user.findUnique({ where: { user_ref: args.vendorUserRef } });
    const vendor = await prisma.vendor.findUnique({ where: { sync_ref: args.vendorSyncRef } });
    const order = await prisma.order.findFirst({ where: { code: args.orderCode } });
    return {
      vendorUser: vendorUser && { syncSource: vendorUser.sync_source, hasPassword: vendorUser.password_hash != null, hasTotp: vendorUser.totp_secret_enc != null, hasPhone: vendorUser.phone != null },
      vendor: vendor && { syncSource: vendor.sync_source, isLocalOnly: vendor.is_local_only, productionId: vendor.production_id, approval: vendor.approval_status },
      order: order && { productionId: order.production_id, syncSource: order.sync_source },
      arranged: await (async () => {
        if (!args.arrangedCode) return null;
        const o = await prisma.order.findFirst({ where: { code: args.arrangedCode }, include: { schedule_events: { orderBy: { id: "asc" } } } });
        return o && { fulfilment: o.fulfilment, status: o.schedule_status, appointmentFor: o.appointment_for?.toISOString(), pickupTime: o.pickup_time, deliveryAddress: o.delivery_address, readyBy: !!o.ready_by, version: o.schedule_version,
          events: o.schedule_events.map((e) => ({ kind: e.kind, actorRole: e.actor_role, actorLabel: e.actor_label, environment: e.environment, reason: e.reason, notice: e.notice_status, actorId: e.actor_id })) };
      })(),
      vendorScheduling: vendor && { fixedHours: vendor.fixed_hours, delivery: vendor.delivery_arranged },
      menuItems: await prisma.menuItem.count({ where: { vendor_id: vendor?.id ?? -1 } }),
      doomedCategoryPresent: Boolean(await prisma.category.findUnique({ where: { sync_ref: args.doomedSyncRef } })),
      outboxEntries: await prisma.syncOutbox.count(),
      image: await (async () => {
        const m = await prisma.mirroredFile.findFirst({ where: { entity_ref: args.vendorSyncRef } });
        const local = vendor?.image_url && path.join(process.env.ISOKOHUB_UPLOAD_DIR, vendor.image_url.replace("/uploads/", ""));
        return { url: vendor?.image_url, originalUrl: m?.original_url ?? null, fileSha: local && fs.existsSync(local) ? crypto.createHash("sha256").update(fs.readFileSync(local)).digest("hex") : null, recordedSha: m?.sha256 ?? null };
      })(),
    };
  },
  // Database-level read-only mirrors (D-7 b) and orders read-only offline.
  async "O:guard"() {
    const vendor = await prisma.vendor.findUnique({ where: { sync_ref: args.vendorSyncRef } });
    const order = await prisma.order.findFirst({ where: { code: args.orderCode } });
    return {
      mirrorVendorUpdate: await expectError(() => prisma.vendor.update({ where: { id: vendor.id }, data: { shop_name: "Edited offline" } })),
      mirrorMenuDelete: await expectError(() => prisma.menuItem.deleteMany({ where: { vendor_id: vendor.id } })),
      orderUpdate: await expectError(() => prisma.order.update({ where: { id: order.id }, data: { status: "CANCELLED" } })),
      scheduleInsert: await expectError(() => prisma.orderScheduleEvent.create({ data: { order_id: order.id, kind: "PROPOSED", status_after: "PROPOSED", environment: "OFFLINE" } })),
      unchanged: (await prisma.vendor.findUnique({ where: { id: vendor.id } })).shop_name,
    };
  },
  // Offline work by a (mirrored) vendor and by a local-only vendor account.
  // Local decisions on a Production business: overlay suspension, hidden locally, kept across imports.
  async "O:overlay"() {
    const vendors = await import("../../src/platform/vendors/service.js");
    const { VISIBLE_VENDOR } = await import("../../src/utils/marketplace.js");
    const actor = await owner();
    const v = await prisma.vendor.findUnique({ where: { sync_ref: args.vendorSyncRef } });
    const visible = () => prisma.vendor.count({ where: { id: v.id, ...VISIBLE_VENDOR } });
    const before = await visible();
    const shaped = await vendors.suspendBusiness(actor, v.id, "Local health inspection pending");
    const during = await visible();
    const row = await prisma.vendor.findUnique({ where: { id: v.id } });
    const again = await expectError(() => vendors.suspendBusiness(actor, v.id, "Second suspension attempt"));
    await vendors.setLocalNote(actor, v.id, "Inspector visits on Monday", "Record the inspection date");
    const audits = await prisma.auditLog.findMany({ where: { action: { in: ["business.suspended.local", "business.note.local.set"] } }, select: { action: true, details: true } });
    return { before, during, productionRowUntouched: row.suspended_at === null, origin: shaped.business?.origin, localSuspension: Boolean(shaped.business?.localSuspension), again: again?.code, audits: audits.map((a) => ({ action: a.action, localOnly: a.details?.local_only })) };
  },
  async "O:overlay-after-import"() {
    const vendors = await import("../../src/platform/vendors/service.js");
    const { VISIBLE_VENDOR } = await import("../../src/utils/marketplace.js");
    const actor = await owner();
    const v = await prisma.vendor.findUnique({ where: { sync_ref: args.vendorSyncRef }, include: { local_overlay: true } });
    const keptAcrossImport = Boolean(v.local_overlay?.suspended_at) && v.local_overlay?.note === "Inspector visits on Monday";
    await vendors.reinstateBusiness(actor, v.id, "Inspection passed");
    const visible = await prisma.vendor.count({ where: { id: v.id, ...VISIBLE_VENDOR } });
    return { keptAcrossImport, visibleAfterReinstate: visible };
  },
  async "O:local-work"() {
    const run = process.env.E2E_RUN;
    const vendor = await prisma.vendor.findUnique({ where: { sync_ref: args.vendorSyncRef }, include: { user: true } });
    const localUser = await prisma.user.create({ data: { name: "Offline-only vendor", role: "VENDOR", email: `local-${run}@example.test` } });
    const made = await prisma.$transaction(async (tx) => {
      await setActor(tx, userActor(vendor.user));
      const item = await tx.menuItem.create({ data: { vendor_id: vendor.id, name: "Offline special", price: 2000 } });
      const category = await tx.category.create({ data: { name: `Offline cat ${run}`, slug: `offline-cat-${run}` } });
      const collection = await tx.collection.create({ data: { title: "Offline picks", slug: `offline-picks-${run}`, items: { create: [{ menu_item_id: item.id, position: 1 }] } } });
      return { item, category, collection };
    });
    const localVendor = await prisma.$transaction(async (tx) => {
      await setActor(tx, userActor(localUser));
      return tx.vendor.create({ data: { user_id: localUser.id, shop_name: "Offline-only shop", location: "Huye", phone: "0780000002" } });
    });
    // A later edit of the same draft in the same transaction window collapses into one entry;
    // a separate edit adds an UPDATE entry.
    await prisma.$transaction(async (tx) => { await setActor(tx, userActor(vendor.user)); await tx.menuItem.update({ where: { id: made.item.id }, data: { price: 2100 } }); });
    const outbox = await prisma.syncOutbox.findMany({ orderBy: { id: "asc" }, select: { id: true, entity_type: true, operation: true, actor_role: true, actor_label: true, status: true, sync_ref: true } });
    return { itemSyncRef: made.item.sync_ref, itemLocal: made.item.is_local_only, categorySyncRef: made.category.sync_ref, collectionSyncRef: made.collection.sync_ref, localVendorSyncRef: localVendor.sync_ref, localUserRef: localUser.user_ref, outbox };
  },
  async "O:assemble-export-transfer"() {
    const actor = await owner();
    const preview = await submission.assemblePreview(actor);
    const assembled = await submission.assemble(actor, { reason: R });
    const exported = await submission.exportPackage(actor, { manifestId: assembled.package.manifestId, to: args.transferDir, reason: R });
    const transferred = await submission.transfer(actor, { manifestId: assembled.package.manifestId, reason: R });
    const abandonAfterTransfer = await expectError(() => submission.abandon(actor, { manifestId: assembled.package.manifestId, reason: R }));
    const noCode = await expectError(() => submission.assemble(terminalActor("no-owner-code"), { reason: R }));
    const statuses = await prisma.syncOutbox.groupBy({ by: ["status"], _count: true });
    return { preview: preview.pendingEntries, manifestId: assembled.package.manifestId, files: assembled.files, copiedTo: exported.copiedTo, verifiedCopy: exported.verified, transferred: transferred.package.status, abandonAfterTransfer, noCode, statuses };
  },
  async "O:abandon-flow"() {
    const actor = await owner();
    const vendor = await prisma.vendor.findUnique({ where: { sync_ref: args.vendorSyncRef }, include: { user: true } });
    await prisma.$transaction(async (tx) => { await setActor(tx, userActor(vendor.user)); await tx.menuItem.create({ data: { vendor_id: vendor.id, name: "Abandoned draft", price: 100 } }); });
    const a = await submission.assemble(actor, { reason: R });
    const abandoned = await submission.abandon(actor, { manifestId: a.package.manifestId, reason: R });
    const pending = await prisma.syncOutbox.count({ where: { status: "PENDING" } });
    return { abandoned: abandoned.package.status, returned: abandoned.entriesReturnedToPending, pending };
  },
  async "P:receive"() {
    const actor = await owner();
    return submission.receive(actor, { path: args.path, reason: R });
  },
  async "P:review-apply"() {
    const actor = await owner();
    const review = await submission.review(actor, { manifestId: args.manifestId });
    const applied = await submission.apply(actor, { manifestId: args.manifestId, reason: R });
    const again = await submission.apply(actor, { manifestId: args.manifestId, reason: R });
    const receivedAgain = await submission.receive(actor, { path: args.path, reason: R });
    return { reviewEntries: review.entries.length, status: applied.package.status, receipt: applied.receipt, receiptPath: applied.receiptPath, againAlreadyApplied: again.alreadyApplied, receivedAgain: receivedAgain.alreadyReceived };
  },
  async "P:inspect-applied"() {
    const item = await prisma.menuItem.findUnique({ where: { sync_ref: args.itemSyncRef } });
    const collection = await prisma.collection.findUnique({ where: { sync_ref: args.collectionSyncRef }, include: { items: true } });
    const localVendor = await prisma.vendor.findUnique({ where: { sync_ref: args.localVendorSyncRef } });
    const audits = await prisma.auditLog.findMany({ where: { action: { startsWith: "sync.applied." } }, orderBy: { id: "asc" } });
    return {
      item: item && { syncSource: item.sync_source, price: item.price, isLocalOnly: item.is_local_only },
      collection: collection && { status: collection.status, items: collection.items.length, syncSource: collection.sync_source },
      localVendorCreated: Boolean(localVendor),
      audits: audits.map((a) => ({ action: a.action, actorRole: a.actor_role, environment: a.environment, origin: a.details?.origin ?? null, manifest: a.details?.manifest_id ?? null })),
    };
  },
  async "P:tamper-receive"() {
    const actor = await owner();
    const copy = path.join(args.scratch, "tampered");
    fs.cpSync(args.path, copy, { recursive: true });
    const p = path.join(copy, "payload.json");
    fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("Offline special", "Offline spicial"));
    const refused = await expectError(() => submission.receive(actor, { path: copy, reason: R }));
    const refusedAudit = await prisma.auditLog.count({ where: { action: "sync.package.refused" } });
    return { refused, refusedAudit };
  },
  async "O:confirm"() {
    const actor = await owner();
    const confirmed = await submission.confirm(actor, { receiptPath: args.receiptPath, reason: R });
    const again = await submission.confirm(actor, { receiptPath: args.receiptPath, reason: R });
    const rows = await prisma.syncOutbox.findMany({ where: { manifest_id: confirmed.package.manifestId }, orderBy: { id: "asc" }, select: { entity_type: true, status: true, outcome_reason: true, production_id: true } });
    const rejected = await prisma.syncOutbox.findFirst({ where: { status: "REJECTED" } });
    const requeued = rejected ? await submission.requeue(actor, { id: rejected.id, reason: R }) : null;
    return { confirmed: confirmed.package.status, entries: confirmed.entries, productionStatus: confirmed.productionStatus, againAlreadyConfirmed: again.alreadyConfirmed, rows, requeued };
  },
  async "P:change"() {
    await prisma.menuItem.update({ where: { id: args.m1Id }, data: { price: 1700 } });
    await prisma.category.delete({ where: { id: args.doomedCategoryId } });
    return { ok: true };
  },
  async "O:request"() {
    const actor = await owner();
    return extract.createIncrementalRequest(actor, { reason: R });
  },
  async "revoke-peer"() {
    const actor = await owner();
    const k = await prisma.syncKey.findFirst({ where: { ownership: "PEER", purpose: "SIGNING", status: "ACTIVE" } });
    await keys.revoke(actor, { id: k.id, reason: R });
    const deleteRefused = await expectError(() => prisma.syncKey.delete({ where: { id: k.id } }));
    return { revoked: k.fingerprint, deleteRefused: deleteRefused?.message?.includes("ISOKOHUB_SYNC_KEY_RETAINED") ?? false };
  },
  async "O:assemble-export"() {
    const actor = await owner();
    const a = await submission.assemble(actor, { reason: R });
    const e = await submission.exportPackage(actor, { manifestId: a.package.manifestId, to: args.transferDir, reason: R });
    return { manifestId: a.package.manifestId, copiedTo: e.copiedTo, entries: a.package.entityCount };
  },
  async "P:receive-expect-refusal"() {
    const actor = await owner();
    return { refused: await expectError(() => submission.receive(actor, { path: args.path, reason: R })), recorded: await prisma.syncPackage.count({ where: { manifest_id: args.manifestId } }) };
  },
  // Deferred import: a new Production business whose owner's email collides with a local account.
  async "P:new-vendor"() {
    const u = await prisma.user.create({ data: { name: "Second Vendor", role: "VENDOR", email: args.email } });
    const v = await prisma.vendor.create({ data: { user_id: u.id, shop_name: "Second Shop", location: "Huye", phone: "0780000003", approval_status: "APPROVED" } });
    const m = await prisma.menuItem.create({ data: { vendor_id: v.id, name: "Second item", price: 900 } });
    return { vendorSyncRef: v.sync_ref, itemSyncRef: m.sync_ref };
  },
  async "O:local-user"() {
    const u = await prisma.user.create({ data: { name: "Local clash", role: "CUSTOMER", email: args.email } });
    return { id: u.id };
  },
  async "O:fix-clash"() {
    await prisma.user.update({ where: { id: args.id }, data: { email: `renamed-${args.email}` } });
    return { ok: true };
  },
  async "O:import-state"() {
    return {
      vendorPresent: Boolean(await prisma.vendor.findUnique({ where: { sync_ref: args.vendorSyncRef } })),
      itemPresent: Boolean(await prisma.menuItem.findUnique({ where: { sync_ref: args.itemSyncRef } })),
      openErrors: await prisma.syncImportError.groupBy({ by: ["kind"], where: { resolved_at: null }, _count: true }),
    };
  },
  // Crash after the records were applied but before the import was recorded: re-importing is safe.
  async "O:crash-then-reimport"() {
    const actor = await owner();
    const counts = async () => ({ vendors: await prisma.vendor.count(), items: await prisma.menuItem.count(), users: await prisma.user.count(), mirrored: await prisma.mirroredFile.count() });
    const before = await counts();
    const { peekManifest } = await import("../../src/sync/package.js");
    const { manifest_id } = peekManifest(args.path);
    await prisma.syncPackage.delete({ where: { manifest_id } });
    const pkgPath = args.path;
    const again = await importer.importPackage(actor, { path: pkgPath, reason: R });
    return { before, after: await counts(), status: again.status, alreadyImported: again.alreadyImported };
  },
  async "O:tampered-import"() {
    const actor = await owner();
    const copy = path.join(args.scratch, "tampered-import");
    fs.cpSync(args.path, copy, { recursive: true });
    const p = path.join(copy, "payload.sealed");
    const b = fs.readFileSync(p); b[b.length - 1] ^= 0xff; fs.writeFileSync(p, b);
    const vendors = await prisma.vendor.count();
    const refused = await expectError(() => importer.importPackage(actor, { path: copy, reason: R }));
    return { refused: refused?.code, unchanged: (await prisma.vendor.count()) === vendors };
  },
  // Production crashed while applying (no receipt written): applying again gives the same outcome.
  async "P:crash-then-reapply"() {
    const actor = await owner();
    await prisma.syncPackage.update({ where: { manifest_id: args.manifestId }, data: { status: "VALIDATED", result_receipt: null, result_receipt_hash: null, accepted_at: null } });
    const items = await prisma.menuItem.count();
    const r = await submission.apply(actor, { manifestId: args.manifestId, reason: R });
    return { status: r.package.status, outcomes: r.receipt.entries.map((e) => `${e.outcome}:${e.reason_code}`), itemsUnchanged: (await prisma.menuItem.count()) === items };
  },
  async "O:assemble-export-after-abandon"() {
    const actor = await owner();
    await submission.abandon(actor, { manifestId: args.manifestId, reason: R });
    const a = await submission.assemble(actor, { reason: R });
    const e = await submission.exportPackage(actor, { manifestId: a.package.manifestId, to: args.transferDir, reason: R });
    return { manifestId: a.package.manifestId, copiedTo: e.copiedTo };
  },
  async "O:inspect-incremental"() {
    const m1 = await prisma.menuItem.findUnique({ where: { sync_ref: args.m1SyncRef } });
    const accepted = await prisma.menuItem.findUnique({ where: { sync_ref: args.itemSyncRef } });
    const audits = await prisma.auditLog.groupBy({ by: ["environment"], _count: true });
    return {
      m1Price: m1?.price, acceptedItem: accepted && { syncSource: accepted.sync_source, isLocalOnly: accepted.is_local_only, productionId: accepted.production_id },
      doomedCategoryPresent: Boolean(await prisma.category.findUnique({ where: { sync_ref: args.doomedSyncRef } })),
      auditEnvironments: audits.map((a) => a.environment),
    };
  },
};

try {
  if (!STEPS[step]) throw new Error(`Unknown step ${step}`);
  const result = await STEPS[step]();
  console.log(`@@RESULT ${JSON.stringify(result)}`);
  await prisma.$disconnect();
} catch (err) {
  console.log(`@@ERROR ${JSON.stringify({ code: err?.code ?? null, message: String(err?.message || err).slice(0, 500), stack: String(err?.stack || "").split("\n").slice(0, 6).join("\n") })}`);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
}
