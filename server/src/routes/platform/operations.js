// /api/v1/platform/operations/...: the Owner Control Room. Owner only. Every handler calls the
// same service the terminal uses (src/operations/*, src/sync/*); nothing is computed here.
//   reads    ownerOnly (signed-in Owner)
//   changes  ownerChangeAs(kind): the Owner plus a two-factor unlock of that kind; enforcement and
//            permanent purges always need a fresh code, even with action prompts turned off.
// Not offered here, on purpose (terminal only): database restore (it must never run under a live
// server, and this server is one), key generation/installation and package import/export/apply
// (they read and write package folders on the server machine and establish trust).
import { Router } from "express";
import { config } from "../../config/env.js";
import { syncRole } from "../../sync/environment.js";
import * as storage from "../../operations/storage.js";
import * as backup from "../../operations/backup.js";
import * as monitoring from "../../operations/monitoring.js";
import * as offline from "../../operations/offline.js";
import * as diagnostics from "../../operations/diagnostics.js";
import * as syncStatus from "../../sync/status.js";
import * as syncKeys from "../../sync/keys.js";
import * as importer from "../../sync/importer.js";
import * as submission from "../../sync/submission.js";
import { handle, body, ownerOnly, ownerChangeAs } from "./util.js";

const router = Router();
const P = "/operations";
const manage = ownerChangeAs("operations.manage");
const work = ownerChangeAs("operations.investigations");
const enforce = ownerChangeAs("always.operations.enforcement");
const q = (req) => req.query || {};

// Which environment and database this Control Room is looking at (shown on every page).
router.get(`${P}/context`, ...ownerOnly, handle(() => {
  const t = config.databaseTarget;
  return { environment: t.environment, database: t.databaseName, host: t.host, syncRole: syncRole() };
}));
router.get(`${P}/diagnostics`, ...ownerOnly, handle((req) => diagnostics.report(req.actor)));

// Offline Operations
router.get(`${P}/offline`, ...ownerOnly, handle((req) => offline.status(req.actor)));
router.get(`${P}/offline/sessions`, ...ownerOnly, handle((req) => offline.sessions(req.actor, q(req))));
router.post(`${P}/offline/sessions/start`, ...manage, handle((req) => offline.startSession(req.actor, body(req), req)));
router.post(`${P}/offline/sessions/end`, ...manage, handle((req) => offline.endSession(req.actor, body(req), req)));

// Synchronization (status and safe recovery actions)
router.get(`${P}/sync`, ...ownerOnly, handle((req) => syncStatus.overview(req.actor)));
router.get(`${P}/sync/outbox`, ...ownerOnly, handle((req) => syncStatus.outbox(req.actor, q(req))));
router.get(`${P}/sync/packages`, ...ownerOnly, handle((req) => syncStatus.packages(req.actor, q(req))));
router.get(`${P}/sync/packages/:manifestId`, ...ownerOnly, handle((req) => syncStatus.packageDetail(req.actor, req.params.manifestId)));
router.get(`${P}/sync/errors`, ...ownerOnly, handle((req) => syncStatus.importErrors(req.actor, q(req))));
router.get(`${P}/sync/keys`, ...ownerOnly, handle((req) => syncKeys.list(req.actor)));
router.post(`${P}/sync/errors/:id/resolve`, ...ownerChangeAs("operations.sync"), handle((req) => importer.resolveError(req.actor, { ...body(req), id: req.params.id }, req)));
router.post(`${P}/sync/outbox/:id/requeue`, ...ownerChangeAs("operations.sync"), handle((req) => submission.requeue(req.actor, { ...body(req), id: req.params.id }, req)));
router.post(`${P}/sync/packages/:manifestId/abandon`, ...ownerChangeAs("operations.sync"), handle((req) => submission.abandon(req.actor, { ...body(req), manifestId: req.params.manifestId }, req)));

// Monitoring
router.get(`${P}/monitoring`, ...ownerOnly, handle((req) => monitoring.overview(req.actor)));
router.get(`${P}/monitoring/rules`, ...ownerOnly, handle((req) => monitoring.rules(req.actor)));
router.get(`${P}/monitoring/signals`, ...ownerOnly, handle((req) => monitoring.signals(req.actor, q(req))));
router.get(`${P}/monitoring/alerts`, ...ownerOnly, handle((req) => monitoring.alerts(req.actor, q(req))));
router.post(`${P}/monitoring/evaluate`, ...manage, handle((req) => monitoring.evaluate(req.actor, body(req), req)));
router.post(`${P}/monitoring/rules/:key/stage`, ...manage, handle((req) => monitoring.setStage(req.actor, { ...body(req), key: req.params.key }, req)));
router.post(`${P}/monitoring/rules/:key/params`, ...manage, handle((req) => monitoring.setParams(req.actor, { ...body(req), key: req.params.key }, req)));
router.post(`${P}/monitoring/alerts/:id`, ...work, handle((req) => monitoring.handleAlert(req.actor, { ...body(req), id: req.params.id }, req)));

