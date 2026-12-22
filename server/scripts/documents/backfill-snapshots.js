// Order documents, Stage 1: give every order placed before snapshots existed an OrderSnapshot.
// docs/implementation/order-documents-stage1-plan.md §4.
//
//   node scripts/documents/backfill-snapshots.js --confirm-database=<name>            (dry run)
//   node scripts/documents/backfill-snapshots.js --confirm-database=<name> --apply    (writes)
//   optional: --report=<file.json>   writes the before/after verification as JSON
//
// - Refuses to run unless --confirm-database equals the database it is actually connected to.
//   Run it with a clean environment (see the plan): server/.env points at Production.
// - Dry run by default: counts only, writes nothing.
// - Idempotent: only orders WITHOUT a snapshot get one (source BACKFILL, captured now, from the
//   shop and product details as they are now; documents say they were recorded later).
// - Writes NO payment events: the payment times of earlier orders are unknown and stay unknown.
// - Never touches Order or OrderItem. It proves it: counts, sums and an md5 checksum of every
//   order's money and status columns (and of every order line) are computed before and after,
//   inside the same transaction, and any difference rolls everything back.
import { PrismaClient } from "@prisma/client";
import fs from "node:fs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, ...v] = a.replace(/^--/, "").split("=");
  return [k, v.length ? v.join("=") : true];
}));
const apply = args.apply === true;
const prisma = new PrismaClient();

const CHECKSUM_SQL = `
  SELECT
    (SELECT count(*)::int FROM "Order") AS orders,
    (SELECT coalesce(sum(subtotal), 0)::bigint FROM "Order") AS subtotal,
    (SELECT coalesce(sum(discount), 0)::bigint FROM "Order") AS discount,
    (SELECT coalesce(sum(total_amount), 0)::bigint FROM "Order") AS total,
    (SELECT md5(coalesce(string_agg(id || ':' || subtotal || ':' || discount || ':' || total_amount || ':' || payment_status || ':' || status, ',' ORDER BY id), '')) FROM "Order") AS orders_md5,
    (SELECT count(*)::int FROM "OrderItem") AS lines,
    (SELECT md5(coalesce(string_agg(id || ':' || order_id || ':' || menu_item_id || ':' || quantity || ':' || unit_price || ':' || subtotal, ',' ORDER BY id), '')) FROM "OrderItem") AS lines_md5`;

const BACKFILL_SQL = `
  INSERT INTO "OrderSnapshot" (order_id, source, captured_at, schema_version, shop_name, business_code, shop_location, shop_phone, lines)
  SELECT o.id, 'BACKFILL', (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'), 1, v.shop_name, 'SHOP-' || lpad(v.id::text, 6, '0'), v.location, v.phone,
         coalesce((SELECT jsonb_agg(jsonb_build_object('menu_item_id', m.id, 'name', m.name, 'category', m.category, 'kind', m.kind) ORDER BY oi.id)
                   FROM "OrderItem" oi JOIN "MenuItem" m ON m.id = oi.menu_item_id
                   WHERE oi.order_id = o.id), '[]'::jsonb)
  FROM "Order" o JOIN "Vendor" v ON v.id = o.vendor_id
  WHERE NOT EXISTS (SELECT 1 FROM "OrderSnapshot" s WHERE s.order_id = o.id)
  ON CONFLICT (order_id) DO NOTHING`;

const plain = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  const [{ db, host }] = await prisma.$queryRawUnsafe(`SELECT current_database() AS db, coalesce(inet_server_addr()::text, 'local socket') AS host`);
  console.log(`Database: ${db} on ${host}`);
  if (!args["confirm-database"] || args["confirm-database"] !== db) {
    console.error(`Refusing: pass --confirm-database=${db} to confirm this is the database you mean.`);
    process.exit(2);
  }
  const [{ ok }] = await prisma.$queryRawUnsafe(`SELECT to_regclass('public."OrderSnapshot"') IS NOT NULL AS ok`);
  if (!ok) {
    console.error("Refusing: OrderSnapshot doesn't exist here. Apply migration y_order_documents_foundation first.");
    process.exit(2);
  }

  const [missing] = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "Order" o WHERE NOT EXISTS (SELECT 1 FROM "OrderSnapshot" s WHERE s.order_id = o.id)`);
  const [paidWithoutTime] = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "Order" o WHERE o.payment_status <> 'PENDING' AND NOT EXISTS (SELECT 1 FROM "OrderPaymentEvent" e WHERE e.order_id = o.id)`);
  const before = plain((await prisma.$queryRawUnsafe(CHECKSUM_SQL))[0]);
  console.log(`Orders without a snapshot: ${missing.n}`);
  console.log(`Paid/refunded orders with no recorded payment time (left as unknown, no event written): ${paidWithoutTime.n}`);
  console.log("Before:", before);

  const report = { database: db, host, mode: apply ? "apply" : "dry-run", ranAt: new Date().toISOString(), ordersWithoutSnapshot: missing.n, paymentTimeUnknown: paidWithoutTime.n, before };
  if (!apply) {
    console.log("Dry run: nothing written. Add --apply to write the snapshots.");
  } else {
    const result = await prisma.$transaction(async (tx) => {
      const inserted = await tx.$executeRawUnsafe(BACKFILL_SQL);
      const after = plain((await tx.$queryRawUnsafe(CHECKSUM_SQL))[0]);
      if (!same(before, after)) throw new Error(`Financial verification FAILED (rolled back). Before ${JSON.stringify(before)} After ${JSON.stringify(after)}`);
      return { inserted, after };
    }, { timeout: 120_000, maxWait: 15_000 });
    console.log(`Snapshots written: ${result.inserted}`);
    console.log("After: ", result.after);
    console.log("Financial verification: IDENTICAL (orders, totals, statuses and lines unchanged).");
    Object.assign(report, { inserted: result.inserted, after: result.after, identical: true });
  }
  if (typeof args.report === "string") fs.writeFileSync(args.report, JSON.stringify(report, null, 2));
}

main()
  .catch((e) => {
    console.error(e.message || e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
