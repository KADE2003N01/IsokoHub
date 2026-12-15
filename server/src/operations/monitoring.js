// Monitoring, investigations, enforcement and appeals (governance). Shared by the terminal
// (monitor:*, investigation:*, enforcement:*, appeal:*) and the Owner Control Room.
//
// Rules move OBSERVATION -> SHADOW -> REVIEW -> ACTIVE one step at a time, only by the Owner
// (never automatically); any stage can be retired, and a retired rule never runs.
//   OBSERVATION  signals are recorded, nothing else
//   SHADOW       signals are recorded and marked "would alert", no alert is raised
//   REVIEW       signals raise alerts for calibration and investigation
//   ACTIVE       as REVIEW; enforcement may follow, but only through an investigation with
//                findings CONFIRMED and the Owner's approval (authenticator code)
// Evaluation runs only when asked (monitor:evaluate or the Control Room): no background polling.
// Administrators and the Owner are monitored like everyone else (admin.activity_spike).
import crypto from "node:crypto";
import prisma from "../utils/prisma.js";
import * as audit from "../platform/audit.js";
import { authorize, auditActor, auditDetails, parseReason, CONFLICT, NOT_FOUND } from "../platform/actors.js";
import { AppError } from "../utils/errors.js";
import { canonicalBytes } from "../sync/canonical.js";
import { routineReason } from "../platform/reasons.js";

const STAGES = ["OBSERVATION", "SHADOW", "REVIEW", "ACTIVE", "RETIRED"];
const ownerRead = (actor) => authorize(actor, { ownerOnly: true, kind: "read" });
const ownerChange = (actor) => authorize(actor, { ownerOnly: true, kind: "grant" });
// Canonical JSON (RFC 8785): jsonb reorders keys, so the hash must not depend on key order.
const plain = (v) => JSON.parse(JSON.stringify(v));
const sha = (v) => crypto.createHash("sha256").update(canonicalBytes(plain(v))).digest("hex");
const hoursAgo = (h) => new Date(Date.now() - h * 3600000);
const bucket = (hours) => Math.floor(Date.now() / (hours * 3600000)); // one signal per subject per window

// ── Rule catalogue (created in OBSERVATION; their stage is only ever changed by the Owner) ──
export const RULES = [
  { key: "vendor.repeated_suspensions", name: "Repeated business suspensions", category: "MARKETPLACE", severity: "MEDIUM", params: { count: 2, days: 90 }, description: "A business suspended (on Production or locally) at least `count` times within `days` days." },
  { key: "reviews.burst", name: "Unusual review pattern", category: "MARKETPLACE", severity: "MEDIUM", params: { count: 5, hours: 24 }, description: "At least `count` reviews for one business, or by one customer, within `hours` hours." },
  { key: "auth.repeated_failures", name: "Authentication abuse", category: "SECURITY", severity: "HIGH", params: { failures: 5, hours: 1 }, description: "At least `failures` failed Admin Portal sign-ins or a code lockout on one account within `hours` hours." },
  { key: "sync.failures", name: "Synchronization failures and conflicts", category: "SYNCHRONIZATION", severity: "HIGH", params: { hours: 72 }, description: "Failed or partial sync runs, unresolved import issues, or refused (tampered, duplicate or untrusted) packages within `hours` hours." },
  { key: "admin.activity_spike", name: "Unusual administrative activity", category: "ACCOUNTABILITY", severity: "MEDIUM", params: { actions: 50, hours: 1 }, description: "One Owner or administrator account performing at least `actions` audited actions within `hours` hours. The Owner is included." },
  { key: "storage.quota", name: "Storage quota warning", category: "OPERATIONS", severity: "LOW", params: {}, description: "A storage area at or above its warning level." },
];

export async function ensureRules() {
  for (const r of RULES) {
    await prisma.monitoringRule.upsert({ where: { key: r.key }, create: { key: r.key, name: r.name, description: r.description, category: r.category, severity: r.severity, params: r.params }, update: {} });
  }
}