// Investigations, enforcement, appeals
router.get(`${P}/investigations`, ...ownerOnly, handle((req) => monitoring.listInvestigations(req.actor, q(req))));
router.get(`${P}/investigations/:ref`, ...ownerOnly, handle((req) => monitoring.getInvestigation(req.actor, { investigation: req.params.ref })));
router.post(`${P}/investigations`, ...work, handle((req) => monitoring.openInvestigation(req.actor, body(req), req), 201));
const inv = (fn) => handle((req) => fn(req.actor, { ...body(req), investigation: req.params.ref }, req));
router.post(`${P}/investigations/:ref/notes`, ...work, inv(monitoring.addNote));
router.post(`${P}/investigations/:ref/evidence/audit`, ...work, inv(monitoring.collectAuditEvidence));
router.post(`${P}/investigations/:ref/assign`, ...work, inv(monitoring.assign));
router.post(`${P}/investigations/:ref/findings`, ...work, inv(monitoring.recordFindings));
router.post(`${P}/investigations/:ref/close`, ...work, inv(monitoring.close));
router.post(`${P}/investigations/:ref/reopen`, ...work, inv(monitoring.reopen));
router.post(`${P}/investigations/:ref/enforcement`, ...work, inv(monitoring.proposeEnforcement));
router.post(`${P}/enforcement/:id/decide`, ...enforce, handle((req) => monitoring.decideEnforcement(req.actor, { ...body(req), id: req.params.id }, req)));
router.post(`${P}/enforcement/:id/apply`, ...enforce, handle((req) => monitoring.applyEnforcement(req.actor, { ...body(req), id: req.params.id }, req)));
router.post(`${P}/enforcement/:id/reverse`, ...enforce, handle((req) => monitoring.reverseEnforcement(req.actor, { ...body(req), id: req.params.id }, req)));
router.post(`${P}/enforcement/:id/appeals`, ...work, handle((req) => monitoring.submitAppeal(req.actor, { ...body(req), enforcement: req.params.id }, req)));
router.post(`${P}/appeals/:id/decide`, ...enforce, handle((req) => monitoring.decideAppeal(req.actor, { ...body(req), id: req.params.id }, req)));

// Storage & files
router.get(`${P}/storage`, ...ownerOnly, handle((req) => storage.usage(req.actor)));
router.get(`${P}/storage/files`, ...ownerOnly, handle((req) => storage.files(req.actor, q(req))));
router.get(`${P}/storage/integrity`, ...ownerOnly, handle((req) => storage.verifyIntegrity(req.actor, q(req))));
router.get(`${P}/storage/cleanup`, ...ownerOnly, handle((req) => storage.cleanupPreview(req.actor, q(req))));
router.get(`${P}/storage/quarantine`, ...ownerOnly, handle((req) => storage.quarantine(req.actor)));
router.post(`${P}/storage/quotas/:area`, ...manage, handle((req) => {
  const b = body(req);
  return storage.setQuota(req.actor, { ...b, area: req.params.area, limitBytes: Math.round(Number(b.limitMb) * 1048576) }, req);
}));
router.post(`${P}/storage/quotas/:area/remove`, ...manage, handle((req) => storage.removeQuota(req.actor, { ...body(req), area: req.params.area }, req)));
router.post(`${P}/storage/cleanup`, ...manage, handle((req) => storage.cleanup(req.actor, body(req), req)));
router.post(`${P}/storage/quarantine/:batch/restore`, ...manage, handle((req) => storage.restoreQuarantine(req.actor, { ...body(req), batch: req.params.batch }, req)));
router.post(`${P}/storage/quarantine/:batch/purge`, ...ownerChangeAs("always.operations.purge"), handle((req) => storage.purgeQuarantine(req.actor, { ...body(req), batch: req.params.batch }, req)));

// Backup & recovery (restore itself is terminal-only: see the header)
router.get(`${P}/backups`, ...ownerOnly, handle((req) => backup.list(req.actor, q(req))));
router.get(`${P}/backups/:id/restore-preview`, ...ownerOnly, handle((req) => backup.restorePreview(req.actor, { id: req.params.id })));
router.post(`${P}/backups`, ...manage, handle((req) => backup.create(req.actor, { reason: body(req).reason }, req), 201));
router.post(`${P}/backups/:id/verify`, ...manage, handle((req) => backup.verify(req.actor, { id: req.params.id }, req)));
router.post(`${P}/backups/:id/protect`, ...manage, handle((req) => backup.setProtected(req.actor, { ...body(req), id: req.params.id, protect: body(req).protect !== false }, req)));

export default router;
