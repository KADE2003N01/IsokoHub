// Read-only views of synchronization state, shared by the terminal (sync:status, sync:outbox,
// …) and the Owner Control Room (/api/v1/platform/sync). Nothing here writes.
import prisma from "../utils/prisma.js";
import { authorize, NOT_FOUND } from "../platform/actors.js";
import { AppError } from "../utils/errors.js";
import { syncRole } from "./environment.js";
import { pkgShape } from "./submission.js";

const ownerRead = (actor) => authorize(actor, { ownerOnly: true, kind: "read" });
const page = (q = {}) => {
  const p = Math.max(1, Number.parseInt(q.page, 10) || 1);
  const size = Math.min(100, Math.max(1, Number.parseInt(q.pageSize, 10) || 25));
  return { page: p, pageSize: size, skip: (p - 1) * size, take: size };
};
const countBy = async (model, by, where = {}) => Object.fromEntries((await prisma[model].groupBy({ by: [by], where, _count: true })).map((r) => [r[by], r._count]));

export async function overview(actor) {
  ownerRead(actor);
  const role = syncRole();
  const [outbox, packages, openErrors, checkpoints, lastRuns, keys] = await Promise.all([
    countBy("syncOutbox", "status"),
    countBy("syncPackage", "status"),
    countBy("syncImportError", "kind", { resolved_at: null }),
    prisma.syncCheckpoint.findMany({ orderBy: [{ direction: "asc" }, { entity_type: "asc" }] }),
    prisma.syncRun.findMany({ orderBy: { started_at: "desc" }, take: 5 }),
    prisma.syncKey.findMany({ where: { status: "ACTIVE" }, select: { ownership: true, environment: true, purpose: true, fingerprint: true, created_at: true } }),
  ]);
  const needs = [];
  if (!role) needs.push("This environment has no synchronization role (it is neither Production nor the offline workspace). Synchronization is disabled here.");
  else {
    if (!keys.some((k) => k.ownership === "SELF" && k.purpose === "SIGNING")) needs.push("Generate this environment's signing key: sync:key:generate --purpose SIGNING.");
    if (!keys.some((k) => k.ownership === "PEER" && k.purpose === "SIGNING")) needs.push(`Install the ${role === "OFFLINE" ? "Production" : "offline"} signing key: sync:key:install.`);
    if (role === "OFFLINE" && !keys.some((k) => k.ownership === "SELF" && k.purpose === "SEALING")) needs.push("Generate the offline sealing key: sync:key:generate --purpose SEALING.");
    if (role === "PRODUCTION" && !keys.some((k) => k.ownership === "PEER" && k.purpose === "SEALING")) needs.push("Install the offline sealing key: sync:key:install --purpose SEALING.");
    if (role === "OFFLINE" && !checkpoints.some((c) => c.direction === "INBOUND")) needs.push("No Production data imported yet: import a FULL package (sync:import).");
    if (outbox.PENDING) needs.push(`${outbox.PENDING} local change(s) wait to be packaged: sync:submit:assemble.`);
    if (outbox.FAILED) needs.push(`${outbox.FAILED} change(s) failed ${5} times: review them with sync:outbox --status FAILED.`);
    // A handed-over package is never silently abandoned: it stays visible until its receipt is confirmed.
    // Independent reads: fetched together (one round trip of waiting instead of two).
    const [waiting, received] = await Promise.all([
      prisma.syncPackage.findMany({ where: { status: "TRANSFERRED", transferred_at: { lt: new Date(Date.now() - 3 * 86400000) } }, select: { manifest_id: true, transferred_at: true } }),
      prisma.syncPackage.count({ where: { status: "VALIDATED", direction: "OFFLINE_TO_PRODUCTION" } }),
    ]);
    for (const w of waiting) needs.push(`Package ${w.manifest_id} was handed to Production on ${w.transferred_at.toISOString().slice(0, 10)} and has no confirmed receipt yet. Ask Production to apply it (sync:package:apply) and bring back the receipt.`);
    if (role === "PRODUCTION" && received) needs.push(`${received} received submission(s) wait to be reviewed and applied (sync:package:review).`);
    const errs = Object.values(openErrors).reduce((a, b) => a + b, 0);
    if (errs) needs.push(`${errs} unresolved import issue(s): sync:errors.`);
  }
  return {
    syncRole: role,
    outbox, packages, openImportErrors: openErrors,
    checkpoints: checkpoints.map((c) => ({ entity: c.entity_type, direction: c.direction, lastSyncedAt: c.last_synced_at, manifestId: c.manifest_id })),
    lastRuns: lastRuns.map((r) => ({ id: r.id, kind: r.kind, status: r.status, manifestId: r.manifest_id, startedAt: r.started_at, finishedAt: r.finished_at })),
    activeKeys: keys.map((k) => ({ ownership: k.ownership, environment: k.environment, purpose: k.purpose, fingerprint: k.fingerprint, createdAt: k.created_at })),
    needsAttention: needs,
  };
}

