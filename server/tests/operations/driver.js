// One step of the operations test (storage, backup, monitoring), in its own process.
// Started only by tests/operations/operations.test.js against a fresh per-run test database.
import fs from "node:fs";
import path from "node:path";

const { step, args = {} } = JSON.parse(process.argv[2]);
const prisma = (await import("../../src/utils/prisma.js")).default;
const { config } = await import("../../src/config/env.js");
const { terminalActor } = await import("../../src/platform/actors.js");
const storage = await import("../../src/operations/storage.js");
const backup = await import("../../src/operations/backup.js");
const monitoring = await import("../../src/operations/monitoring.js");
const vendors = await import("../../src/platform/vendors/service.js");
const { setActor } = await import("../../src/sync/actorContext.js");

const [{ db }] = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
if (!/^isokohub_local_test_ops_e2e_/.test(db) || config.databaseTarget.environment !== "TESTING") {
  console.log(`@@ERROR ${JSON.stringify({ code: "WRONG_TARGET", message: "Refusing: not an operations test database." })}`);
  process.exit(1);
}
async function owner() {
  let o = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" } });
  if (!o) o = await prisma.user.create({ data: { name: "Ops Owner", role: "PLATFORM_OWNER", email: `owner-${process.env.E2E_RUN}@example.test` } });
  return terminalActor("ops-e2e", { owner: o, host: "e2e" });
}
const noCode = () => terminalActor("no-owner-code", { host: "e2e" });
const R = "Operations integration test";
const err = async (fn) => { try { await fn(); return null; } catch (e) { return { code: e.code ?? null, message: String(e.message || "").slice(0, 300) }; } };
const UP = process.env.ISOKOHUB_UPLOAD_DIR;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const img = (name, ageDays = 0, bytes = PNG) => { fs.mkdirSync(UP, { recursive: true }); const p = path.join(UP, name); fs.writeFileSync(p, bytes); if (ageDays) { const t = new Date(Date.now() - ageDays * 86400000); fs.utimesSync(p, t, t); } return name; };

