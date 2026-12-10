// Migrations 5–11 on two throwaway databases (on the test branch's server):
//   1. populated: migrations 0–4 + realistic data (like the shared database), then 5..11
//      → every existing row is unchanged, legacy vendors are APPROVED/LEGACY and NOT verified,
//        existing admins keep status and permissions, audit protections hold.
//   2. fresh: every migration at once → no drift against prisma/schema.prisma.
import { test, after } from "node:test";
import { check, prepareMigrationDatabase, cleanup } from "./harness.js";
import { sideDatabase, allMigrations } from "./sideDb.js";

const populated = sideDatabase("pm");
const empty = sideDatabase("pe");
after(async () => {
  await populated.drop();
  await empty.drop();
  await cleanup();
});

// Checksums over the columns that existed before migration 5 (row by row).
const CHECKS = {
  User: `md5(string_agg(concat_ws('|', id, name, email, role, coalesce(phone,''), token_version, coalesce(suspended_at::text,''), coalesce(totp_enabled_at::text,'')), ',' ORDER BY id))`,
  Vendor: `md5(string_agg(concat_ws('|', id, user_id, shop_name, location, phone, is_open, rating_avg, rating_count), ',' ORDER BY id))`,
  MenuItem: `md5(string_agg(concat_ws('|', id, vendor_id, name, price, coalesce(category,''), is_available, is_archived), ',' ORDER BY id))`,
  Order: `md5(string_agg(concat_ws('|', id, code, customer_id, vendor_id, status, total_amount, payment_status, payment_method), ',' ORDER BY id))`,
  Review: `md5(string_agg(concat_ws('|', id, order_id, user_id, vendor_id, rating, coalesce(comment,'')), ',' ORDER BY id))`,
  Promo: `md5(string_agg(concat_ws('|', id, vendor_id, code, percent_off, used_count), ',' ORDER BY id))`,
  PlatformAdmin: `md5(string_agg(concat_ws('|', user_id, status, array_to_string(permissions, ','), coalesce(appointed_by_id::text,'')), ',' ORDER BY user_id))`,
  AuditLog: `md5(string_agg(concat_ws('|', id, actor_role, action, coalesce(target_id,'')), ',' ORDER BY id))`,
};
async function snapshot(db) {
  const out = {};
  for (const [table, expr] of Object.entries(CHECKS)) {
    const [r] = await db.query(`SELECT count(*)::int n, ${expr} h FROM "${table}"`);
    out[table] = r;
  }
  return out;
}