// ── Detectors: each returns [{ subjectType, subjectId, summary, metrics }] (bounded queries) ──
const DETECT = {
  async "vendor.repeated_suspensions"(p) {
    const rows = await prisma.auditLog.groupBy({ by: ["target_id"], where: { action: { in: ["business.suspended", "business.suspended.local"] }, target_type: "Vendor", created_at: { gte: hoursAgo(p.days * 24) } }, _count: true, having: { target_id: { _count: { gte: p.count } } } });
    return rows.map((r) => ({ subjectType: "Vendor", subjectId: r.target_id, summary: `Business #${r.target_id} suspended ${r._count} times in ${p.days} days`, metrics: { suspensions: r._count, days: p.days } }));
  },
  async "reviews.burst"(p) {
    const since = hoursAgo(p.hours);
    const byVendor = await prisma.review.groupBy({ by: ["vendor_id"], where: { created_at: { gte: since } }, _count: true, having: { vendor_id: { _count: { gte: p.count } } } });
    const byUser = await prisma.review.groupBy({ by: ["user_id"], where: { created_at: { gte: since } }, _count: true, having: { user_id: { _count: { gte: p.count } } } });
    return [
      ...byVendor.map((r) => ({ subjectType: "Vendor", subjectId: String(r.vendor_id), summary: `${r._count} reviews for business #${r.vendor_id} in ${p.hours} h`, metrics: { reviews: r._count, hours: p.hours } })),
      ...byUser.map((r) => ({ subjectType: "User", subjectId: String(r.user_id), summary: `${r._count} reviews by account #${r.user_id} in ${p.hours} h`, metrics: { reviews: r._count, hours: p.hours } })),
    ];
  },
  async "auth.repeated_failures"(p) {
    const since = hoursAgo(p.hours);
    const fails = await prisma.auditLog.groupBy({ by: ["target_id"], where: { action: "platform.login.failed", created_at: { gte: since } }, _count: true, having: { target_id: { _count: { gte: p.failures } } } });
    const locks = await prisma.auditLog.groupBy({ by: ["target_id"], where: { action: { in: ["platform.codes.locked", "platform.unlocks_locked"] }, created_at: { gte: since } }, _count: true });
    return [
      ...fails.map((r) => ({ subjectType: "User", subjectId: r.target_id, summary: `${r._count} failed sign-ins for account #${r.target_id} in ${p.hours} h`, metrics: { failures: r._count } })),
      ...locks.map((r) => ({ subjectType: "User", subjectId: r.target_id, summary: `Two-factor lockout on account #${r.target_id}`, metrics: { lockouts: r._count } })),
    ];
  },
  async "sync.failures"(p) {
    const since = hoursAgo(p.hours);
    const runs = await prisma.syncRun.findMany({ where: { status: { in: ["FAILED", "PARTIAL"] }, started_at: { gte: since } }, select: { id: true, kind: true, status: true, manifest_id: true } });
    const refused = await prisma.auditLog.findMany({ where: { action: "sync.package.refused", created_at: { gte: since } }, select: { id: true, target_id: true, details: true }, take: 100 });
    const open = await prisma.syncImportError.count({ where: { resolved_at: null } });
    return [
      ...runs.map((r) => ({ subjectType: "SyncRun", subjectId: String(r.id), summary: `${r.kind} ${r.status}${r.manifest_id ? ` (${r.manifest_id})` : ""}`, metrics: { status: r.status } })),
      ...refused.map((a) => ({ subjectType: "SyncPackage", subjectId: a.target_id ?? `audit-${a.id}`, summary: `Package refused: ${a.details?.code ?? "verification failed"}`, metrics: { code: a.details?.code ?? null } })),
      ...(open ? [{ subjectType: "SyncImportError", subjectId: "open", summary: `${open} unresolved import issue(s)`, metrics: { open } }] : []),
    ];
  },
  async "admin.activity_spike"(p) {
    const rows = await prisma.auditLog.groupBy({ by: ["actor_id", "actor_role"], where: { actor_role: { in: ["PLATFORM_OWNER", "PLATFORM_ADMIN"] }, created_at: { gte: hoursAgo(p.hours) }, actor_id: { not: null } }, _count: true, having: { actor_id: { _count: { gte: p.actions } } } });
    return rows.map((r) => ({ subjectType: "User", subjectId: String(r.actor_id), summary: `${r.actor_role === "PLATFORM_OWNER" ? "Owner" : "Administrator"} #${r.actor_id}: ${r._count} actions in ${p.hours} h`, metrics: { actions: r._count, role: r.actor_role } }));
  },
  async "storage.quota"() {
    const { usage } = await import("./storage.js");
    const u = await usage({ kind: "terminal", ownerVerified: false }); // read-only scan
    return u.areas.filter((a) => a.state === "WARNING" || a.state === "FULL").map((a) => ({ subjectType: "StorageArea", subjectId: a.area, summary: `${a.label}: ${a.percentOfQuota}% of quota`, metrics: { percent: a.percentOfQuota, state: a.state } }));
  },
};

/** Runs every non-retired rule once. Signals are deduplicated per subject per rule window. */
export async function evaluate(actor, { reason } = {}, req = null) {
  ownerChange(actor);
  await ensureRules();
  const rules = await prisma.monitoringRule.findMany({ where: { stage: { not: "RETIRED" } } });
  const summary = [];
  for (const rule of rules) {
    const params = { ...(RULES.find((r) => r.key === rule.key)?.params || {}), ...(rule.params || {}) };
    const findings = await DETECT[rule.key]?.(params) ?? [];
    const window = params.hours || (params.days ? params.days * 24 : 24);
    let created = 0, alerts = 0;
    for (const f of findings) {
      const fingerprint = sha([rule.key, f.subjectType, f.subjectId, bucket(window)]);
      if (await prisma.monitoringSignal.findUnique({ where: { fingerprint }, select: { id: true } })) continue;
      await prisma.$transaction(async (tx) => {
        const signal = await tx.monitoringSignal.create({ data: { rule_key: rule.key, rule_stage: rule.stage, subject_type: f.subjectType, subject_id: f.subjectId, summary: f.summary, metrics: { ...f.metrics, would_alert: rule.stage === "SHADOW" || undefined }, fingerprint } });
        created++;
        if (rule.stage === "REVIEW" || rule.stage === "ACTIVE") {
          await tx.monitoringAlert.create({ data: { signal_id: signal.id, rule_key: rule.key, severity: rule.severity } });
          alerts++;
        }
      });
    }
    await prisma.monitoringRule.update({ where: { key: rule.key }, data: { last_evaluated_at: new Date() } });
    summary.push({ rule: rule.key, stage: rule.stage, findings: findings.length, newSignals: created, newAlerts: alerts });
  }
  await audit.record({ actor: auditActor(actor), action: "monitoring.evaluated", target: { type: "MonitoringRule", id: "all" }, reason: reason || null, details: auditDetails(actor, { rules: summary }), req });
  return { evaluatedAt: new Date(), rules: summary };
}