const STEPS = {
  async "storage"() {
    const actor = await owner();
    const run = process.env.E2E_RUN;
    // Files: referenced, referenced only by a PENDING submission, old orphan, fresh orphan.
    const referenced = img(`1700000000001-${"a".repeat(12)}.png`, 40);
    const pendingRef = img(`1700000000002-${"b".repeat(12)}.png`, 40);
    const oldOrphan = img(`1700000000003-${"c".repeat(12)}.png`, 40);
    const freshOrphan = img(`1700000000004-${"d".repeat(12)}.png`);
    const u = await prisma.user.create({ data: { name: "Store vendor", role: "VENDOR", email: `sv-${run}@example.test` } });
    const v = await prisma.vendor.create({ data: { user_id: u.id, shop_name: "Store shop", location: "Huye", phone: "0780000009", image_url: `/uploads/${referenced}` } });
    await prisma.$transaction(async (tx) => { await setActor(tx, { id: u.id, role: "VENDOR", label: "store vendor" }); await tx.menuItem.create({ data: { vendor_id: v.id, name: "Draft with photo", price: 100, image_url: `/uploads/${pendingRef}` } }); });
    // The draft's row is then deleted locally: only the pending outbox entry still refers to the photo.
    await prisma.$transaction(async (tx) => { await setActor(tx, { id: u.id, role: "VENDOR", label: "store vendor" }); await tx.menuItem.updateMany({ where: { name: "Draft with photo" }, data: { image_url: null } }); });
    const pendingOutbox = await prisma.syncOutbox.count({ where: { status: "PENDING", payload: { path: ["image_url"], equals: `/uploads/${pendingRef}` } } });
    // Private documents: an old orphan.
    fs.mkdirSync(path.join(process.env.ISOKOHUB_STORAGE_ROOT, "private"), { recursive: true });

    const quotaNoCode = await err(() => storage.setQuota(noCode(), { area: "PUBLIC_UPLOADS", limitBytes: 1048576, reason: R }));
    await storage.setQuota(actor, { area: "PUBLIC_UPLOADS", limitBytes: 1048576, warnPercent: 80, retentionDays: 30, reason: R });
    const overQuota = await err(() => storage.assertCapacity("PUBLIC_UPLOADS", 2 * 1048576));
    const essential = await storage.assertCapacity("PUBLIC_UPLOADS", 2 * 1048576, { essential: true });
    const usage = await storage.usage(actor);
    const pub = usage.areas.find((a) => a.area === "PUBLIC_UPLOADS");

    const preview = await storage.cleanupPreview(actor, { area: "PUBLIC_UPLOADS" });
    const wrongToken = await err(() => storage.cleanup(actor, { area: "PUBLIC_UPLOADS", token: "0000", reason: R }));
    const done = await storage.cleanup(actor, { area: "PUBLIC_UPLOADS", token: preview.token, reason: R });
    const exists = (n) => fs.existsSync(path.join(UP, n));
    const afterCleanup = { referenced: exists(referenced), pendingRef: exists(pendingRef), oldOrphan: exists(oldOrphan), freshOrphan: exists(freshOrphan) };
    const q = await storage.quarantine(actor);
    const restored = await storage.restoreQuarantine(actor, { batch: done.batch, reason: R });
    const afterRestore = exists(oldOrphan);
    // Integrity: a "png" that is not one.
    img(`1700000000005-${"e".repeat(12)}.png`, 0, Buffer.from("not an image at all"));
    const integrity = await storage.verifyIntegrity(actor, { area: "PUBLIC_UPLOADS" });
    const audits = await prisma.auditLog.findMany({ where: { action: { startsWith: "storage." } }, select: { action: true, environment: true } });
    return { quotaNoCode: quotaNoCode?.code, overQuota: overQuota?.code, essentialAllowed: essential.limited, pubState: pub.state, pubQuota: pub.quota?.limitBytes, environment: usage.environment, pendingOutbox,
      candidates: preview.candidates.map((c) => c.file), kept: preview.kept, wrongToken: wrongToken?.code, moved: done.moved, afterCleanup, quarantineBatches: q.batches.length, restored: restored.restored, afterRestore,
      integrityProblems: integrity.problems.map((p) => p.file), audits: audits.map((a) => `${a.action}:${a.environment}`) };
  },

  async "backup"() {
    const actor = await owner();
    const noCodeCreate = await err(() => backup.create(noCode(), { reason: R }));
    const first = await backup.create(actor, { reason: R });
    // A change after the backup, which a restore must undo.
    await prisma.user.create({ data: { name: "Created after backup", role: "CUSTOMER", email: `after-${process.env.E2E_RUN}@example.test` } });
    const second = await backup.create(actor, { reason: R });
    // Corrupt the second backup file.
    const f = path.join(storage.backupsDir(), second.backup.file);
    const b = fs.readFileSync(f); b[Math.floor(b.length / 2)] ^= 0xff; fs.writeFileSync(f, b);
    const corrupted = await backup.verify(actor, { id: second.backup.id });
    const previewBad = await backup.restorePreview(actor, { id: second.backup.id });
    const previewGood = await backup.restorePreview(actor, { id: first.backup.id });
    const wrongConfirm = await err(() => backup.restore(actor, { id: first.backup.id, confirmDatabase: "isokohub_local", reason: R }));
    const restored = await backup.restore(actor, { id: first.backup.id, confirmDatabase: previewGood.target.database, reason: R });
    const userGone = !(await prisma.user.findFirst({ where: { name: "Created after backup" } }));
    const history = await prisma.backupRecord.findMany({ orderBy: { id: "asc" }, select: { kind: true, status: true } });
    const restoreAudit = await prisma.auditLog.count({ where: { action: "backup.restored" } });
    // Production is never a target: the same service, with this process classified PRODUCTION.
    config.databaseTarget.environment = "PRODUCTION";
    const prodCreate = await err(() => backup.create(actor, { reason: R }));
    const prodPreview = await backup.restorePreview(actor, { id: first.backup.id });
    config.databaseTarget.environment = "TESTING";
    return {
      noCodeCreate: noCodeCreate?.code, firstStatus: first.backup.status, firstChecks: first.verification.checks.map((c) => `${c.check}:${c.ok}`),
      corruptedStatus: corrupted.status, corruptedFailed: corrupted.checks.filter((c) => !c.ok).map((c) => c.check),
      previewBad: { canRestore: previewBad.canRestore, blockers: previewBad.blockers.length }, previewGood: { canRestore: previewGood.canRestore, migration: previewGood.migrationCompatibility.verdict, target: previewGood.target.database },
      wrongConfirm: wrongConfirm?.code, restoredHealth: restored.health, safetyStatus: restored.safetyBackup.status, userGone, history, restoreAudit,
      prodCreate: prodCreate?.code, prodPreview: { canRestore: prodPreview.canRestore, blockers: prodPreview.blockers },
    };
  },

  async "monitoring"() {
    const actor = await owner();
    const run = process.env.E2E_RUN;
    const mkVendor = async (n) => { const u = await prisma.user.create({ data: { name: `Mon vendor ${n}`, role: "VENDOR", email: `mv${n}-${run}@example.test` } }); return prisma.vendor.create({ data: { user_id: u.id, shop_name: `Mon shop ${n}`, location: "Huye", phone: "0780000010", approval_status: "APPROVED" } }); };
    const suspendTwice = async (v) => { for (let i = 0; i < 2; i++) { await vendors.suspendBusiness(actor, v.id, "Monitoring test suspension"); await vendors.reinstateBusiness(actor, v.id, "Monitoring test reinstatement"); } };
    const v1 = await mkVendor(1); await suspendTwice(v1);
    const noCodeEval = await err(() => monitoring.evaluate(noCode(), {}));
    const e1 = await monitoring.evaluate(actor, {});
    const e2 = await monitoring.evaluate(actor, {});
    const rule = (e, k) => e.rules.find((r) => r.rule === k);
    const skip = await err(() => monitoring.setStage(actor, { key: "vendor.repeated_suspensions", stage: "REVIEW", reason: R }));
    await monitoring.setStage(actor, { key: "vendor.repeated_suspensions", stage: "SHADOW", reason: R });
    await monitoring.setStage(actor, { key: "vendor.repeated_suspensions", stage: "REVIEW", reason: R });
    const v2 = await mkVendor(2); await suspendTwice(v2);
    // The Owner is monitored too.
    await monitoring.setParams(actor, { key: "admin.activity_spike", params: { actions: 5, hours: 1 }, reason: R });
    const e3 = await monitoring.evaluate(actor, {});
    const alertsList = await monitoring.alerts(actor, { status: "OPEN" });
    const ownerSignal = (await monitoring.signals(actor, { rule: "admin.activity_spike" })).items[0];
    // Investigation from the alert.
    const alert = alertsList.items.find((a) => a.subject === `Vendor ${v2.id}`);
    const enfEarly = await err(() => monitoring.proposeEnforcement(actor, { investigation: "INV-none", action: "WARNING", reason: R }));
    const inv = await monitoring.openInvestigation(actor, { title: "Repeated suspensions of Mon shop 2", subjectType: "Vendor", subjectId: v2.id, alertIds: [alert.id], assignedTo: "Owner", reason: R });
    const enfBeforeFindings = await err(() => monitoring.proposeEnforcement(actor, { investigation: inv.reference, action: "VENDOR_LOCAL_SUSPENSION", reason: R }));
    await monitoring.collectAuditEvidence(actor, { investigation: inv.reference, reason: R });
    await monitoring.addNote(actor, { investigation: inv.reference, note: "Two suspensions in one day, both reversed.", reason: R });
    await monitoring.recordFindings(actor, { investigation: inv.reference, finding: "The business was suspended repeatedly for the same reason.", outcome: "CONFIRMED", reason: R });
    const enf = await monitoring.proposeEnforcement(actor, { investigation: inv.reference, action: "VENDOR_LOCAL_SUSPENSION", reason: R });
    const applyBeforeApproval = await err(() => monitoring.applyEnforcement(actor, { id: enf.id, reason: R }));
    const approveNoCode = await err(() => monitoring.decideEnforcement(noCode(), { id: enf.id, approve: true, reason: R }));
    await monitoring.decideEnforcement(actor, { id: enf.id, approve: true, reason: R });
    const closeWhilePending = await err(() => monitoring.close(actor, { investigation: inv.reference, resolution: "x", reason: R }));
    await monitoring.applyEnforcement(actor, { id: enf.id, reason: R });
    const suspendedAfterApply = (await prisma.vendor.findUnique({ where: { id: v2.id } })).suspended_at !== null;
    const appeal = await monitoring.submitAppeal(actor, { enforcement: enf.id, statement: "The owner explains the suspensions were a test.", reason: R });
    const decided = await monitoring.decideAppeal(actor, { id: appeal.id, decision: "OVERTURNED", reason: R });
    const reinstatedAfterAppeal = (await prisma.vendor.findUnique({ where: { id: v2.id } })).suspended_at === null;
    await monitoring.close(actor, { investigation: inv.reference, resolution: "Appeal overturned the suspension.", reason: R });
    const detail = await monitoring.getInvestigation(actor, { investigation: inv.reference });
    const evidenceUpdate = await err(() => prisma.$executeRawUnsafe(`UPDATE "InvestigationEvidence" SET description = 'changed' WHERE id = ${detail.evidence[0].id}`));
    // Retired rules never run.
    await monitoring.setStage(actor, { key: "reviews.burst", stage: "RETIRED", reason: R });
    const e4 = await monitoring.evaluate(actor, {});
    return {
      noCodeEval: noCodeEval?.code, firstSignals: rule(e1, "vendor.repeated_suspensions").newSignals, firstAlerts: rule(e1, "vendor.repeated_suspensions").newAlerts, dedupSignals: rule(e2, "vendor.repeated_suspensions").newSignals,
      skip: skip?.code, reviewAlerts: rule(e3, "vendor.repeated_suspensions").newAlerts, ownerSignal: ownerSignal?.subject, ownerRole: ownerSignal?.metrics?.role,
      enfEarly: enfEarly?.code, enfBeforeFindings: enfBeforeFindings?.code, applyBeforeApproval: applyBeforeApproval?.code, approveNoCode: approveNoCode?.code, closeWhilePending: closeWhilePending?.code,
      suspendedAfterApply, appealDecision: decided.status, enforcementReversed: decided.enforcementReversed, reinstatedAfterAppeal,
      status: detail.investigation.status, evidenceKinds: detail.evidence.map((e) => e.kind), evidenceIntact: detail.evidence.every((e) => e.intact), enforcementStatus: detail.enforcement[0].status, historyActions: detail.history.map((h) => h.action),
      evidenceUpdate: evidenceUpdate ? "refused" : "allowed", retiredRan: e4.rules.some((r) => r.rule === "reviews.burst"),
    };
  },
};

try {
  const result = await STEPS[step]();
  console.log(`@@RESULT ${JSON.stringify(result, (k, v) => (typeof v === "bigint" ? Number(v) : v))}`);
  await prisma.$disconnect();
} catch (e) {
  console.log(`@@ERROR ${JSON.stringify({ code: e?.code ?? null, message: String(e?.message || e).slice(0, 500), stack: String(e?.stack || "").split("\n").slice(0, 6).join("\n") })}`);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
}