const SAMPLE = `
INSERT INTO "User" (name, email, role, password_hash, email_verified_at, phone)
  SELECT 'Customer ' || g, 'c' || g || '@example.test', 'CUSTOMER', 'x', now(), '0780000' || lpad(g::text, 3, '0') FROM generate_series(1, 30) g;
INSERT INTO "User" (name, email, role, password_hash, email_verified_at)
  SELECT 'Vendor ' || g, 'v' || g || '@example.test', 'VENDOR', 'x', now() FROM generate_series(1, 6) g;
INSERT INTO "User" (name, email, role, password_hash, email_verified_at) VALUES
  ('Owner', 'owner@example.test', 'PLATFORM_OWNER', 'x', now()),
  ('Admin One', 'a1@example.test', 'PLATFORM_ADMIN', 'x', now()),
  ('Admin Two', 'a2@example.test', 'PLATFORM_ADMIN', 'x', now());
INSERT INTO "PlatformAdmin" (user_id, permissions, status, appointed_by_id, updated_at)
  SELECT id, ARRAY['customers.view','orders.view'], (CASE WHEN email = 'a2@example.test' THEN 'SUSPENDED' ELSE 'ACTIVE' END)::"PlatformAdminStatus",
         (SELECT id FROM "User" WHERE role = 'PLATFORM_OWNER'), now()
  FROM "User" WHERE role = 'PLATFORM_ADMIN';
INSERT INTO "Vendor" (user_id, shop_name, location, phone, is_open)
  SELECT id, 'Shop of ' || name, 'Campus', '0780000000', (id % 2 = 0) FROM "User" WHERE role = 'VENDOR';
INSERT INTO "MenuItem" (vendor_id, name, price, category)
  SELECT v.id, 'Item ' || g, 500 + g * 100, (ARRAY['Breakfast','Lunch','Drinks','Snacks',NULL])[1 + (g % 5)] FROM "Vendor" v, generate_series(1, 5) g;
INSERT INTO "Order" (code, customer_id, vendor_id, status, pickup_time, subtotal, total_amount, payment_method, payment_status, updated_at)
  SELECT 'ORD' || g, (SELECT id FROM "User" WHERE role = 'CUSTOMER' ORDER BY id OFFSET (g % 30) LIMIT 1),
         (SELECT id FROM "Vendor" ORDER BY id OFFSET (g % 6) LIMIT 1),
         (ARRAY['SUBMITTED','COMPLETED','CANCELLED','COMPLETED'])[1 + (g % 4)]::"OrderStatus", now(), 1500, 1500,
         (ARRAY['CASH','MOMO','AIRTEL'])[1 + (g % 3)]::"PaymentMethod", (ARRAY['PENDING','PAID','REFUNDED','PAID'])[1 + (g % 4)]::"PaymentStatus", now()
  FROM generate_series(1, 60) g;
INSERT INTO "OrderItem" (order_id, menu_item_id, quantity, unit_price, subtotal)
  SELECT o.id, (SELECT id FROM "MenuItem" WHERE vendor_id = o.vendor_id ORDER BY id LIMIT 1), 1, 1500, 1500 FROM "Order" o;
INSERT INTO "Review" (order_id, user_id, vendor_id, rating, comment)
  SELECT id, customer_id, vendor_id, 1 + (id % 5), 'Fine' FROM "Order" WHERE status = 'COMPLETED';
INSERT INTO "Promo" (vendor_id, code, percent_off) SELECT id, 'SAVE10', 10 FROM "Vendor";
INSERT INTO "AuditLog" (actor_role, action) VALUES ('SYSTEM', 'owner.bootstrap');
`;

