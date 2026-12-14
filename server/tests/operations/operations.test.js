/**
 * Storage, backup and monitoring against a FRESH throwaway database on the local test server
 * (isokohub_local_test_ops_e2e_<run>), simulating the offline workspace. Credentials only from
 * server/.env.local-test; server/.env is never read (children run in a temporary folder).
 *
 *   npm run test:operations
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { validateLocalTestTarget } from "../../scripts/db-localtest.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(here, "../..");
const envFile = path.join(SERVER, ".env.local-test");
const RUN = crypto.randomBytes(4).toString("hex");
const DB = `isokohub_local_test_ops_e2e_${RUN}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `isokohub-ops-${RUN}-`));
const skip = !fs.existsSync(envFile) && "server/.env.local-test is missing";
const OS_ENV = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA };

function env() {
  const v = dotenv.parse(fs.readFileSync(envFile));
  for (const k of ["DATABASE_URL", "DIRECT_URL"]) { const u = new URL(v[k]); u.pathname = `/${DB}`; v[k] = u.toString(); }
  const { problems } = validateLocalTestTarget(v);
  if (problems.length) throw new Error(`Refusing: ${problems.join("; ")}`);
  const h = (s) => crypto.createHash("sha256").update(`ops-${RUN}-${s}`).digest("hex");
  return { ...OS_ENV, ...v, PLATFORM_SECRET_KEY: h("p"), PLATFORM_JWT_SECRET: h("j"), JWT_SECRET: h("a"), PLATFORM_TEST_DATABASE_URL: v.DATABASE_URL, TESTING_DATABASE_URL: v.DATABASE_URL, TESTING_DIRECT_URL: v.DIRECT_URL, ISOKOHUB_SYNC_ROLE: "OFFLINE", ISOKOHUB_STORAGE_ROOT: path.join(scratch, "storage"), ISOKOHUB_UPLOAD_DIR: path.join(scratch, "uploads"), E2E_RUN: RUN };
}
function db(action) {
  const r = spawnSync(process.execPath, [path.join(SERVER, "scripts/db-localtest.js"), action, "--database", DB], { cwd: SERVER, encoding: "utf8", env: OS_ENV, timeout: 300000 });
  if (r.status !== 0) throw new Error(`db-localtest ${action} failed:\n${r.stdout}\n${r.stderr}`);
}
function run(step) {
  const r = spawnSync(process.execPath, [path.join(here, "driver.js"), JSON.stringify({ step })], { cwd: scratch, env: env(), encoding: "utf8", timeout: 600000 });
  const line = String(r.stdout).split("\n").reverse().find((l) => l.startsWith("@@RESULT ") || l.startsWith("@@ERROR "));
  if (!line) throw new Error(`${step}: no result (exit ${r.status})\n${r.stdout}\n${r.stderr}`);
  if (line.startsWith("@@ERROR ")) throw new Error(`${step} failed: ${line.slice(8)}\n${r.stderr.split("\n").slice(-8).join("\n")}`);
  return JSON.parse(line.slice(9));
}

before(() => { if (!skip) { db("create"); db("deploy"); } });
after(() => { if (!skip) { try { db("drop"); } catch (e) { console.error(String(e.message).split("\n")[0]); } } fs.rmSync(scratch, { recursive: true, force: true }); });

test("storage: quotas, protected files, quarantine cleanup and restore, integrity", { skip }, () => {
  const s = run("storage");
  assert.equal(s.environment, "TESTING");
  assert.equal(s.quotaNoCode, "OWNER_CODE_REQUIRED");
  assert.equal(s.overQuota, "STORAGE_QUOTA_EXCEEDED");
  assert.equal(s.essentialAllowed, true, "essential operations are never blocked");
  assert.equal(s.pubQuota, 1048576);
  assert.equal(s.pendingOutbox, 1, "a pending submission still refers to the photo");
  assert.deepEqual(s.candidates, ["1700000000003-cccccccccccc.png"], "only the old orphan is a candidate");
  assert.equal(s.wrongToken, "STATE_CONFLICT");
  assert.equal(s.moved, 1);
  assert.deepEqual(s.afterCleanup, { referenced: true, pendingRef: true, oldOrphan: false, freshOrphan: true });
  assert.equal(s.quarantineBatches, 1);
  assert.equal(s.restored, 1);
  assert.equal(s.afterRestore, true);
  assert.deepEqual(s.integrityProblems, ["1700000000005-eeeeeeeeeeee.png"]);
  for (const a of ["storage.quota.set:TESTING", "storage.cleanup:TESTING", "storage.quarantine.restored:TESTING"]) assert.ok(s.audits.includes(a), a);
});

test("backup: create and verify, corruption detected, restore preview, guarded restore, Production refused", { skip, timeout: 600000 }, () => {
  const b = run("backup");
  assert.equal(b.noCodeCreate, "OWNER_CODE_REQUIRED");
  assert.equal(b.firstStatus, "VERIFIED");
  assert.ok(b.firstChecks.every((c) => c.endsWith(":true")), b.firstChecks.join(", "));
  assert.equal(b.corruptedStatus, "FAILED_VERIFICATION");
  assert.ok(b.corruptedFailed.includes("checksum"));
  assert.equal(b.previewBad.canRestore, false);
  assert.equal(b.previewGood.canRestore, true);
  assert.equal(b.previewGood.migration, "IDENTICAL");
  assert.equal(b.wrongConfirm, "RESTORE_CONFIRMATION");
  assert.equal(b.safetyStatus, "VERIFIED", "a verified safety backup is taken first");
  assert.deepEqual(b.restoredHealth, { database: true, migrationsMatchBackup: true, connected: true });
  assert.equal(b.userGone, true, "the change made after the backup is undone");
  assert.deepEqual(b.history.map((h) => h.kind), ["MANUAL", "MANUAL", "SAFETY"], "backup history survives the restore");
  assert.equal(b.restoreAudit, 1);
  assert.equal(b.prodCreate, "BACKUP_WRONG_ENVIRONMENT");
  assert.equal(b.prodPreview.canRestore, false);
});

test("monitoring: lifecycle, dedup, Owner accountability, investigation, evidence, enforcement and appeal", { skip }, () => {
  const m = run("monitoring");
  assert.equal(m.noCodeEval, "OWNER_CODE_REQUIRED");
  assert.equal(m.firstSignals, 1);
  assert.equal(m.firstAlerts, 0, "OBSERVATION never alerts");
  assert.equal(m.dedupSignals, 0);
  assert.equal(m.skip, "STATE_CONFLICT", "no skipping stages");
  assert.equal(m.reviewAlerts, 1, "REVIEW raises alerts");
  assert.match(m.ownerSignal, /^User \d+$/);
  assert.equal(m.ownerRole, "PLATFORM_OWNER", "the Owner is monitored too");
  assert.equal(m.enfEarly, "NOT_FOUND");
  assert.equal(m.enfBeforeFindings, "STATE_CONFLICT");
  assert.equal(m.applyBeforeApproval, "STATE_CONFLICT");
  assert.equal(m.approveNoCode, "OWNER_CODE_REQUIRED");
  assert.equal(m.closeWhilePending, "STATE_CONFLICT");
  assert.equal(m.suspendedAfterApply, true);
  assert.equal(m.appealDecision, "OVERTURNED");
  assert.equal(m.enforcementReversed, true);
  assert.equal(m.reinstatedAfterAppeal, true);
  assert.equal(m.status, "CLOSED");
  assert.deepEqual([...new Set(m.evidenceKinds)].sort(), ["AUDIT_EXTRACT", "NOTE", "RECORD_SNAPSHOT", "SIGNAL"]);
  assert.equal(m.evidenceIntact, true);
  assert.equal(m.enforcementStatus, "REVERSED");
  assert.equal(m.evidenceUpdate, "refused", "evidence is append-only");
  assert.equal(m.retiredRan, false);
  for (const a of ["investigation.opened", "investigation.findings_recorded", "investigation.closed"]) assert.ok(m.historyActions.includes(a), a);
});
