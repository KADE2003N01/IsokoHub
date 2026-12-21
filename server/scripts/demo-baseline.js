/**
 * IsokoHub demo marketplace baseline (src/utils/demoBaseline.js, scripts/demo/baselineStore.js).
 *
 *   node scripts/demo-baseline.js export  --out <file.json> [--accounts 659-708] [--expect 50] [--force]
 *   node scripts/demo-baseline.js verify  --file <file.json> [--expect 50]   (integrity only; no database)
 *   node scripts/demo-baseline.js plan    --file <file.json>                (dry run: shows every change)
 *   node scripts/demo-baseline.js restore --file <file.json>                (dry run, same as plan)
 *   node scripts/demo-baseline.js restore --file <file.json> --apply --reason "<why>"
 *
 * Database target (nothing else is ever used):
 *   default            server/.env.local-test (loopback, isokohub_local_test*), or --database
 *                      <isokohub_local_test*|platform_test_*> on that same loopback server.
 *   --target production --production-approved
 *                      server/.env's DATABASE_URL. Only with the Owner's explicit approval for
 *                      that run. Export is always a READ ONLY transaction.
 * The live connection must report the expected database name before anything runs. Only the
 * host kind and database name are printed, never credentials.
 *
 * The baseline file holds demo data only: no password hashes, tokens, sessions or secrets. Keep
 * it out of the repository and away from .env files.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { exportBaseline, planFromDatabase, applyRestore } from "./demo/baselineStore.js";
import { checkBaseline } from "../src/utils/demoBaseline.js";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) out._.push(a);
    else if (["--force", "--apply", "--production-approved"].includes(a)) out[a.slice(2)] = true;
    else out[a.slice(2)] = argv[++i];
  }
  return out;
}

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

/** { url, label, environment, expectedDb } for the chosen target, or exits. */
function chooseTarget(opt) {
  if (opt.target === "production") {
    if (!opt["production-approved"]) fail("Production needs --production-approved (only with the Owner's explicit approval for this run). Nothing was run.");
    const file = path.join(serverDir, ".env");
    if (!fs.existsSync(file)) fail("server/.env is missing. Nothing was run.");
    const raw = dotenv.parse(fs.readFileSync(file)).DATABASE_URL;
    let url;
    try { url = new URL(raw); } catch { fail("DATABASE_URL in server/.env is missing or invalid. Nothing was run."); }
    if (LOOPBACK.has(url.hostname)) fail("--target production points at a loopback database. Nothing was run.");
    const db = decodeURIComponent(url.pathname.slice(1));
    return { url: url.toString(), label: `PRODUCTION (remote) / ${db}`, environment: "PRODUCTION", expectedDb: db };
  }
  if (opt.target && opt.target !== "local-test") fail(`Unknown --target ${opt.target}. Nothing was run.`);
  const file = path.join(serverDir, ".env.local-test");
  if (!fs.existsSync(file)) fail("server/.env.local-test is missing. Nothing was run.");
  let url;
  try { url = new URL(dotenv.parse(fs.readFileSync(file)).DATABASE_URL); } catch { fail("DATABASE_URL in .env.local-test is missing or invalid. Nothing was run."); }
  if (!LOOPBACK.has(url.hostname)) fail("The local test target must be a loopback database. Nothing was run.");
  if (opt.database) {
    if (!/^(isokohub_local_test[a-z0-9_]*|platform_test_[a-z0-9_]+)$/.test(opt.database)) fail("--database must name an isokohub_local_test* or platform_test_* database. Nothing was run.");
    url.pathname = `/${opt.database}`;
  }
  const db = decodeURIComponent(url.pathname.slice(1));
  if (!/^(isokohub_local_test[a-z0-9_]*|platform_test_[a-z0-9_]+)$/.test(db)) fail("The local test target must name an isokohub_local_test* or platform_test_* database. Nothing was run.");
  return { url: url.toString(), label: `local test (loopback) / ${db}`, environment: "TESTING", expectedDb: db };
}

const short = (v) => {
  const s = v === null || v === undefined ? "∅" : JSON.stringify(v);
  return s.length > 70 ? `${s.slice(0, 67)}…` : s;
};

function printPlan(plan) {
  if (plan.refused) {
    console.log("REFUSED. Nothing would be changed:");
    for (const r of plan.refused) console.log(`  - ${r}`);
    return;
  }
  const s = plan.summary;
  console.log(`Demo shops in the baseline: ${s.shops}`);
  console.log(`Changes: ${s.total} (accounts ${s.accountsChanged}, shops ${s.shopsChanged}, items ${s.itemsChanged}, items recreated ${s.itemsRecreated}, added items archived ${s.addedItemsArchived})`);
  for (const c of plan.changes) {
    const where = c.kind.startsWith("item") ? `item #${c.id} (shop #${c.shopId})` : `${c.kind.split(".")[0]} #${c.id}`;
    if (c.kind === "item.recreate") console.log(`  + ${where}: recreated as in the baseline`);
    else for (const [f, v] of Object.entries(c.fields)) console.log(`  ~ ${where} ${f}: ${short(v.from)} → ${short(v.to)}`);
  }
  if (plan.newImages.length) {
    console.log(`Images uploaded during demonstrations (kept in storage, not deleted; review them): ${plan.newImages.length}`);
    for (const i of plan.newImages) console.log(`  · ${i.where} ${i.field}: ${i.url}${i.fileId ? ` (file ${i.fileId})` : ""}`);
  }
  if (!s.total) console.log("Already matches the baseline: nothing to change.");
}

