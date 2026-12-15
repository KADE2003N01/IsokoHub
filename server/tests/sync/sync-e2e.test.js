/**
 * Two-sided synchronization test: a simulated Production and a simulated offline workspace,
 * each a FRESH throwaway database on the local test server (isokohub_local_test_sync_e2e_<run>_p|o),
 * each step in its own process with its own environment and storage folder.
 *
 *   npm run test:sync:e2e
 *
 * SAFETY: credentials come ONLY from server/.env.local-test (loopback host and an
 * isokohub_local_test* database are required; checked by validateLocalTestTarget). server/.env is
 * never read: children run with cwd = a temporary folder, so dotenv finds no .env. The two
 * databases are created, migrated with `prisma migrate deploy`, and dropped at the end.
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
const DB = { P: `isokohub_local_test_sync_e2e_${RUN}_p`, O: `isokohub_local_test_sync_e2e_${RUN}_o` };
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `isokohub-sync-e2e-${RUN}-`));
const skip = !fs.existsSync(envFile) && "server/.env.local-test is missing";

const base = skip ? {} : dotenv.parse(fs.readFileSync(envFile));
const withDb = (name) => { const v = { ...base }; for (const k of ["DATABASE_URL", "DIRECT_URL"]) { const u = new URL(v[k]); u.pathname = `/${name}`; v[k] = u.toString(); } return v; };

function sideEnv(side) {
  const v = withDb(DB[side]);
  const { problems } = validateLocalTestTarget(v);
  if (problems.length) throw new Error(`Refusing: ${problems.join("; ")}`);
  const root = path.join(scratch, side);
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA,
    ...v,
    // No real secret is needed: each side gets its own random keys (like two machines).
    PLATFORM_SECRET_KEY: crypto.createHash("sha256").update(`e2e-${RUN}-${side}-platform`).digest("hex"),
    PLATFORM_JWT_SECRET: crypto.createHash("sha256").update(`e2e-${RUN}-${side}-jwt`).digest("hex"),
    JWT_SECRET: crypto.createHash("sha256").update(`e2e-${RUN}-${side}-app`).digest("hex"),
    PLATFORM_TEST_DATABASE_URL: v.DATABASE_URL, TESTING_DATABASE_URL: v.DATABASE_URL, TESTING_DIRECT_URL: v.DIRECT_URL,
    ISOKOHUB_SYNC_ROLE: side === "P" ? "PRODUCTION" : "OFFLINE",
    ISOKOHUB_STORAGE_ROOT: path.join(root, "storage"),
    ISOKOHUB_UPLOAD_DIR: path.join(root, "uploads"),
    E2E_RUN: RUN,
  };
}

function db(action, side) {
  const r = spawnSync(process.execPath, [path.join(SERVER, "scripts/db-localtest.js"), action, "--database", DB[side]], { cwd: SERVER, encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA }, timeout: 300000 });
  if (r.status !== 0) throw new Error(`db-localtest ${action} ${DB[side]} failed:\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

function run(side, step, args = {}) {
  const r = spawnSync(process.execPath, [path.join(here, "driver.js"), JSON.stringify({ step, args })], { cwd: scratch, env: sideEnv(side), encoding: "utf8", timeout: 180000 });
  const line = String(r.stdout).split("\n").reverse().find((l) => l.startsWith("@@RESULT ") || l.startsWith("@@ERROR "));
  if (!line) throw new Error(`${side}:${step} produced no result (exit ${r.status}).\n${r.stdout}\n${r.stderr}`);
  if (line.startsWith("@@ERROR ")) throw new Error(`${side}:${step} failed: ${line.slice(8)}\n${r.stderr.split("\n").slice(-8).join("\n")}`);
  return JSON.parse(line.slice(9));
}

before(() => {
  if (skip) return;
  for (const side of ["P", "O"]) { db("create", side); db("deploy", side); }
});
after(() => {
  if (skip) return;
  for (const side of ["P", "O"]) { try { db("drop", side); } catch (e) { console.error(String(e.message).split("\n")[0]); } }
  fs.rmSync(scratch, { recursive: true, force: true });
});

test("Production → Offline → Production synchronization, end to end", { skip, timeout: 900000 }, async (t) => {
  const fx = run("P", "P:setup");

  await t.test("keys: each side generates its own; the peer's public keys are installed by fingerprint", () => {
    const p = run("P", "keygen", { purposes: ["SIGNING"] });
    const o = run("O", "keygen", { purposes: ["SIGNING", "SEALING"] });
    const pi = run("P", "install", { keys: [{ environment: "OFFLINE", purpose: "SIGNING", ...o.SIGNING }, { environment: "OFFLINE", purpose: "SEALING", ...o.SEALING }] });
    const oi = run("O", "install", { keys: [{ environment: "PRODUCTION", purpose: "SIGNING", ...p.SIGNING }] });
    assert.equal(pi.wrongFingerprint.code, "FINGERPRINT_MISMATCH");
    assert.equal(oi.installed, 1);
  });

  let full;
  let lastIncrementalPath;
  await t.test("full extract is sealed; full import mirrors data and never carries auth data", () => {
    full = run("P", "P:extract", { type: "FULL" });
    assert.equal(full.sealed, true);
    assert.ok(fs.existsSync(path.join(full.path, "payload.sealed")) && !fs.existsSync(path.join(full.path, "payload.json")), "customer data is never in clear text on the medium");
    assert.ok(!fs.readFileSync(path.join(full.path, "manifest.json"), "utf8").includes("@example.test"));
    const imp = run("O", "O:prepare-and-import", { path: full.path });
    assert.equal(imp.result.status, "SUCCEEDED", JSON.stringify(imp.result.tally));
    assert.equal(imp.againAlreadyImported, true, "re-importing the same package is a no-op");
    const m = run("O", "O:inspect-mirror", { vendorUserRef: fx.vendorUserRef, vendorSyncRef: fx.vendorSyncRef, orderCode: fx.orderCode, arrangedCode: fx.arrangedCode, doomedSyncRef: fx.doomedCategory.syncRef });
    // Scheduling (migration w): the agreed appointment and its full history arrive intact;
    // actor identity (role + label), environment and timestamps are kept; the address is not.
    assert.deepEqual(m.vendorScheduling, { fixedHours: false, delivery: true });
    assert.equal(m.arranged.fulfilment, "DELIVERY_ARRANGED");
    assert.equal(m.arranged.status, "CONFIRMED");
    assert.equal(m.arranged.appointmentFor, fx.appointmentFor);
    assert.equal(m.arranged.pickupTime, null);
    assert.equal(m.arranged.readyBy, true);
    assert.equal(m.arranged.version, 2);
    assert.equal(m.arranged.deliveryAddress, null, "a delivery address is never synchronized");
    assert.deepEqual(m.arranged.events.map((e) => e.kind), ["REQUESTED", "PROPOSED", "ACCEPTED"]);
    assert.ok(m.arranged.events.every((e) => e.environment === "PRODUCTION" && e.actorRole && e.actorLabel?.startsWith("user ") && e.actorId === null), "actors by role + label (no local ids)");
    assert.equal(m.arranged.events[1].reason, "Paint drying");
    assert.equal(m.arranged.events[1].notice, "SENT");
    assert.deepEqual(m.vendorUser, { syncSource: "PRODUCTION_MIRROR", hasPassword: false, hasTotp: false, hasPhone: false });
    assert.deepEqual(m.vendor, { syncSource: "PRODUCTION", isLocalOnly: false, productionId: fx.vendorId, approval: "APPROVED" });
    assert.equal(m.order.syncSource, "PRODUCTION");
    assert.equal(m.menuItems, 2);
    assert.equal(m.doomedCategoryPresent, true);
    assert.equal(m.outboxEntries, 0, "imported mirrors are never captured for submission");
    assert.match(m.image.url, /^\/uploads\/\d+-[a-f0-9]{12}\.png$/, "the mirror points at a local copy");
    assert.equal(m.image.originalUrl, fx.imageUrl, "the original Production reference is kept");
    assert.equal(m.image.fileSha, fx.imageSha, "the file arrived intact");
    assert.equal(m.image.recordedSha, fx.imageSha);
  });

  await t.test("mirrors and orders are read-only offline (database-enforced)", () => {
    const g = run("O", "O:guard", { vendorSyncRef: fx.vendorSyncRef, orderCode: fx.orderCode });
    for (const k of ["mirrorVendorUpdate", "mirrorMenuDelete", "orderUpdate", "scheduleInsert"]) {
      assert.match(g[k]?.message || "", /ISOKOHUB_MIRROR_READ_ONLY/, k);
      assert.equal(g[k].mapped, "OFFLINE_MIRROR_READ_ONLY", `${k}: API and terminal show a clear 409`);
    }
    assert.equal(g.unchanged, "Mirror Shop");
  });

  await t.test("local suspension of a Production business: overlay only, hidden here, audited as local", () => {
    const o = run("O", "O:overlay", { vendorSyncRef: fx.vendorSyncRef });
    assert.equal(o.before, 1);
    assert.equal(o.during, 0, "hidden from the local marketplace");
    assert.equal(o.productionRowUntouched, true, "the mirrored row is not modified");
    assert.equal(o.origin, "PRODUCTION_MIRROR");
    assert.equal(o.localSuspension, true);
    assert.equal(o.again, "STATE_CONFLICT");
    assert.deepEqual(o.audits.map((a) => a.localOnly), [true, true]);
  });

  let work;
  await t.test("offline changes are captured in the outbox with the acting user", () => {
    work = run("O", "O:local-work", { vendorSyncRef: fx.vendorSyncRef });
    assert.equal(work.itemLocal, true);
    const types = work.outbox.map((e) => `${e.entity_type}:${e.operation}`);
    for (const t2 of ["MenuItem:INSERT", "Category:INSERT", "Collection:INSERT", "Vendor:INSERT", "MenuItem:UPDATE"]) assert.ok(types.includes(t2), `${t2} in ${types}`);
    assert.ok(work.outbox.every((e) => e.status === "PENDING"));
    assert.ok(work.outbox.filter((e) => e.sync_ref === work.itemSyncRef).every((e) => e.actor_role === "VENDOR" && e.actor_label === `user ${fx.vendorUserRef}`));
  });

  let sub;
  await t.test("submission: assemble, export (verified copy), transfer; abandon refused after transfer; Owner code required", () => {
    sub = run("O", "O:assemble-export-transfer", { transferDir: path.join(scratch, "usb") });
    assert.equal(sub.verifiedCopy, true);
    assert.equal(sub.transferred, "TRANSFERRED");
    assert.equal(sub.abandonAfterTransfer.code, "STATE_CONFLICT");
    assert.equal(sub.noCode.code, "OWNER_CODE_REQUIRED");
    assert.deepEqual(sub.statuses.map((s) => s.status), ["SUBMITTED"]);
  });

  await t.test("Production refuses a tampered package and audits the refusal", () => {
    const r = run("P", "P:tamper-receive", { path: sub.copiedTo, scratch });
    assert.equal(r.refused.code, "PAYLOAD_HASH_MISMATCH");
    assert.equal(r.refusedAudit, 1);
  });

  let applied;
  await t.test("Production validates and applies under its own rules; idempotent; signed receipt", () => {
    const rec = run("P", "P:receive", { path: sub.copiedTo });
    assert.equal(rec.package.status, "VALIDATED");
    applied = run("P", "P:review-apply", { manifestId: sub.manifestId, path: sub.copiedTo });
    assert.equal(applied.status, "PARTIAL");
    assert.equal(applied.againAlreadyApplied, true);
    assert.equal(applied.receivedAgain, true);
    const byRef = Object.groupBy(applied.receipt.entries, (e) => e.sync_ref);
    assert.ok(byRef[work.itemSyncRef].every((e) => e.outcome === "ACCEPTED"));
    assert.equal(byRef[work.localVendorSyncRef][0].reason_code, "OWNER_NOT_ON_PRODUCTION");
    assert.equal(byRef[work.localVendorSyncRef][0].outcome, "REJECTED_FINAL");
    const ins = run("P", "P:inspect-applied", { itemSyncRef: work.itemSyncRef, collectionSyncRef: work.collectionSyncRef, localVendorSyncRef: work.localVendorSyncRef });
    assert.deepEqual(ins.item, { syncSource: "OFFLINE_IMPORT", price: 2100, isLocalOnly: false });
    assert.deepEqual(ins.collection, { status: "DRAFT", items: 1, syncSource: "OFFLINE_IMPORT" });
    assert.equal(ins.localVendorCreated, false, "accounts and businesses are never created from an unknown offline owner");
    const itemAudit = ins.audits.find((a) => a.action === "sync.applied.menuitem.insert");
    assert.equal(itemAudit.actorRole, "PLATFORM_OWNER", "authority: the Production Owner");
    assert.equal(itemAudit.origin.actor_role, "VENDOR", "attribution: the original offline actor is preserved");
    assert.equal(itemAudit.origin.actor_label, `user ${fx.vendorUserRef}`);
    assert.equal(itemAudit.environment, "TESTING");
    assert.equal(itemAudit.manifest, sub.manifestId);
  });

  await t.test("offline confirms the receipt (idempotent); rejected entries can be re-queued", () => {
    const c = run("O", "O:confirm", { receiptPath: applied.receiptPath });
    assert.equal(c.confirmed, "CONFIRMED");
    assert.equal(c.productionStatus, "PARTIAL");
    assert.equal(c.againAlreadyConfirmed, true);
    assert.equal(c.rows.filter((r) => r.status === "REJECTED").length, 1);
    assert.ok(c.rows.filter((r) => r.status === "ACCEPTED").length >= 4);
    assert.equal(c.requeued.status, "PENDING");
  });

  await t.test("an un-transferred package can be abandoned; its entries return to PENDING", () => {
    const a = run("O", "O:abandon-flow", { vendorSyncRef: fx.vendorSyncRef });
    assert.equal(a.abandoned, "ABANDONED");
    assert.equal(a.returned, 2);
    assert.equal(a.pending, 2);
  });

  await t.test("incremental: signed request → extract since cursors → import (updates, deletions, reconciliation)", () => {
    run("P", "P:change", { m1Id: fx.m1.id, doomedCategoryId: fx.doomedCategory.id });
    const req = run("O", "O:request");
    const inc = run("P", "P:extract", { type: "INCREMENTAL", requestPath: req.path });
    lastIncrementalPath = inc.path;
    const imp = run("O", "O:import", { path: inc.path });
    assert.ok(["SUCCEEDED", "PARTIAL"].includes(imp.status), JSON.stringify(imp));
    const s = run("O", "O:inspect-incremental", { m1SyncRef: fx.m1.syncRef, itemSyncRef: work.itemSyncRef, doomedSyncRef: fx.doomedCategory.syncRef });
    assert.equal(s.m1Price, 1700);
    assert.equal(s.doomedCategoryPresent, false);
    assert.equal(s.acceptedItem.syncSource, "PRODUCTION", "the accepted draft is now Production's mirror");
    assert.equal(s.acceptedItem.isLocalOnly, false);
    assert.ok(s.auditEnvironments.every((e) => e !== "UNKNOWN"));
    const ov = run("O", "O:overlay-after-import", { vendorSyncRef: fx.vendorSyncRef });
    assert.equal(ov.keptAcrossImport, true, "imports never overwrite local decisions");
    assert.equal(ov.visibleAfterReinstate, 1);
  });

  await t.test("recovery: crashed import and crashed apply are safely repeated; a tampered import changes nothing", () => {
    const c = run("O", "O:crash-then-reimport", { path: lastIncrementalPath });
    assert.equal(c.alreadyImported, false);
    assert.deepEqual(c.after, c.before, "no duplicates after re-importing");
    const tp = run("O", "O:tampered-import", { path: full.path, scratch });
    assert.equal(tp.refused, "UNSEAL_FAILED");
    assert.equal(tp.unchanged, true);
    const a = run("P", "P:crash-then-reapply", { manifestId: sub.manifestId });
    assert.equal(a.status, "PARTIAL");
    assert.equal(a.itemsUnchanged, true, "re-applying creates nothing twice");
    assert.ok(a.outcomes.includes("REJECTED_FINAL:OWNER_NOT_ON_PRODUCTION"));
  });

  await t.test("deferred records are retried by the next package once the conflict is fixed", () => {
    const email = `clash-${crypto.randomBytes(3).toString("hex")}@example.test`;
    const local = run("O", "O:local-user", { email });
    const nv = run("P", "P:new-vendor", { email });
    const inc1 = run("P", "P:extract", { type: "INCREMENTAL", requestPath: run("O", "O:request").path });
    const imp1 = run("O", "O:import", { path: inc1.path });
    assert.equal(imp1.status, "PARTIAL");
    let st = run("O", "O:import-state", nv);
    assert.equal(st.vendorPresent, false);
    assert.ok(st.openErrors.length > 0);
    run("O", "O:fix-clash", { id: local.id, email });
    const inc2 = run("P", "P:extract", { type: "INCREMENTAL", requestPath: run("O", "O:request").path });
    const imp2 = run("O", "O:import", { path: inc2.path });
    st = run("O", "O:import-state", nv);
    assert.equal(st.vendorPresent, true, JSON.stringify(imp2.tally));
    assert.equal(st.itemPresent, true);
  });

  await t.test("a revoked signing key is refused at once; keys are never deleted; a new key restores trust", () => {
    const r = run("P", "revoke-peer");
    assert.equal(r.deleteRefused, true);
    const pkg = run("O", "O:assemble-export", { transferDir: path.join(scratch, "usb2") });
    const refused = run("P", "P:receive-expect-refusal", { path: pkg.copiedTo, manifestId: pkg.manifestId });
    assert.equal(refused.refused.code, "UNTRUSTED_SIGNING_KEY");
    assert.equal(refused.recorded, 0, "nothing recorded from an untrusted package");
    const o = run("O", "keygen", { purposes: ["SIGNING"] });
    run("P", "install", { keys: [{ environment: "OFFLINE", purpose: "SIGNING", ...o.SIGNING }] });
    const pkg2 = run("O", "O:assemble-export-after-abandon", { manifestId: pkg.manifestId, transferDir: path.join(scratch, "usb3") });
    const rec = run("P", "P:receive", { path: pkg2.copiedTo });
    assert.equal(rec.package.status, "VALIDATED");
  });
});
