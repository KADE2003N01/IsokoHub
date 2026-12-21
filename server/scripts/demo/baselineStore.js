// Reads and restores the IsokoHub demo baseline (src/utils/demoBaseline.js) with a Prisma
// client it is GIVEN: it never opens a connection of its own and never reads server/.env.
// scripts/demo-baseline.js chooses and checks the database; the tests pass the test database.
import { buildBaseline, checkBaseline, planRestore, ACCOUNT_FIELDS, SHOP_FIELDS, ITEM_FIELDS, BASELINE_FORMAT } from "../../src/utils/demoBaseline.js";
import { parseIdList, DEMO_EMAIL_DOMAIN } from "../../src/utils/demoRules.js";

const sel = (fields) => Object.fromEntries(fields.map((f) => [f, true]));

/** The demo account ids as stored now. Refuses (throws) when the setting is missing or malformed. */
export async function demoAccountIdsNow(db) {
  const row = await db.platformSetting.findUnique({ where: { key: "demo.account_ids" } });
  if (!row) throw new Error("demo.account_ids is not set on this database: no account is positively identified as demo.");
  const { ids, error } = parseIdList(row.value, 500);
  if (error || !Array.isArray(row.value)) throw new Error("demo.account_ids is not a list of account ids. Refusing.");
  const qualified = await db.user.findMany({
    where: { id: { in: ids }, role: { in: ["VENDOR", "CUSTOMER"] }, email: { endsWith: DEMO_EMAIL_DOMAIN, mode: "insensitive" } },
    select: { id: true },
  });
  return { listed: ids, demo: new Set(qualified.map((u) => u.id)) };
}

async function readState(db, accountIds, extraItemIds = []) {
  const accounts = await db.user.findMany({ where: { id: { in: accountIds } }, select: { id: true, email: true, ...sel(ACCOUNT_FIELDS) } });
  const shops = await db.vendor.findMany({ where: { user_id: { in: accountIds } }, select: { id: true, user_id: true, ...sel(SHOP_FIELDS) } });
  const shopIds = shops.map((s) => s.id);
  const items = await db.menuItem.findMany({
    where: { OR: [{ vendor_id: { in: shopIds } }, ...(extraItemIds.length ? [{ id: { in: extraItemIds } }] : [])] },
    select: { id: true, vendor_id: true, ...sel(ITEM_FIELDS) },
  });
  return { accounts, shops, items };
}

/**
 * The accounts named explicitly (export before demo.account_ids is set). Every id must qualify:
 * an existing VENDOR account with an @example.com email and a shop. One that doesn't → refused.
 */
export async function namedDemoAccounts(db, ids) {
  const rows = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, role: true, email: true, vendor: { select: { id: true } } } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const problems = [];
  for (const id of ids) {
    const u = byId.get(id);
    if (!u) problems.push(`#${id}: no such account`);
    else if (u.role !== "VENDOR") problems.push(`#${id}: not a vendor account`);
    else if (!String(u.email || "").toLowerCase().endsWith(DEMO_EMAIL_DOMAIN)) problems.push(`#${id}: not an ${DEMO_EMAIL_DOMAIN} account`);
    else if (!u.vendor) problems.push(`#${id}: has no shop`);
  }
  if (problems.length) throw new Error(`Refused: not every named account is a demo vendor (${problems.slice(0, 10).join("; ")}${problems.length > 10 ? "; …" : ""}).`);
  return new Set(ids);
}

/**
 * Builds the baseline of every demo account and its shop. No password hashes, tokens or sessions.
 * `accountIds`: name the accounts explicitly (each must qualify); otherwise demo.account_ids is used.
 * `expect`: the exact number of accounts there must be (refused otherwise).
 */