// ── Rules ──
export async function rules(actor) {
  ownerRead(actor);
  const rows = await prisma.monitoringRule.findMany({ orderBy: { key: "asc" }, include: { _count: { select: { signals: true, alerts: true } } } });
  const known = new Set(rows.map((r) => r.key));
  return {
    initialized: RULES.every((r) => known.has(r.key)),
    rules: rows.map((r) => ({ key: r.key, name: r.name, description: r.description, category: r.category, severity: r.severity, stage: r.stage, params: r.params, stageChangedAt: r.stage_changed_at, stageChangedBy: r.stage_changed_by_label, lastEvaluatedAt: r.last_evaluated_at, signals: r._count.signals, alerts: r._count.alerts })),
  };
}

export async function setStage(actor, { key, stage, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  await ensureRules();
  const to = String(stage || "").toUpperCase();
  if (!STAGES.includes(to)) throw new AppError(`Stage must be one of ${STAGES.join(", ")}.`, 400, "VALIDATION");
  const rule = await prisma.monitoringRule.findUnique({ where: { key: String(key || "") } });
  if (!rule) throw NOT_FOUND("Monitoring rule");
  const from = rule.stage;
  const fi = STAGES.indexOf(from), ti = STAGES.indexOf(to);
  const ok = to === "RETIRED" ? from !== "RETIRED"
    : from === "RETIRED" ? to === "OBSERVATION"
    : ti === fi + 1 || ti < fi; // promote one step at a time; demote any number of steps
  if (!ok) throw CONFLICT(`A rule moves one stage at a time (${from} → ${STAGES[fi + 1] ?? "—"}); it can be demoted or retired at any time, and a retired rule restarts in OBSERVATION.`);
  return prisma.$transaction(async (tx) => {
    const u = await tx.monitoringRule.update({ where: { key: rule.key }, data: { stage: to, stage_changed_at: new Date(), stage_changed_by_label: actor.label } });
    await audit.record({ actor: auditActor(actor), action: "monitoring.rule.stage_changed", target: { type: "MonitoringRule", id: rule.key }, reason, details: auditDetails(actor, { before: from, after: to }), req }, tx);
    return { key: u.key, stage: u.stage };
  });
}

export async function setParams(actor, { key, params, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const def = RULES.find((r) => r.key === key);
  if (!def) throw NOT_FOUND("Monitoring rule");
  const next = { ...def.params };
  for (const [k, v] of Object.entries(params || {})) {
    if (!(k in def.params)) throw new AppError(`Unknown setting "${k}" for this rule (allowed: ${Object.keys(def.params).join(", ") || "none"}).`, 400, "VALIDATION");
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 10000) throw new AppError(`"${k}" must be a whole number from 1 to 10000.`, 400, "VALIDATION");
    next[k] = n;
  }
  await ensureRules();
  return prisma.$transaction(async (tx) => {
    const before = await tx.monitoringRule.findUnique({ where: { key } });
    await tx.monitoringRule.update({ where: { key }, data: { params: next } });
    await audit.record({ actor: auditActor(actor), action: "monitoring.rule.params_changed", target: { type: "MonitoringRule", id: key }, reason, details: auditDetails(actor, { before: before.params, after: next }), req }, tx);
    return { key, params: next };
  });
}

const page = (q = {}) => { const size = Math.min(100, Math.max(1, Number(q.pageSize) || 25)); const p = Math.max(1, Number(q.page) || 1); return { p, size, skip: (p - 1) * size, take: size }; };

export async function signals(actor, q = {}) {
  ownerRead(actor);
  const { p, size, skip, take } = page(q);
  const where = { ...(q.rule ? { rule_key: String(q.rule) } : {}), ...(q.subject ? { subject_id: String(q.subject) } : {}) };
  const [total, rows] = await Promise.all([prisma.monitoringSignal.count({ where }), prisma.monitoringSignal.findMany({ where, orderBy: { id: "desc" }, skip, take, include: { alert: { select: { id: true, status: true } } } })]);
  return { total, page: p, pages: Math.max(1, Math.ceil(total / size)), items: rows.map((s) => ({ id: s.id, rule: s.rule_key, stage: s.rule_stage, subject: `${s.subject_type} ${s.subject_id ?? ""}`.trim(), summary: s.summary, metrics: s.metrics, observedAt: s.observed_at, alert: s.alert })) };
}

export async function alerts(actor, q = {}) {
  ownerRead(actor);
  const { p, size, skip, take } = page(q);
  const where = q.status ? { status: String(q.status).toUpperCase() } : {};
  const [total, rows] = await Promise.all([prisma.monitoringAlert.count({ where }), prisma.monitoringAlert.findMany({ where, orderBy: { id: "desc" }, skip, take, include: { signal: true, investigation: { select: { reference: true } } } })]);
  return { total, page: p, pages: Math.max(1, Math.ceil(total / size)), items: rows.map((a) => ({ id: a.id, rule: a.rule_key, severity: a.severity, status: a.status, summary: a.signal.summary, subject: `${a.signal.subject_type} ${a.signal.subject_id ?? ""}`.trim(), createdAt: a.created_at, handledBy: a.handled_by_label, note: a.handling_note, investigation: a.investigation?.reference ?? null })) };
}

export async function handleAlert(actor, { id, action, note, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const status = { acknowledge: "ACKNOWLEDGED", dismiss: "DISMISSED" }[String(action || "").toLowerCase()];
  if (!status) throw new AppError('Action must be "acknowledge" or "dismiss" (to investigate, open an investigation with the alert).', 400, "VALIDATION");
  const a = await prisma.monitoringAlert.findUnique({ where: { id: Number(id) || 0 } });
  if (!a) throw NOT_FOUND("Alert");
  if (a.status === "ESCALATED" || a.status === "DISMISSED") throw CONFLICT(`This alert is already ${a.status}.`);
  return prisma.$transaction(async (tx) => {
    const u = await tx.monitoringAlert.update({ where: { id: a.id }, data: { status, handled_at: new Date(), handled_by_label: actor.label, handling_note: note || reason } });
    await audit.record({ actor: auditActor(actor), action: `monitoring.alert.${status.toLowerCase()}`, target: { type: "MonitoringAlert", id: a.id }, reason, details: auditDetails(actor, { before: a.status, after: status }), req }, tx);
    return { id: u.id, status: u.status };
  });
}

// ── Investigations ──
const SUBJECTS = new Set(["User", "Vendor", "Review", "MenuItem", "SyncPackage", "SyncRun", "StorageArea", "Platform"]);
async function nextReference(tx) {
  const year = new Date().getUTCFullYear();
  const n = await tx.investigation.count({ where: { reference: { startsWith: `INV-${year}-` } } });
  return `INV-${year}-${String(n + 1).padStart(4, "0")}`;
}
/** Content-addressed, append-only evidence (the table refuses UPDATE and DELETE). */
async function addEvidence(tx, investigationId, { kind, description, content }, actor) {
  const data = plain(content);
  return tx.investigationEvidence.create({ data: { investigation_id: investigationId, kind, description, content: data, sha256: sha(data), captured_by_label: actor.label } });
}
/** A safe snapshot of a subject (no secrets: positive field lists only). */
async function snapshot(db, type, id) {
  const n = Number(id);
  switch (type) {
    case "User": return db.user.findUnique({ where: { id: n }, select: { id: true, user_ref: true, name: true, role: true, suspended_at: true, suspended_reason: true, created_at: true } });
    case "Vendor": return db.vendor.findUnique({ where: { id: n }, select: { id: true, shop_name: true, approval_status: true, suspended_at: true, suspended_reason: true, sync_source: true, local_overlay: { select: { suspended_at: true, suspended_reason: true } } } });
    case "Review": return db.review.findUnique({ where: { id: n }, select: { id: true, vendor_id: true, user_id: true, rating: true, created_at: true, hidden_at: true, hidden_reason: true } });
    case "MenuItem": return db.menuItem.findUnique({ where: { id: n }, select: { id: true, vendor_id: true, name: true, removed_at: true, removed_reason: true } });
    default: return null;
  }
}

export async function openInvestigation(actor, { title, subjectType, subjectId, alertIds = [], assignedTo, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  if (!title || String(title).trim().length < 5) throw new AppError("Give a title (at least 5 characters).", 400, "VALIDATION");
  if (!SUBJECTS.has(subjectType)) throw new AppError(`Subject type must be one of ${[...SUBJECTS].join(", ")}.`, 400, "VALIDATION");
  const ids = [...new Set((alertIds || []).map(Number).filter(Number.isSafeInteger))];
  return prisma.$transaction(async (tx) => {
    const alertsFound = ids.length ? await tx.monitoringAlert.findMany({ where: { id: { in: ids } }, include: { signal: true } }) : [];
    if (alertsFound.length !== ids.length) throw NOT_FOUND("Alert");
    if (alertsFound.some((a) => a.investigation_id)) throw CONFLICT("An alert is already part of another investigation.");
    const inv = await tx.investigation.create({ data: { reference: await nextReference(tx), title: String(title).trim().slice(0, 200), subject_type: subjectType, subject_id: subjectId != null ? String(subjectId) : null, opened_by_label: actor.label, assigned_to_label: assignedTo ? String(assignedTo).slice(0, 120) : null } });
    for (const a of alertsFound) {
      await tx.monitoringAlert.update({ where: { id: a.id }, data: { status: "ESCALATED", investigation_id: inv.id, handled_at: new Date(), handled_by_label: actor.label } });
      await addEvidence(tx, inv.id, { kind: "SIGNAL", description: `Signal from rule ${a.rule_key}`, content: { signal_id: a.signal.id, rule: a.rule_key, stage: a.signal.rule_stage, subject: { type: a.signal.subject_type, id: a.signal.subject_id }, summary: a.signal.summary, metrics: a.signal.metrics, observed_at: a.signal.observed_at } }, actor);
    }
    const snap = await snapshot(tx, subjectType, subjectId);
    if (snap) await addEvidence(tx, inv.id, { kind: "RECORD_SNAPSHOT", description: `State of ${subjectType} #${subjectId} when the investigation opened`, content: JSON.parse(JSON.stringify(snap)) }, actor);
    await audit.record({ actor: auditActor(actor), action: "investigation.opened", target: { type: "Investigation", id: inv.id }, reason, details: auditDetails(actor, { reference: inv.reference, subject: { type: subjectType, id: subjectId ?? null }, alerts: ids }), req }, tx);
    return { id: inv.id, reference: inv.reference };
  });
}

async function invOr404(ref) {
  const inv = await prisma.investigation.findFirst({ where: /^\d+$/.test(String(ref)) ? { id: Number(ref) } : { reference: String(ref || "") } });
  if (!inv) throw NOT_FOUND("Investigation");
  return inv;
}
const open = (inv) => { if (inv.status === "CLOSED") throw CONFLICT("This investigation is closed. Reopen it first."); };

export async function addNote(actor, { investigation, note, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  const inv = await invOr404(investigation); open(inv);
  if (!note || String(note).trim().length < 3) throw new AppError("Write the note.", 400, "VALIDATION");
  return prisma.$transaction(async (tx) => {
    const e = await addEvidence(tx, inv.id, { kind: "NOTE", description: "Investigator note", content: { text: String(note).trim().slice(0, 5000) } }, actor);
    if (inv.status === "OPEN") await tx.investigation.update({ where: { id: inv.id }, data: { status: "IN_REVIEW" } });
    await audit.record({ actor: auditActor(actor), action: "investigation.note_added", target: { type: "Investigation", id: inv.id }, reason, details: auditDetails(actor, { evidence_id: e.id, sha256: e.sha256 }), req }, tx);
    return { evidenceId: e.id, sha256: e.sha256 };
  });
}

/** Preserves the audit trail of the subject (bounded) as evidence. */
export async function collectAuditEvidence(actor, { investigation, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  const inv = await invOr404(investigation); open(inv);
  if (!inv.subject_id) throw CONFLICT("This investigation has no subject record.");
  const rows = await prisma.auditLog.findMany({ where: { OR: [{ target_type: inv.subject_type, target_id: inv.subject_id }, ...(inv.subject_type === "User" ? [{ actor_id: Number(inv.subject_id) || -1 }] : [])] }, orderBy: { id: "desc" }, take: 500, select: { id: true, action: true, actor_role: true, actor_label: true, target_type: true, target_id: true, reason: true, environment: true, created_at: true } });
  return prisma.$transaction(async (tx) => {
    const e = await addEvidence(tx, inv.id, { kind: "AUDIT_EXTRACT", description: `${rows.length} audit entries about ${inv.subject_type} #${inv.subject_id}`, content: { entries: JSON.parse(JSON.stringify(rows)) } }, actor);
    await audit.record({ actor: auditActor(actor), action: "investigation.evidence_collected", target: { type: "Investigation", id: inv.id }, reason, details: auditDetails(actor, { evidence_id: e.id, entries: rows.length, sha256: e.sha256 }), req }, tx);
    return { evidenceId: e.id, entries: rows.length, sha256: e.sha256 };
  });
}

export async function assign(actor, { investigation, assignedTo, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  const inv = await invOr404(investigation); open(inv);
  return prisma.$transaction(async (tx) => {
    await tx.investigation.update({ where: { id: inv.id }, data: { assigned_to_label: assignedTo ? String(assignedTo).slice(0, 120) : null } });
    await audit.record({ actor: auditActor(actor), action: "investigation.assigned", target: { type: "Investigation", id: inv.id }, reason, details: auditDetails(actor, { before: inv.assigned_to_label, after: assignedTo || null }), req }, tx);
    return { reference: inv.reference, assignedTo: assignedTo || null };
  });
}

const OUTCOMES = new Set(["CONFIRMED", "NOT_CONFIRMED", "FALSE_POSITIVE", "INCONCLUSIVE"]);
export async function recordFindings(actor, { investigation, finding, outcome, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  const inv = await invOr404(investigation); open(inv);
  const o = String(outcome || "").toUpperCase();
  if (!OUTCOMES.has(o)) throw new AppError(`Outcome must be one of ${[...OUTCOMES].join(", ")}.`, 400, "VALIDATION");
  if (!finding || String(finding).trim().length < 10) throw new AppError("Describe the finding (at least 10 characters).", 400, "VALIDATION");
  const evidence = await prisma.investigationEvidence.count({ where: { investigation_id: inv.id } });
  if (o === "CONFIRMED" && evidence === 0) throw CONFLICT("A finding can only be CONFIRMED with evidence attached. Nothing was recorded.");
  return prisma.$transaction(async (tx) => {
    await tx.investigation.update({ where: { id: inv.id }, data: { finding: String(finding).trim().slice(0, 5000), outcome: o, status: "FINDINGS_RECORDED" } });
    await audit.record({ actor: auditActor(actor), action: "investigation.findings_recorded", target: { type: "Investigation", id: inv.id }, reason, details: auditDetails(actor, { outcome: o, evidence }), req }, tx);
    return { reference: inv.reference, outcome: o, status: "FINDINGS_RECORDED" };
  });
}

export async function close(actor, { investigation, resolution, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  const inv = await invOr404(investigation); open(inv);
  if (inv.status !== "FINDINGS_RECORDED") throw CONFLICT("Record the findings before closing.");
  const resolutionText = String(resolution || reason || "").trim();
  if (!resolutionText) throw new AppError("Write the resolution (or a reason) before closing.", 400, "VALIDATION");
  const pending = await prisma.enforcementAction.count({ where: { investigation_id: inv.id, status: { in: ["PROPOSED", "APPROVED"] } } });
  if (pending) throw CONFLICT(`${pending} enforcement action(s) are still waiting for a decision.`);
  return prisma.$transaction(async (tx) => {
    await tx.investigation.update({ where: { id: inv.id }, data: { status: "CLOSED", resolution: resolutionText.slice(0, 2000), closed_at: new Date(), closed_by_label: actor.label } });
    await audit.record({ actor: auditActor(actor), action: "investigation.closed", target: { type: "Investigation", id: inv.id }, reason, details: auditDetails(actor, { outcome: inv.outcome }), req }, tx);
    return { reference: inv.reference, status: "CLOSED" };
  });
}

export async function reopen(actor, { investigation, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = await routineReason(rawReason);
  const inv = await invOr404(investigation);
  if (inv.status !== "CLOSED") throw CONFLICT("Only a closed investigation can be reopened.");
  return prisma.$transaction(async (tx) => {
    await tx.investigation.update({ where: { id: inv.id }, data: { status: "IN_REVIEW", closed_at: null, closed_by_label: null } });
    await audit.record({ actor: auditActor(actor), action: "investigation.reopened", target: { type: "Investigation", id: inv.id }, reason, details: auditDetails(actor, {}), req }, tx);
    return { reference: inv.reference, status: "IN_REVIEW" };
  });
}

export async function listInvestigations(actor, q = {}) {
  ownerRead(actor);
  const { p, size, skip, take } = page(q);
  const where = { ...(q.status ? { status: String(q.status).toUpperCase() } : {}), ...(q.q ? { OR: [{ title: { contains: String(q.q), mode: "insensitive" } }, { reference: { contains: String(q.q), mode: "insensitive" } }, { subject_id: String(q.q) }] } : {}) };
  const [total, rows] = await Promise.all([prisma.investigation.count({ where }), prisma.investigation.findMany({ where, orderBy: { id: "desc" }, skip, take, include: { _count: { select: { evidence: true, enforcement: true, alerts: true } } } })]);
  return { total, page: p, pages: Math.max(1, Math.ceil(total / size)), items: rows.map((i) => ({ id: i.id, reference: i.reference, title: i.title, subject: `${i.subject_type} ${i.subject_id ?? ""}`.trim(), status: i.status, outcome: i.outcome, assignedTo: i.assigned_to_label, openedAt: i.opened_at, openedBy: i.opened_by_label, evidence: i._count.evidence, enforcement: i._count.enforcement, alerts: i._count.alerts })) };
}

export async function getInvestigation(actor, { investigation }) {
  ownerRead(actor);
  const inv = await invOr404(investigation);
  const [evidence, enforcement, alertsRows, history] = await Promise.all([
    prisma.investigationEvidence.findMany({ where: { investigation_id: inv.id }, orderBy: { id: "asc" } }),
    prisma.enforcementAction.findMany({ where: { investigation_id: inv.id }, orderBy: { id: "asc" }, include: { appeals: true } }),
    prisma.monitoringAlert.findMany({ where: { investigation_id: inv.id }, include: { signal: true } }),
    prisma.auditLog.findMany({ where: { target_type: "Investigation", target_id: String(inv.id) }, orderBy: { id: "asc" }, take: 200, select: { action: true, actor_label: true, actor_role: true, reason: true, created_at: true } }),
  ]);
  return {
    investigation: { id: inv.id, reference: inv.reference, title: inv.title, subject: { type: inv.subject_type, id: inv.subject_id }, status: inv.status, outcome: inv.outcome, finding: inv.finding, resolution: inv.resolution, assignedTo: inv.assigned_to_label, openedAt: inv.opened_at, openedBy: inv.opened_by_label, closedAt: inv.closed_at, closedBy: inv.closed_by_label },
    alerts: alertsRows.map((a) => ({ id: a.id, rule: a.rule_key, summary: a.signal.summary })),
    evidence: evidence.map((e) => ({ id: e.id, kind: e.kind, description: e.description, sha256: e.sha256, intact: e.sha256 === sha(e.content), capturedAt: e.captured_at, capturedBy: e.captured_by_label, content: e.content })),
    enforcement: enforcement.map(shapeEnforcement),
    history,
  };
}

// ── Enforcement (proposed -> approved -> applied; reversible; appealable) ──
const ACTIONS = new Set(["WARNING", "VENDOR_LOCAL_SUSPENSION", "REVIEW_HIDE", "ACCOUNT_SUSPENSION", "OTHER"]);
const SUBJECT_OF = { VENDOR_LOCAL_SUSPENSION: "Vendor", REVIEW_HIDE: "Review", ACCOUNT_SUSPENSION: "User" };
function shapeEnforcement(e) {
  return { id: e.id, action: e.action, subject: { type: e.subject_type, id: e.subject_id }, status: e.status, reason: e.reason, proposedAt: e.proposed_at, proposedBy: e.proposed_by_label, approvedAt: e.approved_at, approvedBy: e.approved_by_label, appliedAt: e.applied_at, reversedAt: e.reversed_at, reversedReason: e.reversed_reason, appeals: (e.appeals || []).map((a) => ({ id: a.id, status: a.status, statement: a.statement, submittedAt: a.submitted_at, decidedAt: a.decided_at, decidedBy: a.decided_by_label, decisionReason: a.decision_reason })) };
}

export async function proposeEnforcement(actor, { investigation, action, subjectId, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const inv = await invOr404(investigation);
  const a = String(action || "").toUpperCase();
  if (!ACTIONS.has(a)) throw new AppError(`Action must be one of ${[...ACTIONS].join(", ")}.`, 400, "VALIDATION");
  if (inv.status !== "FINDINGS_RECORDED" || inv.outcome !== "CONFIRMED") throw CONFLICT("Enforcement can only follow an investigation whose findings were recorded as CONFIRMED.");
  const type = SUBJECT_OF[a] || inv.subject_type;
  const sid = String(subjectId ?? inv.subject_id ?? "");
  if (!sid) throw new AppError("Give the subject id.", 400, "VALIDATION");
  if (SUBJECT_OF[a] && !(await snapshot(prisma, type, sid))) throw NOT_FOUND(type);
  return prisma.$transaction(async (tx) => {
    const e = await tx.enforcementAction.create({ data: { investigation_id: inv.id, subject_type: type, subject_id: sid, action: a, reason, proposed_by_label: actor.label } });
    await audit.record({ actor: auditActor(actor), action: "enforcement.proposed", target: { type: "EnforcementAction", id: e.id }, reason, details: auditDetails(actor, { investigation: inv.reference, action: a, subject: { type, id: sid } }), req }, tx);
    return shapeEnforcement(e);
  });
}

async function enfOr404(id) {
  const e = await prisma.enforcementAction.findUnique({ where: { id: Number(id) || 0 }, include: { investigation: true, appeals: true } });
  if (!e) throw NOT_FOUND("Enforcement action");
  return e;
}

/** Owner approval (authenticator code at the terminal, fresh two-factor in the portal). */
export async function decideEnforcement(actor, { id, approve, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const e = await enfOr404(id);
  if (e.status !== "PROPOSED") throw CONFLICT(`This action is ${e.status}.`);
  return prisma.$transaction(async (tx) => {
    const u = await tx.enforcementAction.update({ where: { id: e.id }, data: approve ? { status: "APPROVED", approved_at: new Date(), approved_by_label: actor.label } : { status: "REJECTED", approved_at: new Date(), approved_by_label: actor.label } });
    await audit.record({ actor: auditActor(actor), action: approve ? "enforcement.approved" : "enforcement.rejected", target: { type: "EnforcementAction", id: e.id }, reason, details: auditDetails(actor, { action: e.action, subject: { type: e.subject_type, id: e.subject_id } }), req }, tx);
    return shapeEnforcement(u);
  });
}

/** Applies an APPROVED action through the existing platform services (their own checks apply). */
export async function applyEnforcement(actor, { id, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const e = await enfOr404(id);
  if (e.status !== "APPROVED") throw CONFLICT("Only an APPROVED action can be applied.");
  const before = await snapshot(prisma, e.subject_type, e.subject_id);
  const why = `${reason} (enforcement #${e.id}, ${e.investigation.reference})`;
  if (e.action === "VENDOR_LOCAL_SUSPENSION") await (await import("../platform/vendors/service.js")).suspendBusiness(actor, e.subject_id, why, req);
  else if (e.action === "REVIEW_HIDE") await (await import("../platform/marketplace/service.js")).hideReview(actor, e.subject_id, why, req);
  else if (e.action === "ACCOUNT_SUSPENSION") await suspendAccountFor(actor, e.subject_id, why, req);
  const after = await snapshot(prisma, e.subject_type, e.subject_id);
  return prisma.$transaction(async (tx) => {
    await addEvidence(tx, e.investigation_id, { kind: "RECORD_SNAPSHOT", description: `Enforcement #${e.id} (${e.action}) applied: state before and after`, content: JSON.parse(JSON.stringify({ before, after })) }, actor);
    const u = await tx.enforcementAction.update({ where: { id: e.id }, data: { status: "APPLIED", applied_at: new Date() } });
    await audit.record({ actor: auditActor(actor), action: "enforcement.applied", target: { type: "EnforcementAction", id: e.id }, reason, details: auditDetails(actor, { action: e.action, subject: { type: e.subject_type, id: e.subject_id }, system_effect: ["WARNING", "OTHER"].includes(e.action) ? "recorded only" : "applied through the platform service" }), req }, tx);
    return shapeEnforcement(u);
  });
}

async function suspendAccountFor(actor, userId, why, req) {
  const u = await prisma.user.findUnique({ where: { id: Number(userId) }, select: { id: true, role: true, vendor: { select: { id: true } } } });
  if (!u) throw NOT_FOUND("User");
  if (u.role === "CUSTOMER") return (await import("../platform/customers/service.js")).suspend(actor, u.id, why, req);
  if (u.role === "VENDOR" && u.vendor) return (await import("../platform/vendors/service.js")).suspendAccount(actor, u.vendor.id, why, req);
  throw CONFLICT("Account suspension through enforcement covers customer and vendor accounts. Administrators are suspended with admin:suspend, which keeps its own controls.");
}

export async function reverseEnforcement(actor, { id, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const e = await enfOr404(id);
  if (e.status !== "APPLIED") throw CONFLICT("Only an APPLIED action can be reversed.");
  return reverse(actor, e, reason, req);
}

async function reverse(actor, e, reason, req) {
  const why = `${reason} (reversal of enforcement #${e.id})`;
  try {
    if (e.action === "VENDOR_LOCAL_SUSPENSION") await (await import("../platform/vendors/service.js")).reinstateBusiness(actor, e.subject_id, why, req);
    else if (e.action === "REVIEW_HIDE") await (await import("../platform/marketplace/service.js")).restoreReview(actor, e.subject_id, why, req);
    else if (e.action === "ACCOUNT_SUSPENSION") {
      const u = await prisma.user.findUnique({ where: { id: Number(e.subject_id) }, select: { role: true, vendor: { select: { id: true } } } });
      if (u?.role === "CUSTOMER") await (await import("../platform/customers/service.js")).reinstate(actor, e.subject_id, why, req);
      else if (u?.vendor) await (await import("../platform/vendors/service.js")).reinstateAccount(actor, u.vendor.id, why, req);
    }
  } catch (err) {
    if (err?.code !== "STATE_CONFLICT") throw err; // already reinstated by other means: record the reversal anyway
  }
  return prisma.$transaction(async (tx) => {
    const u = await tx.enforcementAction.update({ where: { id: e.id }, data: { status: "REVERSED", reversed_at: new Date(), reversed_reason: reason } });
    await audit.record({ actor: auditActor(actor), action: "enforcement.reversed", target: { type: "EnforcementAction", id: e.id }, reason, details: auditDetails(actor, { action: e.action, subject: { type: e.subject_type, id: e.subject_id } }), req }, tx);
    return shapeEnforcement(u);
  });
}

// ── Appeals ──
export async function submitAppeal(actor, { enforcement, statement, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const e = await enfOr404(enforcement);
  if (!["APPLIED", "APPROVED"].includes(e.status)) throw CONFLICT("Only an approved or applied action can be appealed.");
  if (e.appeals.some((a) => ["SUBMITTED", "UNDER_REVIEW"].includes(a.status))) throw CONFLICT("An appeal for this action is already open.");
  if (!statement || String(statement).trim().length < 10) throw new AppError("Record the appellant's statement (at least 10 characters).", 400, "VALIDATION");
  return prisma.$transaction(async (tx) => {
    const a = await tx.enforcementAppeal.create({ data: { enforcement_id: e.id, statement: String(statement).trim().slice(0, 5000), recorded_by_label: actor.label } });
    await audit.record({ actor: auditActor(actor), action: "appeal.submitted", target: { type: "EnforcementAppeal", id: a.id }, reason, details: auditDetails(actor, { enforcement: e.id }), req }, tx);
    return { id: a.id, status: a.status };
  });
}

export async function decideAppeal(actor, { id, decision, reason: rawReason }, req = null) {
  ownerChange(actor);
  const reason = parseReason(rawReason);
  const d = String(decision || "").toUpperCase();
  if (!["UPHELD", "OVERTURNED", "UNDER_REVIEW"].includes(d)) throw new AppError("Decision must be UNDER_REVIEW, UPHELD or OVERTURNED.", 400, "VALIDATION");
  const a = await prisma.enforcementAppeal.findUnique({ where: { id: Number(id) || 0 }, include: { enforcement: { include: { investigation: true, appeals: true } } } });
  if (!a) throw NOT_FOUND("Appeal");
  if (!["SUBMITTED", "UNDER_REVIEW"].includes(a.status)) throw CONFLICT(`This appeal was already decided (${a.status}).`);
  if (d === "UNDER_REVIEW" && a.status === "UNDER_REVIEW") throw CONFLICT("The appeal is already under review.");
  const u = await prisma.$transaction(async (tx) => {
    const r = await tx.enforcementAppeal.update({ where: { id: a.id }, data: { status: d, ...(d !== "UNDER_REVIEW" ? { decided_at: new Date(), decided_by_label: actor.label, decision_reason: reason } : {}) } });
    await audit.record({ actor: auditActor(actor), action: `appeal.${d.toLowerCase()}`, target: { type: "EnforcementAppeal", id: a.id }, reason, details: auditDetails(actor, { enforcement: a.enforcement_id }), req }, tx);
    return r;
  });
  // An overturned appeal undoes the enforcement (through the same services, audited).
  let reversed = null;
  if (d === "OVERTURNED" && a.enforcement.status === "APPLIED") reversed = await reverse(actor, a.enforcement, `Appeal #${a.id} overturned: ${reason}`, req);
  return { id: u.id, status: u.status, enforcementReversed: !!reversed };
}

export async function overview(actor) {
  ownerRead(actor);
  const [stages, openAlerts, investigations, pendingEnforcement, openAppeals, lastEval] = await Promise.all([
    prisma.monitoringRule.groupBy({ by: ["stage"], _count: true }),
    prisma.monitoringAlert.count({ where: { status: { in: ["OPEN", "ACKNOWLEDGED"] } } }),
    prisma.investigation.groupBy({ by: ["status"], _count: true }),
    prisma.enforcementAction.count({ where: { status: { in: ["PROPOSED", "APPROVED"] } } }),
    prisma.enforcementAppeal.count({ where: { status: { in: ["SUBMITTED", "UNDER_REVIEW"] } } }),
    prisma.monitoringRule.findFirst({ orderBy: { last_evaluated_at: "desc" }, select: { last_evaluated_at: true } }),
  ]);
  return { rulesByStage: Object.fromEntries(stages.map((s) => [s.stage, s._count])), openAlerts, investigations: Object.fromEntries(investigations.map((i) => [i.status, i._count])), pendingEnforcement, openAppeals, lastEvaluatedAt: lastEval?.last_evaluated_at ?? null };
}
