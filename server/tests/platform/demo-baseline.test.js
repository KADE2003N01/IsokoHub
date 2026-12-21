// Demo baseline export and restore (scripts/demo/baselineStore.js, scripts/demo-baseline.js) on
// the throwaway database: export holds no secrets; a dry run changes nothing; restore puts demo
// edits back, archives (never deletes) items added during a demo, reports new images, writes one
// audit record and is idempotent; it refuses when an account is no longer positively demo; a
// genuine shop is never touched. The command line refuses Production without approval.
import { test, after } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Api, prisma, check, prepareDatabase, makeUser, cleanup, trackCleanup, EXTERNAL_SERVICE_KEYS, TEST_RUN_ID, SERVER_DIR } from "./harness.js";
import { exportBaseline, planFromDatabase, applyRestore } from "../../scripts/demo/baselineStore.js";

const api = new Api();
after(() => cleanup(api));
const KEYS = ["demo.account_ids"];
const demoMail = (n) => `platformtest+${TEST_RUN_ID}-${n}@example.com`;
const ACTOR = { id: null, role: "SYSTEM_TERMINAL", label: "terminal: demo-baseline test" };

test("Demo baseline: export, dry run, restore, idempotence and refusals", async (t) => {
  await check(t, EXTERNAL_SERVICE_KEYS.every((k) => process.env[k] === ""), "safety: every external-service credential is blank");
  const { db } = await prepareDatabase();
  await check(t, /^platform_test_/.test(db), `safety: throwaway database (${db})`);

  const before = await prisma.platformSetting.findMany({ where: { key: { in: KEYS } } });
  const vendorIds = [];
  trackCleanup(async (p) => {
    await p.order.deleteMany({ where: { vendor_id: { in: vendorIds } } });
    await p.platformSetting.deleteMany({ where: { key: { in: KEYS } } });
    for (const row of before) await p.platformSetting.create({ data: { key: row.key, value: row.value, updated_by_id: row.updated_by_id } });
  });

  const mkShop = async (n, email) => {
    const owner = await makeUser(n, { role: "VENDOR", ...(email ? { email } : {}), phone: "0700000000" });
    const v = await prisma.vendor.create({ data: { user_id: owner.id, shop_name: `Baseline ${n}`, location: "Kigali", phone: "0700000001", approval_status: "APPROVED", is_open: true, opens_at: "07:00", closes_at: "20:00", image_url: "https://ik.example/logo.jpg", image_file_id: "logo-1", identity_verified_at: new Date("2026-12-16T10:00:00Z") } });
    vendorIds.push(v.id);
    const a = await prisma.menuItem.create({ data: { vendor_id: v.id, name: `Bread ${n}`, price: 1000, image_url: "https://ik.example/bread.jpg", image_file_id: "bread-1", showcase_position: 1 } });
    const b = await prisma.menuItem.create({ data: { vendor_id: v.id, name: `Cake ${n}`, price: 5000 } });
    return { owner, v, a, b };
  };
  const demo = await mkShop("bl-demo", demoMail("bl-demo"));
  const real = await mkShop("bl-real");
  const customer = await makeUser("bl-customer");
  await prisma.platformSetting.upsert({ where: { key: "demo.account_ids" }, update: { value: [demo.owner.id] }, create: { key: "demo.account_ids", value: [demo.owner.id] } });

  // ── Export ──
  const baseline = await exportBaseline(prisma, { database: { name: db, environment: "TESTING" } });
  const text = JSON.stringify(baseline);
  await check(t, baseline.shops.length === 1 && baseline.shops[0].id === demo.v.id && baseline.shops[0].items.length === 2, "export: the demo shop and its items only", baseline.shops.map((s) => s.id));
  await check(t, !baseline.shops.some((s) => s.id === real.v.id), "export: the genuine shop is not in the baseline");
  await check(t, !/password_hash|token_hash|token_version|totp|approval_status|identity_verified_at|postgres:\/\//.test(text), "export: no password hashes, tokens, platform decisions or connection details");

  // ── A demonstration changes things ──
  await prisma.vendor.update({ where: { id: demo.v.id }, data: { description: "Edited in a demo", opens_at: "10:00", image_url: "https://ik.example/demo-upload.jpg", image_file_id: "demo-upload-1" } });
  await prisma.user.update({ where: { id: demo.owner.id }, data: { name: "Changed in a demo" } });
  await prisma.menuItem.update({ where: { id: demo.a.id }, data: { price: 1, showcase_position: null } });
  await prisma.menuItem.update({ where: { id: demo.b.id }, data: { is_archived: true, is_available: false } }); // deleted by the vendor
  const added = await prisma.menuItem.create({ data: { vendor_id: demo.v.id, name: "Added during demo", price: 700, showcase_position: 2, image_url: "https://ik.example/added.jpg", image_file_id: "added-1" } });
  // The added item is on an order: it must be archived, never deleted.
  const addedOrder = await prisma.order.create({ data: { code: `CB-BL${TEST_RUN_ID}`.slice(0, 30), customer_id: customer.id, vendor_id: demo.v.id, subtotal: 700, total_amount: 700, fulfilment: "PICKUP_SLOT", pickup_time: new Date(Date.now() + 3600_000), items: { create: [{ menu_item_id: added.id, quantity: 1, unit_price: 700, subtotal: 700 }] } } });
  await check(t, !!addedOrder.id, "an order refers to the item added during the demo");
  const realBefore = JSON.stringify(await prisma.vendor.findUnique({ where: { id: real.v.id } })) + JSON.stringify(await prisma.menuItem.findMany({ where: { vendor_id: real.v.id }, orderBy: { id: "asc" } }));

  // ── Dry run ──
  const snapshot = async () => JSON.stringify([await prisma.vendor.findUnique({ where: { id: demo.v.id } }), await prisma.menuItem.findMany({ where: { vendor_id: demo.v.id }, orderBy: { id: "asc" } }), await prisma.user.findUnique({ where: { id: demo.owner.id }, select: { name: true } })]);
  const pre = await snapshot();
  const plan = await planFromDatabase(prisma, baseline);
  await check(t, !plan.refused && plan.summary.shopsChanged === 1 && plan.summary.accountsChanged === 1 && plan.summary.itemsChanged === 2 && plan.summary.addedItemsArchived === 1, "dry run: lists every change", plan.summary || plan.refused);
  await check(t, plan.newImages.some((i) => i.fileId === "demo-upload-1") && plan.newImages.some((i) => i.fileId === "added-1"), "dry run: reports the images uploaded during the demonstration", plan.newImages);
  await check(t, (await snapshot()) === pre, "dry run: nothing was changed");

  // ── Refusals ──
  let err = await applyRestore(prisma, baseline, { reason: "", actor: ACTOR }).then(() => null, (e) => e);
  await check(t, /reason/i.test(err?.message || ""), "restore without a reason is refused");
  const tampered = structuredClone(baseline);
  tampered.shops[0].phone = "0788123456";
  err = await applyRestore(prisma, tampered, { reason: "Tampered file test", actor: ACTOR }).then(() => null, (e) => e);
  await check(t, /checksum/.test(err?.message || ""), "a changed baseline file is refused");
  await prisma.platformSetting.update({ where: { key: "demo.account_ids" }, data: { value: [] } });
  const refusedPlan = await applyRestore(prisma, baseline, { reason: "Not demo any more test", actor: ACTOR });
  await check(t, refusedPlan.refused?.length > 0, "restore is refused when the account is no longer positively demo", refusedPlan.refused);
  await check(t, (await snapshot()) === pre, "…and nothing was changed");
  await prisma.platformSetting.update({ where: { key: "demo.account_ids" }, data: { value: [demo.owner.id] } });

  // ── Apply ──
  const auditBefore = await prisma.auditLog.count({ where: { action: "demo.baseline_restored" } });
  const applied = await applyRestore(prisma, baseline, { reason: "Reset after the demo test", actor: ACTOR, environment: "TESTING" });
  await check(t, !applied.refused && applied.summary.total === 5, "restore applied", applied.summary);
  const v = await prisma.vendor.findUnique({ where: { id: demo.v.id } });
  await check(t, v.description === null && v.opens_at === "07:00" && v.image_url === "https://ik.example/logo.jpg" && v.image_file_id === "logo-1", "shop details, hours and logo link are back to the baseline");
  await check(t, +v.identity_verified_at === +new Date("2026-12-16T10:00:00Z") && v.approval_status === "APPROVED", "stored approval and verification are untouched");
  const items = new Map((await prisma.menuItem.findMany({ where: { vendor_id: demo.v.id } })).map((i) => [i.id, i]));
  await check(t, items.get(demo.a.id).price === 1000 && items.get(demo.a.id).showcase_position === 1, "item price and slideshow place are back");
  await check(t, items.get(demo.b.id).is_archived === false && items.get(demo.b.id).is_available === true, "an item deleted during the demo is back");
  const ad = items.get(added.id);
  await check(t, ad && ad.is_archived === true && ad.is_available === false && ad.showcase_position === null, "an item added during the demo is archived (kept, not deleted)");
  await check(t, (await prisma.user.findUnique({ where: { id: demo.owner.id } })).name === `Test bl-demo`, "the demo owner's name is back");
  const audits = await prisma.auditLog.findMany({ where: { action: "demo.baseline_restored" }, orderBy: { id: "desc" }, take: 1 });
  await check(t, (await prisma.auditLog.count({ where: { action: "demo.baseline_restored" } })) === auditBefore + 1 && audits[0]?.reason === "Reset after the demo test" && audits[0]?.details?.summary?.total === 5, "one audit record with the reason and the summary");
  const realAfter = JSON.stringify(await prisma.vendor.findUnique({ where: { id: real.v.id } })) + JSON.stringify(await prisma.menuItem.findMany({ where: { vendor_id: real.v.id }, orderBy: { id: "asc" } }));
  await check(t, realAfter === realBefore, "the genuine shop and its items are untouched");

  // ── Idempotent ──
  const second = await applyRestore(prisma, baseline, { reason: "Second run check", actor: ACTOR, environment: "TESTING" });
  await check(t, second.summary.total === 0, "a second restore makes no further change", second.summary);

  // ── Item gone entirely: recreated with its id ──
  await prisma.menuItem.delete({ where: { id: demo.b.id } });
  const third = await applyRestore(prisma, baseline, { reason: "Recreate check", actor: ACTOR, environment: "TESTING" });
  await check(t, third.summary.itemsRecreated === 1 && (await prisma.menuItem.findUnique({ where: { id: demo.b.id } }))?.name === `Cake bl-demo`, "an item that no longer exists is recreated with its original id", third.summary);

  // ── Command line ──
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "demo-baseline-"));
  trackCleanup(async () => fs.rmSync(work, { recursive: true, force: true }));
  const keep = ["PATH", "Path", "SystemRoot", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOME"];
  const env = Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  const cli = (...a) => spawnSync(process.execPath, [path.join(SERVER_DIR, "scripts/demo-baseline.js"), ...a], { cwd: work, env, encoding: "utf8", timeout: 60_000 });
  let r = cli("export", "--target", "production", "--out", path.join(work, "x.json"));
  await check(t, r.status === 1 && /production-approved/.test(r.stderr) && !fs.existsSync(path.join(work, "x.json")), "CLI: Production is refused without --production-approved", r.stderr);
  r = cli("export", "--database", "neondb", "--out", path.join(work, "x.json"));
  await check(t, r.status === 1 && !fs.existsSync(path.join(work, "x.json")), "CLI: a non-test database name is refused", r.stderr);
  const file = path.join(work, "baseline.json");
  r = cli("export", "--database", db, "--out", file);
  await check(t, r.status === 0 && fs.existsSync(file) && /Database: local test \(loopback\)/.test(r.stdout), "CLI: export from the throwaway test database", r.stdout + r.stderr);
  await check(t, !/postgres(ql)?:\/\/|password/i.test(r.stdout + r.stderr), "CLI: no credentials printed");
  r = cli("restore", "--file", file, "--database", db);
  await check(t, r.status === 0 && /DRY RUN/.test(r.stdout) && /nothing to change/i.test(r.stdout), "CLI: restore without --apply is a dry run (and nothing to change now)", r.stdout + r.stderr);
  await check(t, /Connection: read-only/.test(cli("export", "--database", db, "--out", path.join(work, "ro.json")).stdout), "CLI: export connects read-only (default_transaction_read_only=on)");

  // Export before demo.account_ids is set: accounts named explicitly, each must qualify.
  await prisma.platformSetting.update({ where: { key: "demo.account_ids" }, data: { value: [] } });
  const named = path.join(work, "named.json");
  r = cli("export", "--database", db, "--accounts", String(demo.owner.id), "--expect", "1", "--out", named);
  await check(t, r.status === 0 && fs.existsSync(named), "CLI: export with --accounts works without the setting", r.stdout + r.stderr);
  r = cli("export", "--database", db, "--accounts", `${demo.owner.id},${real.owner.id}`, "--out", path.join(work, "mixed.json"));
  await check(t, r.status === 1 && /not every named account is a demo vendor/.test(r.stderr) && !fs.existsSync(path.join(work, "mixed.json")), "CLI: a genuine account among --accounts refuses the whole export", r.stderr);
  r = cli("export", "--database", db, "--accounts", String(demo.owner.id), "--expect", "2", "--out", path.join(work, "count.json"));
  await check(t, r.status === 1 && /Expected 2/.test(r.stderr), "CLI: --expect refuses a different number of accounts", r.stderr);
  await prisma.platformSetting.update({ where: { key: "demo.account_ids" }, data: { value: [demo.owner.id] } });

  // Integrity check (no database).
  r = cli("verify", "--file", named, "--expect", "1");
  await check(t, r.status === 0 && /^OK: /m.test(r.stdout) && !/Database:/.test(r.stdout), "CLI: verify accepts an untouched file without connecting to any database", r.stdout + r.stderr);
  const bad = JSON.parse(fs.readFileSync(named, "utf8"));
  bad.shops[0].phone = "0788000111";
  fs.writeFileSync(path.join(work, "bad.json"), JSON.stringify(bad));
  r = cli("verify", "--file", path.join(work, "bad.json"));
  await check(t, r.status === 1 && /checksum/.test(r.stderr), "CLI: verify detects a changed file", r.stderr);
  r = cli("verify", "--file", named, "--expect", "50");
  await check(t, r.status === 1 && /Expected 50/.test(r.stderr), "CLI: verify checks the expected count", r.stderr);
});