test("migrations 5–11 on a populated database preserve every existing row", async (t) => {
  await prepareMigrationDatabase();
  const at4 = allMigrations().find((m) => m.startsWith("4_"));
  await populated.create();
  const d4 = populated.deploy(at4);
  await check(t, d4.status === 0, `throwaway database ${populated.name}: migrations 0–4 applied`, d4.stderr?.slice(-400));
  for (const stmt of SAMPLE.split(";").map((s) => s.trim()).filter(Boolean)) await populated.exec(stmt);
  const before = await snapshot(populated);
  await check(t, before.User.n === 39 && before.Vendor.n === 6 && before.Order.n === 60 && before.Review.n > 0, "realistic data inserted (users, shops, menus, orders, reviews, promos, admins, audit)", before);

  const d = populated.deploy();
  await check(t, d.status === 0 && /successfully applied/i.test(d.stdout), "migrate deploy applies 5..11 without errors", d.stdout.slice(-600) + d.stderr.slice(-400));
  const applied = (await populated.query(`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`)).map((r) => r.migration_name);
  await check(t, JSON.stringify(applied) === JSON.stringify(allMigrations()), "migration history lists every local migration, in order", applied);

  const afterSnap = await snapshot(populated);
  for (const table of Object.keys(CHECKS)) {
    await check(t, afterSnap[table].n === before[table].n && afterSnap[table].h === before[table].h, `${table}: same rows, same values (${before[table].n} rows)`, { before: before[table], after: afterSnap[table] });
  }

  const vendors = await populated.query(`SELECT approval_status::text s, approval_basis::text b, identity_verified_at, ownership_verified_at, reviewed_at, suspended_at FROM "Vendor"`);
  await check(t, vendors.every((v) => v.s === "APPROVED" && v.b === "LEGACY"), "every existing shop: APPROVED with basis LEGACY (keeps operating)");
  await check(t, vendors.every((v) => !v.identity_verified_at && !v.ownership_verified_at && !v.reviewed_at && !v.suspended_at), "…and NOT marked identity- or ownership-verified, reviewed or suspended");

  const admins = await populated.query(`SELECT status::text s, permissions, appointment_source::text src, activated_at, created_at, linked_user_id FROM "PlatformAdmin" ORDER BY user_id`);
  await check(t, admins.map((a) => a.s).join() === "ACTIVE,SUSPENDED" && admins.every((a) => a.permissions.join() === "customers.view,orders.view"), "existing administrators keep status and permissions (now their individual grants)", admins);
  await check(t, admins.every((a) => a.src === "LEGACY_CLI" && +a.activated_at === +a.created_at && a.linked_user_id === null), "…appointment_source LEGACY_CLI, activated at appointment time, no link");

  const resp = await populated.query(`SELECT key, permissions FROM "Responsibility" ORDER BY key`);
  const { PERMISSIONS, OWNER_ONLY } = await import("../../src/platform/permissions.js");
  await check(t, resp.length === 7 && resp.every((r) => r.permissions.length && r.permissions.every((p) => PERMISSIONS[p] && !OWNER_ONLY.includes(p))), "7 responsibility presets, only known and assignable permissions", resp.map((r) => r.key));

  const cats = await populated.query(`SELECT name, slug FROM "Category" ORDER BY name`);
  await check(t, cats.map((c) => c.name).join() === "Breakfast,Drinks,Lunch,Snacks" && cats.every((c) => /^[a-z0-9-]+$/.test(c.slug)), "categories filled from menus already in use (MenuItem unchanged)", cats);

  // User Reference numbers (migration h): every existing account backfilled, unique, 8 digits.
  const refs = await populated.query(`SELECT id, user_ref FROM "User" ORDER BY id`);
  await check(t, refs.length === 39 && refs.every((r) => /^[1-9][0-9]{7}$/.test(r.user_ref)), "every existing account got an eight-digit User Reference", refs.slice(0, 3));
  await check(t, new Set(refs.map((r) => r.user_ref)).size === refs.length, "…all different (one scope for customers, vendors, admins and the owner)");
  const steps = refs.slice(1).map((r, i) => Number(r.user_ref) - Number(refs[i].user_ref));
  await check(t, !steps.every((s) => s === steps[0]), "…not a sequence (no fixed step between consecutive accounts)", steps.slice(0, 5));
  await populated.exec(`INSERT INTO "User" (name, email, role) SELECT 'Burst ' || g, 'burst' || g || '@example.test', 'CUSTOMER' FROM generate_series(1, 40) g`);
  await Promise.all(Array.from({ length: 25 }, (_, i) => populated.exec(`INSERT INTO "User" (name, email, role) VALUES ('Parallel ${i}', 'parallel${i}@example.test', 'CUSTOMER')`)));
  const fresh = await populated.query(`SELECT user_ref FROM "User" WHERE email LIKE 'burst%' OR email LIKE 'parallel%'`);
  const allRefs = await populated.query(`SELECT count(*)::int n, count(DISTINCT user_ref)::int d FROM "User"`);
  await check(t, fresh.length === 65 && fresh.every((r) => /^[1-9][0-9]{7}$/.test(r.user_ref)) && allRefs[0].n === allRefs[0].d, "new accounts (one multi-row insert and 25 parallel inserts) get valid, unique references automatically", allRefs[0]);
  const [first] = refs;
  const changed = await populated.exec(`UPDATE "User" SET user_ref = '12345678' WHERE id = ${first.id}`).then(() => "accepted", (e) => String(e.message));
  await check(t, /cannot be changed/i.test(changed), "changing a reference is refused (trigger)", changed);
  const [still] = await populated.query(`SELECT user_ref FROM "User" WHERE id = ${first.id}`);
  await check(t, still.user_ref === first.user_ref, "…and the stored reference is unchanged");
  const other = await populated.exec(`UPDATE "User" SET name = 'Renamed' WHERE id = ${first.id}`).then(() => "accepted", (e) => String(e.message));
  await check(t, other === "accepted", "other profile edits still work", other);
  const dup = await populated.exec(`INSERT INTO "User" (name, email, role, user_ref) VALUES ('Dup', 'dup@example.test', 'CUSTOMER', '${refs[1].user_ref}')`).then(() => "accepted", (e) => String(e.message));
  await check(t, /User_user_ref_key|unique|23505/i.test(dup), "a duplicate reference is refused (unique index)", dup);
  for (const bad of ["01234567", "1234567", "123456789", "1234567a"]) {
    const r = await populated.exec(`INSERT INTO "User" (name, email, role, user_ref) VALUES ('Bad', 'bad${bad}@example.test', 'CUSTOMER', '${bad}')`).then(() => "accepted", (e) => String(e.message));
    await check(t, /User_user_ref_format|check/i.test(r), `a malformed reference "${bad}" is refused (check constraint)`, r);
  }

  // New rows after the migration: new shops start PENDING.
  await populated.exec(`INSERT INTO "User" (name, email, role) VALUES ('New Vendor', 'new.vendor@example.test', 'VENDOR')`);
  await populated.exec(`INSERT INTO "Vendor" (user_id, shop_name, location, phone) SELECT id, 'New Shop', 'Campus', '0780000000' FROM "User" WHERE email = 'new.vendor@example.test'`);
  const [nv] = await populated.query(`SELECT approval_status::text s, approval_basis FROM "Vendor" WHERE shop_name = 'New Shop'`);
  await check(t, nv.s === "PENDING" && nv.approval_basis === null, "a shop created after the migration starts PENDING (no basis)");

  // One live administrator per marketplace account.
  const [{ id: cust }] = await populated.query(`SELECT id FROM "User" WHERE email = 'c1@example.test'`);
  await populated.exec(`UPDATE "PlatformAdmin" SET linked_user_id = ${cust} WHERE user_id = (SELECT id FROM "User" WHERE email = 'a1@example.test')`);
  const second = await populated.exec(`UPDATE "PlatformAdmin" SET linked_user_id = ${cust} WHERE user_id = (SELECT id FROM "User" WHERE email = 'a2@example.test')`).then(() => "accepted", (e) => String(e.message));
  await check(t, /23505|already exists|PlatformAdmin_one_live_link/i.test(second), "a second live administrator linked to the same account is refused (partial unique index)", second);
  await populated.exec(`UPDATE "PlatformAdmin" SET status = 'REVOKED' WHERE user_id = (SELECT id FROM "User" WHERE email = 'a1@example.test')`);
  const third = await populated.exec(`UPDATE "PlatformAdmin" SET linked_user_id = ${cust} WHERE user_id = (SELECT id FROM "User" WHERE email = 'a2@example.test')`).then(() => "accepted", (e) => String(e.message));
  await check(t, third === "accepted", "…allowed again once the earlier appointment is revoked (fresh appointment)", third);

  // Audit protections still in force after the later migrations.
  const triggers = (await populated.query(`SELECT tgname FROM pg_trigger WHERE tgrelid = '"AuditLog"'::regclass AND NOT tgisinternal AND tgenabled <> 'D' ORDER BY tgname`)).map((r) => r.tgname);
  await check(t, triggers.join() === "AuditLog_append_only,AuditLog_no_truncate", "both audit triggers present and enabled", triggers);
  for (const [label, sql] of [
    ["UPDATE", `UPDATE "AuditLog" SET action = 'x'`],
    ["DELETE", `DELETE FROM "AuditLog"`],
    ["TRUNCATE", `TRUNCATE "AuditLog"`],
  ]) {
    const r = await populated.exec(sql).then(() => "accepted", (e) => String(e.message));
    await check(t, /append-only/i.test(r), `audit ${label} still refused`, r);
  }
  const drift = populated.drift();
  await check(t, drift.status === 0 && drift.sql === "", "no drift: the database matches prisma/schema.prisma", drift.sql.slice(0, 600) + drift.stderr.slice(-300));
});

test("all migrations on a fresh database", async (t) => {
  await empty.create();
  const d = empty.deploy();
  await check(t, d.status === 0, `throwaway database ${empty.name}: every migration applied`, d.stderr?.slice(-400));
  const drift = empty.drift();
  await check(t, drift.status === 0 && drift.sql === "", "no drift against prisma/schema.prisma", drift.sql.slice(0, 600) + drift.stderr.slice(-300));
  const [{ n }] = await empty.query(`SELECT count(*)::int n FROM "Responsibility"`);
  await check(t, n === 7, "responsibility presets present on a fresh database");
  const again = empty.deploy();
  await check(t, again.status === 0 && /No pending migrations/i.test(again.stdout), "running deploy again changes nothing", again.stdout.slice(-300));
});