const OUTBOX_STATUSES = new Set(["PENDING", "PACKAGED", "SUBMITTED", "ACCEPTED", "REJECTED", "FAILED"]);
export async function outbox(actor, q = {}) {
  ownerRead(actor);
  const { page: p, pageSize, skip, take } = page(q);
  const status = q.status ? String(q.status).toUpperCase() : null;
  if (status && !OUTBOX_STATUSES.has(status)) throw new AppError(`Status must be one of ${[...OUTBOX_STATUSES].join(", ")}.`, 400, "VALIDATION");
  const where = status ? { status } : {};
  const [total, rows] = await Promise.all([prisma.syncOutbox.count({ where }), prisma.syncOutbox.findMany({ where, orderBy: { id: "desc" }, skip, take })]);
  return {
    page: p, pages: Math.max(1, Math.ceil(total / pageSize)), total,
    items: rows.map((e) => ({ id: e.id, entityType: e.entity_type, operation: e.operation, syncRef: e.sync_ref, status: e.status, actor: e.actor_label || e.actor_role, capturedAt: e.captured_at, manifestId: e.manifest_id, retries: e.retry_count, outcome: e.outcome_reason, lastError: e.last_error, productionId: e.production_id })),
  };
}

export async function packages(actor, q = {}) {
  ownerRead(actor);
  const { page: p, pageSize, skip, take } = page(q);
  const [total, rows] = await Promise.all([prisma.syncPackage.count(), prisma.syncPackage.findMany({ orderBy: { id: "desc" }, skip, take })]);
  return { page: p, pages: Math.max(1, Math.ceil(total / pageSize)), total, items: rows.map(pkgShape) };
}

export async function packageDetail(actor, manifestId) {
  ownerRead(actor);
  const p = await prisma.syncPackage.findUnique({ where: { manifest_id: String(manifestId || "") } });
  if (!p) throw NOT_FOUND("Package");
  const entries = await prisma.syncOutbox.findMany({ where: { manifest_id: p.manifest_id }, orderBy: { id: "asc" } });
  return { package: pkgShape(p), receipt: p.result_receipt, entries: entries.map((e) => ({ id: e.id, entityType: e.entity_type, operation: e.operation, status: e.status, outcome: e.outcome_reason })) };
}

export async function importErrors(actor, q = {}) {
  ownerRead(actor);
  const { page: p, pageSize, skip, take } = page(q);
  const where = q.all ? {} : { resolved_at: null };
  const [total, rows] = await Promise.all([prisma.syncImportError.count({ where }), prisma.syncImportError.findMany({ where, orderBy: { id: "desc" }, skip, take })]);
  return {
    page: p, pages: Math.max(1, Math.ceil(total / pageSize)), total,
    items: rows.map((e) => ({ id: e.id, kind: e.kind, entityType: e.entity_type, syncRef: e.sync_ref, productionId: e.production_id, message: e.error_message, attempts: e.attempt_count, manifestId: e.manifest_id, lastAttemptAt: e.import_attempt_at, resolvedAt: e.resolved_at, resolution: e.resolution })),
  };
}