/** "659-708" or "659,660 661" → sorted unique ids. */
function idList(raw) {
  const ids = [];
  for (const part of String(raw || "").split(/[\s,;]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) fail(`--accounts: "${part}" is not an id or a range.`);
    const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])];
    if (b < a || b - a > 1000) fail(`--accounts: bad range "${part}".`);
    for (let i = a; i <= b; i++) ids.push(i);
  }
  return [...new Set(ids)].sort((x, y) => x - y);
}

/** Integrity check of a baseline file (no database): format, checksum, forbidden fields, counts. */
function verifyFile(opt) {
  if (!opt.file) fail("Give --file <baseline.json>.");
  const raw = fs.readFileSync(path.resolve(opt.file), "utf8");
  if (/postgres(ql)?:\/\/|password_hash|token_hash|totp_secret|"token_version"|DATABASE_URL|DIRECT_URL/i.test(raw)) fail("The file holds a connection string, secret or credential field. Do not use or share it.");
  const b = checkBaseline(JSON.parse(raw));
  const items = b.shops.reduce((n, s) => n + s.items.length, 0);
  const withImages = b.shops.reduce((n, s) => n + s.items.filter((i) => i.image_url).length, 0);
  const owners = new Set(b.shops.map((s) => s.user_id));
  if (b.accounts.some((a) => !owners.has(a.id))) fail("An account in the file has no shop in the file.");
  if (opt.expect != null && (b.accounts.length !== Number(opt.expect) || b.shops.length !== Number(opt.expect))) fail(`Expected ${opt.expect} accounts and shops, found ${b.accounts.length} and ${b.shops.length}.`);
  console.log(`OK: ${BASELINE_LABEL(b)} — ${b.accounts.length} accounts (ids ${b.accountIds[0]}–${b.accountIds.at(-1)}), ${b.shops.length} shops (ids ${Math.min(...b.shops.map((s) => s.id))}–${Math.max(...b.shops.map((s) => s.id))}), ${items} items (${withImages} with images), checksum ${b.checksum}`);
}
const BASELINE_LABEL = (b) => `${b.format}, exported ${b.exportedAt} from ${b.database?.environment || "?"} / ${b.database?.name || "?"}`;

/** Export only: the whole session is read-only (default_transaction_read_only=on). */
function readOnlyUrl(raw) {
  const u = new URL(raw);
  const existing = (u.searchParams.get("options") || "").replace(/-c default_transaction_read_only=\S+/g, "").trim();
  u.searchParams.set("options", `${existing} -c default_transaction_read_only=on`.trim());
  return u.toString();
}

async function main() {
  const opt = args(process.argv.slice(2));
  const command = opt._[0];
  if (!["export", "verify", "plan", "restore"].includes(command)) fail("Use: export --out <file> | verify --file <file> | plan --file <file> | restore --file <file> [--apply --reason <why>]");
  if (command === "verify") return verifyFile(opt);
  const target = chooseTarget(opt);
  console.log(`Database: ${target.label}`);

  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient({ datasourceUrl: command === "export" ? readOnlyUrl(target.url) : target.url, log: [] });
  try {
    const [{ name, ro }] = await db.$queryRawUnsafe("SELECT current_database() AS name, current_setting('default_transaction_read_only') AS ro");
    if (name !== target.expectedDb) fail(`Connected to "${name}", expected "${target.expectedDb}". Nothing was run.`);
    if (command === "export") {
      if (ro !== "on") fail("The export connection is not read-only. Nothing was exported.");
      console.log("Connection: read-only (default_transaction_read_only=on; export runs in a READ ONLY transaction)");
    }

    if (command === "export") {
      if (!opt.out) fail("Give --out <file.json>.");
      const out = path.resolve(opt.out);
      if (fs.existsSync(out) && !opt.force) fail(`${out} exists. Use --force to replace it.`);
      if (path.resolve(out).startsWith(path.resolve(serverDir, "..")) && !opt.force) fail("Keep baseline files outside the repository (or pass --force on purpose).");
      // Read only, whatever the target.
      const baseline = await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        return exportBaseline(tx, { database: { name, environment: target.environment }, accountIds: opt.accounts ? idList(opt.accounts) : null, expect: opt.expect != null ? Number(opt.expect) : null });
      });
      fs.writeFileSync(out, `${JSON.stringify(baseline, null, 2)}\n`, { mode: 0o600 });
      const items = baseline.shops.reduce((n, s) => n + s.items.length, 0);
      console.log(`Exported ${baseline.accounts.length} demo accounts, ${baseline.shops.length} shops, ${items} items → ${out}`);
      console.log(`Checksum: ${baseline.checksum}`);
      return;
    }

    if (!opt.file) fail("Give --file <baseline.json>.");
    const baseline = JSON.parse(fs.readFileSync(path.resolve(opt.file), "utf8"));
    if (command === "plan" || !opt.apply) {
      console.log("DRY RUN: nothing is changed.");
      printPlan(await planFromDatabase(db, baseline));
      return;
    }
    const plan = await applyRestore(db, baseline, { reason: opt.reason, actor: { id: null, role: "SYSTEM_TERMINAL", label: "terminal: demo-baseline" }, environment: target.environment });
    if (plan.refused) {
      printPlan(plan);
      process.exitCode = 1;
      return;
    }
    console.log("APPLIED (one transaction, audited as demo.baseline_restored):");
    printPlan(plan);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => fail(String(e?.message || e).split("\n")[0].replace(/postgres(ql)?:\/\/\S+/gi, "[database-url]")));
