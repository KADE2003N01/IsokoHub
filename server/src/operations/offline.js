// Offline Operations: the state of the offline workspace and its working sessions. A session
// records who worked offline and the synchronization state when it started and ended, so the
// Owner can see what happened between two synchronizations. Offline workspace only.
import prisma from "../utils/prisma.js";
import { config } from "../config/env.js";
import * as audit from "../platform/audit.js";
import { authorize, auditActor, auditDetails, parseReason, CONFLICT } from "../platform/actors.js";
import { requireSyncRole, syncRole } from "../sync/environment.js";
import { migrationStatus } from "../utils/runtimeStatus.js";

const ownerRead = (actor) => authorize(actor, { ownerOnly: true, kind: "read" });

async function syncState() {
  const [outbox, lastImport, lastSubmission, checkpoints] = await Promise.all([
    prisma.syncOutbox.groupBy({ by: ["status"], _count: true }),
    prisma.syncPackage.findFirst({ where: { status: "IMPORTED" }, orderBy: { imported_at: "desc" }, select: { manifest_id: true, package_type: true, snapshot_at: true, imported_at: true } }),
    prisma.syncPackage.findFirst({ where: { package_type: "SUBMISSION" }, orderBy: { assembled_at: "desc" }, select: { manifest_id: true, status: true, assembled_at: true, transferred_at: true, confirmed_at: true } }),
    prisma.syncCheckpoint.count({ where: { direction: "INBOUND" } }),
  ]);
  return { outbox: Object.fromEntries(outbox.map((o) => [o.status, o._count])), lastImport, lastSubmission, inboundCheckpoints: checkpoints };
}

export async function status(actor) {
  ownerRead(actor);
  const role = syncRole();
  const [state, session, mirrors, drafts, latestBackup, migrations] = await Promise.all([
    syncState(),
    prisma.offlineSession.findFirst({ where: { ended_at: null }, orderBy: { started_at: "desc" } }),
    prisma.vendor.count({ where: { sync_source: "PRODUCTION" } }),
    prisma.vendor.count({ where: { is_local_only: true } }),
    prisma.backupRecord.findFirst({ where: { status: "VERIFIED", deleted_at: null }, orderBy: { created_at: "desc" }, select: { id: true, file_name: true, created_at: true } }),
    migrationStatus(prisma),
  ]);
  const notes = [];
  if (role !== "OFFLINE") notes.push("This is not the offline workspace: offline operations are shown for information only.");
  if (!state.lastImport) notes.push("No Production data has been imported yet.");
  else if (Date.now() - new Date(state.lastImport.imported_at).getTime() > 7 * 86400000) notes.push("The last Production import is more than 7 days old.");
  if (!latestBackup) notes.push("There is no verified backup of this workspace (backup:create).");
  if (migrations.status !== "UP_TO_DATE") notes.push(`Database migrations: ${migrations.status}.`);
  return {
    environment: config.databaseTarget.environment, database: config.databaseTarget.databaseName, syncRole: role,
    session: session && { id: session.id, startedAt: session.started_at, operator: session.operator_label, notes: session.notes },
    production: { mirroredBusinesses: mirrors, lastImport: state.lastImport }, local: { draftBusinesses: drafts, outbox: state.outbox, lastSubmission: state.lastSubmission },
    latestVerifiedBackup: latestBackup, migrations, attention: notes,
  };
}

export async function sessions(actor, { page = 1, pageSize = 25 } = {}) {
  ownerRead(actor);
  const size = Math.min(100, Math.max(1, Number(pageSize) || 25)); const p = Math.max(1, Number(page) || 1);
  const [total, rows] = await Promise.all([prisma.offlineSession.count(), prisma.offlineSession.findMany({ orderBy: { started_at: "desc" }, skip: (p - 1) * size, take: size })]);
  return { total, page: p, pages: Math.max(1, Math.ceil(total / size)), items: rows.map((s) => ({ id: s.id, startedAt: s.started_at, endedAt: s.ended_at, operator: s.operator_label, notes: s.notes, atStart: s.sync_state_at_start, atEnd: s.sync_state_at_end })) };
}

export async function startSession(actor, { notes, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = parseReason(rawReason);
  if (await prisma.offlineSession.findFirst({ where: { ended_at: null } })) throw CONFLICT("A working session is already open. End it first (offline:session:end).");
  const a = auditActor(actor);
  const state = JSON.parse(JSON.stringify(await syncState()));
  return prisma.$transaction(async (tx) => {
    const s = await tx.offlineSession.create({ data: { operator_id: a.id, operator_label: a.label, sync_state_at_start: state, notes: notes ? String(notes).slice(0, 2000) : null } });
    await audit.record({ actor: a, action: "offline.session.started", target: { type: "OfflineSession", id: s.id }, reason, details: auditDetails(actor, { sync_state: state }), req }, tx);
    return { id: s.id, startedAt: s.started_at };
  });
}

export async function endSession(actor, { notes, reason: rawReason } = {}, req = null) {
  authorize(actor, { ownerOnly: true, kind: "grant" });
  requireSyncRole("OFFLINE");
  const reason = parseReason(rawReason);
  const open = await prisma.offlineSession.findFirst({ where: { ended_at: null } });
  if (!open) throw CONFLICT("No working session is open.");
  const state = JSON.parse(JSON.stringify(await syncState()));
  return prisma.$transaction(async (tx) => {
    const s = await tx.offlineSession.update({ where: { id: open.id }, data: { ended_at: new Date(), sync_state_at_end: state, notes: notes ? `${open.notes ? `${open.notes}\n` : ""}${String(notes).slice(0, 2000)}` : open.notes } });
    await audit.record({ actor: auditActor(actor), action: "offline.session.ended", target: { type: "OfflineSession", id: s.id }, reason, details: auditDetails(actor, { sync_state: state }), req }, tx);
    return { id: s.id, startedAt: s.started_at, endedAt: s.ended_at, pendingChanges: state.outbox.PENDING || 0 };
  });
}