export async function exportBaseline(db, { database = null, accountIds = null, expect = null } = {}) {
  const demo = accountIds ? await namedDemoAccounts(db, accountIds) : (await demoAccountIdsNow(db)).demo;
  if (!demo.size) throw new Error("No account is positively identified as demo (demo.account_ids AND @example.com). Nothing to export.");
  if (expect != null && demo.size !== expect) throw new Error(`Expected ${expect} demo accounts, found ${demo.size}. Nothing exported.`);
  const ids = [...demo];
  const { accounts, shops, items } = await readState(db, ids);
  const byShop = new Map(shops.map((s) => [s.id, { ...s, items: [] }]));
  for (const i of items) byShop.get(i.vendor_id)?.items.push(i);
  return buildBaseline({ accountIds: ids, accounts, shops: [...byShop.values()], database });
}

async function currentFor(db, baseline) {
  const { demo } = await demoAccountIdsNow(db);
  const accountIds = baseline.accounts.map((a) => a.id);
  const itemIds = baseline.shops.flatMap((s) => s.items.map((i) => i.id));
  const { accounts, shops, items } = await readState(db, accountIds, itemIds);
  // Shops by id too (a baseline shop that moved to another owner must be seen, then refused).
  const byId = await db.vendor.findMany({ where: { id: { in: baseline.shops.map((s) => s.id) } }, select: { id: true, user_id: true, ...sel(SHOP_FIELDS) } });
  return {
    demoAccountIds: demo,
    accounts: new Map(accounts.map((a) => [a.id, a])),
    shops: new Map([...shops, ...byId].map((s) => [s.id, s])),
    items: new Map(items.map((i) => [i.id, i])),
  };
}

/** The plan only (dry run): nothing is written. */
export async function planFromDatabase(db, rawBaseline) {
  const baseline = checkBaseline(rawBaseline);
  return planRestore(baseline, await currentFor(db, baseline));
}

const toData = (fields) => Object.fromEntries(Object.entries(fields).map(([f, v]) => [f, v.to]));

/**
 * Applies the plan in ONE transaction, planned again inside it on locked rows (so nothing can
 * change between the plan and the writes), with one audit record. Returns the applied plan.
 * `actor`: { id, role, label } for the audit log; `environment`: the audit environment label.
 */
export async function applyRestore(db, rawBaseline, { reason, actor, environment = "UNKNOWN" }) {
  const baseline = checkBaseline(rawBaseline);
  const why = String(reason || "").trim();
  if (why.length < 5) throw new Error("Give a reason (at least 5 characters). It is kept in the audit log.");
  return db.$transaction(
    async (tx) => {
      const shopIds = baseline.shops.map((s) => s.id);
      await tx.$queryRaw`SELECT id FROM "Vendor" WHERE id = ANY(${shopIds}::int[]) ORDER BY id FOR UPDATE`;
      const plan = planRestore(baseline, await currentFor(tx, baseline));
      if (plan.refused) return plan;
      const now = new Date();
      for (const c of plan.changes) {
        if (c.kind === "account.update") await tx.user.update({ where: { id: c.id }, data: toData(c.fields) });
        else if (c.kind === "shop.update") await tx.vendor.update({ where: { id: c.id }, data: { ...toData(c.fields), updated_at: now } });
        else if (c.kind === "item.update" || c.kind === "item.archive") await tx.menuItem.update({ where: { id: c.id }, data: { ...toData(c.fields), updated_at: now } });
        else if (c.kind === "item.recreate") await tx.menuItem.create({ data: { ...c.data, updated_at: now } });
      }
      await tx.auditLog.create({
        data: {
          actor_id: actor?.id ?? null,
          actor_label: actor?.label ?? "terminal: demo-baseline",
          actor_role: actor?.role ?? "SYSTEM_TERMINAL",
          action: "demo.baseline_restored",
          target_type: "DemoMarketplace",
          target_id: null,
          reason: why,
          details: {
            format: BASELINE_FORMAT,
            baselineChecksum: baseline.checksum,
            baselineExportedAt: baseline.exportedAt,
            summary: plan.summary,
            // Images uploaded during demonstrations: kept in storage, listed for review.
            newImages: plan.newImages.slice(0, 200),
          },
          environment,
        },
      });
      // Recreated items keep their original ids. Those ids were issued by the id sequence long
      // ago, so the sequence is already past them: no sequence change is needed.
      return plan;
    },
    { maxWait: 15000, timeout: 60000 },
  );
}
