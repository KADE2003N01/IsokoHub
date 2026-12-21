// Demo marketplace (utils/demo.js) through the real routes on the throwaway database.
// A demo account is listed in the Owner setting `demo.account_ids` AND has an @example.com email.
// Checks: the public demo-shop list; genuine customers can't order from demo shops and demo
// customers can't order from genuine ones; demo accounts are read-only while demo edits are off,
// and even with edits on can't touch credentials, invitations, support, careers or a shop's
// public name/phone/location; a demo shop never sees a genuine customer's details; genuine
// accounts are unaffected; an unlisted @example.com account and a listed non-@example.com account
// are not demo. Run-scoped users only; the settings rows are put back as they were.
import { test, after } from "node:test";
import crypto from "node:crypto";
import { Api, prisma, check, prepareDatabase, makeUser, ordinaryToken, cleanup, trackCleanup, EXTERNAL_SERVICE_KEYS, TEST_RUN_ID } from "./harness.js";

const api = new Api();
after(() => cleanup(api));
const LEAK = /prisma|invalid `|constraint|foreign key|P20\d\d|\bat \w+ \(|postgres/i;
const KEYS = ["demo.account_ids", "demo.edits_enabled", "marketplace.ordering_enabled"];
const demoMail = (n) => `platformtest+${TEST_RUN_ID}-${n}@example.com`;

test("Demo marketplace: labels, ordering separation and demo-account limits", async (t) => {
  await check(t, EXTERNAL_SERVICE_KEYS.every((k) => process.env[k] === ""), "safety: every external-service credential is blank");
  const { db } = await prepareDatabase();
  await check(t, /^platform_test_/.test(db), `safety: throwaway database (${db})`);

  // Settings rows as they were, put back at the end (this database only).
  const before = await prisma.platformSetting.findMany({ where: { key: { in: KEYS } } });
  const vendorIds = [];
  trackCleanup(async (p) => {
    await p.order.deleteMany({ where: { vendor_id: { in: vendorIds } } });
    await p.platformSetting.deleteMany({ where: { key: { in: KEYS } } });
    for (const row of before) await p.platformSetting.create({ data: { key: row.key, value: row.value, updated_by_id: row.updated_by_id } });
  });
  const setSetting = (key, value) => prisma.platformSetting.upsert({ where: { key }, update: { value }, create: { key, value } });

  const shop = async (n, { email } = {}) => {
    const owner = await makeUser(n, { role: "VENDOR", ...(email ? { email } : {}) });
    const v = await prisma.vendor.create({
      data: { user_id: owner.id, shop_name: `Demo test ${n}`, location: "Kigali", phone: "0788000000", approval_status: "APPROVED", is_open: true, fixed_hours: false, prep_minutes: 10 },
    });
    vendorIds.push(v.id);
    const item = await prisma.menuItem.create({ data: { vendor_id: v.id, name: `Item ${n}`, price: 1000, is_available: true } });
    return { owner, v, item };
  };
  const demoShop = await shop("demo-vendor", { email: demoMail("demo-vendor") });
  const realShop = await shop("real-vendor");
  const unlistedExample = await shop("unlisted-example", { email: demoMail("unlisted-example") }); // @example.com, not listed
  const listedTest = await shop("listed-test"); // listed, but @example.test
  const demoCustomer = await makeUser("demo-customer", { email: demoMail("demo-customer") });
  const realCustomer = await makeUser("real-customer", { phone: "0788111222" });

  await setSetting("demo.account_ids", [demoShop.owner.id, demoCustomer.id, listedTest.owner.id]);
  await setSetting("demo.edits_enabled", false);
  await setSetting("marketplace.ordering_enabled", true);

  // A genuine customer's order that already sits on the demo shop (e.g. from before it was
  // marked demo), so the demo shop's order views can be checked for hidden details.
  const oldOrder = await prisma.order.create({
    data: {
      code: `CB-DEMO${TEST_RUN_ID}`.slice(0, 30), customer_id: realCustomer.id, vendor_id: demoShop.v.id, subtotal: 1000, total_amount: 1000,
      payment_phone: "0788111222", note: "Genuine note", delivery_address: "Genuine street 1", fulfilment: "PICKUP_SLOT", pickup_time: new Date(Date.now() + 3600_000),
    },
  });
  await api.start();

  const answers = [];
  const call = async (method, route, opts) => { const r = await api.call(method, route, opts); answers.push(r); return r; };
  const tk = { demoVendor: ordinaryToken(demoShop.owner), realVendor: ordinaryToken(realShop.owner), demoCustomer: ordinaryToken(demoCustomer), realCustomer: ordinaryToken(realCustomer), unlisted: ordinaryToken(unlistedExample.owner), listedTest: ordinaryToken(listedTest.owner) };
  const order = (s, token) => call("POST", "/orders", { token, body: { vendor_id: s.v.id, items: [{ menu_item_id: s.item.id, quantity: 1 }], pickup_time: new Date(Date.now() + 30 * 60_000).toISOString(), payment_method: "CASH" } });

  // ── Public demo-shop list ──
  let r = await call("GET", "/marketplace/demo");
  const listed = r.data?.vendorIds || [];
  await check(t, r.status === 200 && listed.includes(demoShop.v.id), "GET /marketplace/demo lists the demo shop", r);
  await check(t, !listed.includes(realShop.v.id), "a genuine shop is not listed as demo");
  await check(t, !listed.includes(unlistedExample.v.id), "an @example.com account that isn't in the setting is not demo");
  await check(t, !listed.includes(listedTest.v.id), "an account in the setting without an @example.com email is not demo");
  await check(t, /max-age=30/.test(r.cache || ""), "the list is cacheable for 30 s", r.cache);

  // ── Ordering separation ──
  const ordersBefore = await prisma.order.count({ where: { vendor_id: { in: vendorIds } } });
  r = await order(demoShop, tk.realCustomer);
  await check(t, r.status === 403 && r.data?.code === "DEMO_SHOP", "genuine customer → demo shop: refused (DEMO_SHOP)", r);
  r = await order(realShop, tk.demoCustomer);
  await check(t, r.status === 403 && ["DEMO_LOCKED", "DEMO_READ_ONLY"].includes(r.data?.code), "demo customer → genuine shop: refused", r);
  await check(t, (await prisma.order.count({ where: { vendor_id: { in: vendorIds } } })) === ordersBefore, "the refused orders created nothing");
  r = await order(realShop, tk.realCustomer);
  await check(t, r.status === 201 || r.status === 200, "genuine customer → genuine shop: still works", r);
  r = await call("PUT", `/favorites/${realShop.v.id}`, { token: tk.realCustomer });
  await check(t, r.status === 200, "genuine customer can still save a genuine shop", r);

  // ── Demo account with edits OFF: read-only ──
  r = await call("GET", "/vendor/profile", { token: tk.demoVendor });
  await check(t, r.status === 200 && r.data?.business?.demo?.editsEnabled === false, "demo vendor can read its workspace; it is told it's a read-only demo", r);
  r = await call("PUT", "/vendor/profile", { token: tk.demoVendor, body: { description: "changed" } });
  await check(t, r.status === 403 && r.data?.code === "DEMO_READ_ONLY", "demo vendor change with edits off → DEMO_READ_ONLY", r);
  r = await call("POST", "/presence/beat", { token: tk.demoVendor, body: { deviceId: crypto.randomBytes(24).toString("base64url") } });
  await check(t, r.status < 400, "the presence heartbeat still works for a demo account", r);
  r = await call("GET", "/vendor/profile", { token: tk.realVendor });
  await check(t, r.status === 200 && !r.data?.business?.demo, "genuine vendor's workspace is not marked demo", r);
  r = await call("PUT", "/vendor/profile", { token: tk.realVendor, body: { description: "genuine change" } });
  await check(t, r.status === 200, "genuine vendor can still change its shop", r);
  r = await call("PUT", "/vendor/profile", { token: tk.unlisted, body: { description: "unlisted change" } });
  await check(t, r.status === 200, "unlisted @example.com vendor is treated as genuine", r);

  // ── A demo shop never sees a genuine customer's details ──
  r = await call("GET", "/vendor/orders", { token: tk.demoVendor });
  const seen = (r.data || []).find?.((o) => o.id === oldOrder.id) || (r.data?.orders || []).find((o) => o.id === oldOrder.id);
  await check(t, r.status === 200 && !!seen, "the demo shop's order list loads", r.status);
  await check(t, seen && seen.customer?.name === "Customer (hidden)" && !seen.customer?.phone && !seen.customer_id && !seen.payment_phone && !seen.note && !seen.delivery_address, "a genuine customer's name, phone, note and address are hidden from the demo shop", seen);
  await check(t, !JSON.stringify(r.data).includes(realCustomer.name) && !JSON.stringify(r.data).includes("0788111222"), "nothing in the answer names the genuine customer");
  r = await call("GET", `/vendor/orders?q=${encodeURIComponent(realCustomer.name)}`, { token: tk.demoVendor });
  const hits = Array.isArray(r.data) ? r.data : r.data?.orders || [];
  await check(t, r.status === 200 && hits.length === 0, "the demo shop can't find orders by a genuine customer's name", r.status);

  // ── Locked whatever the edits setting ──
  for (const [m, p, body] of [["POST", "/auth/me/password", { current_password: "x", new_password: "Another-Pass-123" }], ["PATCH", "/auth/me", { name: "New" }], ["POST", "/auth/me/email", { email: "x@example.org" }], ["POST", "/vendor/staff", { email: "someone@example.org" }], ["POST", "/business/invitations/accept", { code: "x" }], ["POST", "/support/cases", { subject: "x", message: "x" }]]) {
    r = await call(m, p, { token: tk.demoVendor, body });
    await check(t, r.status === 403 && r.data?.code === "DEMO_LOCKED", `${m} ${p} by a demo account → DEMO_LOCKED`, r);
  }
  r = await call("POST", "/auth/forgot-password", { body: { email: demoShop.owner.email } });
  await check(t, r.status < 500, "forgot-password for a demo account answers like any other account", r);
  await check(t, (await prisma.authToken.count({ where: { user_id: demoShop.owner.id } }).catch(() => 0)) === 0, "no reset code is created for a demo account");

  // ── Demo edits ON (restart the API so the cached setting is re-read) ──
  await setSetting("demo.edits_enabled", true);
  await api.start();
  r = await call("GET", "/vendor/profile", { token: tk.demoVendor });
  await check(t, r.status === 200 && r.data?.business?.demo?.editsEnabled === true, "demo vendor is told demo edits are on", r);
  r = await call("PUT", "/vendor/profile", { token: tk.demoVendor, body: { description: "Demo description" } });
  await check(t, r.status === 200, "with edits on, a demo vendor can change its description", r);
  r = await call("PUT", "/vendor/profile", { token: tk.demoVendor, body: { phone: "0788999999" } });
  await check(t, r.status === 403 && r.data?.code === "DEMO_LOCKED", "…but not the shop's public phone", r);
  r = await call("PUT", "/vendor/profile", { token: tk.demoVendor, body: { shop_name: "Someone's real shop" } });
  await check(t, r.status === 403 && r.data?.code === "DEMO_LOCKED", "…nor its name", r);
  r = await call("PUT", "/vendor/profile", { token: tk.demoVendor, body: { location: "Elsewhere" } });
  await check(t, r.status === 403 && r.data?.code === "DEMO_LOCKED", "…nor its location", r);
  r = await call("PUT", "/vendor/profile", { token: tk.demoVendor, body: { shop_name: demoShop.v.shop_name, description: "Same name resent" } });
  await check(t, r.status === 200, "resending the unchanged name is fine", r);
  r = await call("POST", "/auth/me/password", { token: tk.demoVendor, body: { current_password: "x", new_password: "Another-Pass-123" } });
  await check(t, r.status === 403 && r.data?.code === "DEMO_LOCKED", "password change stays locked with edits on", r);
  r = await call("POST", "/vendor/staff", { token: tk.demoVendor, body: { email: "someone@example.org" } });
  await check(t, r.status === 403 && r.data?.code === "DEMO_LOCKED", "staff invitations stay locked with edits on", r);
  r = await order(realShop, tk.demoCustomer);
  await check(t, r.status === 403 && r.data?.code === "DEMO_LOCKED", "demo customer → genuine shop stays refused with edits on", r);
  r = await call("PUT", `/favorites/${realShop.v.id}`, { token: tk.demoCustomer });
  await check(t, r.status === 403 && r.data?.code === "DEMO_LOCKED", "demo customer can't save a genuine shop", r);
  r = await order(demoShop, tk.realCustomer);
  await check(t, r.status === 403 && r.data?.code === "DEMO_SHOP", "genuine customer → demo shop stays refused with edits on", r);

  const stored = await prisma.vendor.findUnique({ where: { id: demoShop.v.id }, select: { shop_name: true, phone: true, location: true } });
  await check(t, stored.shop_name === demoShop.v.shop_name && stored.phone === "0788000000" && stored.location === "Kigali", "the demo shop's name, phone and location are unchanged in the database");
  const owner = await prisma.user.findUnique({ where: { id: demoShop.owner.id }, select: { password_hash: true, email: true, token_version: true } });
  await check(t, owner.password_hash === demoShop.owner.password_hash && owner.email === demoShop.owner.email && owner.token_version === demoShop.owner.token_version, "the demo account's password, email and sessions are unchanged");

  // ── Admin Portal: demo data separated from genuine figures (platform/demoScope.js) ──
  const insights = await import("../../src/platform/insights/service.js");
  const vendors = await import("../../src/platform/vendors/service.js");
  const ownerActor = { kind: "platform", isOwner: true, id: null, role: "PLATFORM_OWNER", permissions: [], label: "demo-test owner" };
  const admin = { kind: "platform", isOwner: false, id: null, role: "PLATFORM_ADMIN", permissions: ["customers.view", "businesses.view", "businesses.review", "businesses.sessions", "orders.view", "payments.view", "analytics.view"], label: "demo-test admin" };
  // Stored verification dates on the demo shop (as the 50 Production demo shops have): kept, never shown as verified.
  const stamp = new Date("2026-12-16T10:00:00Z");
  await prisma.vendor.update({ where: { id: demoShop.v.id }, data: { identity_verified_at: stamp, ownership_verified_at: stamp } });

  const plain = await insights.overview(ownerActor, {});
  const withDemo = await insights.overview(ownerActor, { includeDemo: "1" });
  await check(t, plain.demo?.included === false && withDemo.demo?.included === true && plain.demo.shops >= 1, "overview: demo left out by default; the Owner can include it", { plain: plain.demo, withDemo: withDemo.demo });
  await check(t, withDemo.businesses.total - plain.businesses.total === 1, "overview: the demo shop isn't counted among genuine businesses", { plain: plain.businesses.total, withDemo: withDemo.businesses.total });
  await check(t, withDemo.businesses.vendorAccounts - plain.businesses.vendorAccounts === 1, "overview: the demo account isn't counted among genuine vendor accounts");
  await check(t, withDemo.businesses.approved - plain.businesses.approved === 1, "approval figures leave the demo shop out");
  await check(t, withDemo.orders.total - plain.orders.total === 1, "overview: orders on demo shops are left out of genuine order figures", { plain: plain.orders.total, withDemo: withDemo.orders.total });
  await check(t, withDemo.businesses.verified === plain.businesses.verified, "a demo shop is never counted as verified, even with demo data included");
  const asAdmin = await insights.overview(admin, { includeDemo: "1" });
  await check(t, asAdmin.demo.included === false && asAdmin.demo.canInclude === false && asAdmin.businesses.total === plain.businesses.total, "an administrator can't include demo data (Owner only)", asAdmin.demo);

  let list = await insights.orders(ownerActor, {});
  await check(t, !list.items.some((o) => o.id === oldOrder.id), "order monitoring leaves demo-shop orders out by default");
  list = await insights.orders(ownerActor, { includeDemo: "1" });
  await check(t, list.items.some((o) => o.id === oldOrder.id && o.demo === true), "…and labels them Demo when the Owner includes them");
  const money = await insights.payments(ownerActor, {});
  const moneyAll = await insights.payments(ownerActor, { includeDemo: "1" });
  await check(t, moneyAll.recordedOrderValue.orders - money.recordedOrderValue.orders === 1, "recorded order value leaves demo orders out by default");
  const tx = await insights.transactions(ownerActor, {});
  await check(t, !tx.items.some((o) => o.id === oldOrder.id), "payment history leaves demo orders out by default");
  const an = await insights.analytics(ownerActor, {});
  const anAll = await insights.analytics(ownerActor, { includeDemo: "1" });
  await check(t, !an.topShops30d.some((r) => r.id === demoShop.v.id), "analytics: the demo shop isn't among the busiest genuine shops");
  await check(t, anAll.topShops30d.some((r) => r.id === demoShop.v.id && r.demo === true) || anAll.topShops30d.length === 10, "analytics with demo included: the demo shop appears, labelled");
  const sumMonths = (rows, k = "n") => rows.reduce((x, r) => x + Number(r[k] || 0), 0);
  await check(t, sumMonths(anAll.vendorGrowth) - sumMonths(an.vendorGrowth) === 1 && sumMonths(anAll.ordersByMonth) - sumMonths(an.ordersByMonth) === 1, "analytics: monthly business and order growth leave demo data out");

  const onlyDemo = await vendors.list(ownerActor, { demo: "only" });
  const dRow = onlyDemo.items.find((r) => r.id === demoShop.v.id);
  await check(t, onlyDemo.items.length >= 1 && onlyDemo.items.every((r) => r.demo === true), "businesses list: ?demo=only lists demo shops only");
  await check(t, dRow && dRow.demo === true && dRow.identityVerifiedAt === null && dRow.ownershipVerifiedAt === null && /^Demo shop/.test(dRow.verification), "a demo shop is labelled Demo and not shown as verified", dRow && { demo: dRow.demo, verification: dRow.verification });
  await check(t, dRow && +new Date(dRow.storedVerification?.identityVerifiedAt) === +stamp, "the stored verification dates are preserved (reported apart)");
  const genuineList = await vendors.list(ownerActor, { demo: "exclude" });
  await check(t, !genuineList.items.some((r) => r.id === demoShop.v.id) && genuineList.items.some((r) => r.id === realShop.v.id && r.demo === false), "businesses list: ?demo=exclude leaves demo shops out; genuine shops are not labelled");
  const detail = await vendors.get(ownerActor, demoShop.v.id);
  await check(t, detail.business.demo === true && detail.business.identityVerifiedAt === null, "business detail: labelled Demo, not verified");
  const realDetail = await vendors.get(ownerActor, realShop.v.id);
  await check(t, realDetail.business.demo === false, "a genuine business is not labelled Demo");
  for (const [label, run] of [
    ["record verification", () => vendors.markVerified(ownerActor, demoShop.v.id, { identity: true, reason: "Demo separation test" })],
    ["send a password reset", () => vendors.passwordReset(admin, demoShop.v.id, "Demo separation test")],
  ]) {
    const err = await run().then(() => null, (e) => e);
    await check(t, err?.statusCode === 403 && err?.code === "DEMO_SHOP", `Admin Portal can't ${label} on a demo shop`, err && { code: err.code, message: err.message });
  }
  const after = await prisma.vendor.findUnique({ where: { id: demoShop.v.id }, select: { identity_verified_at: true, ownership_verified_at: true } });
  await check(t, +after.identity_verified_at === +stamp && +after.ownership_verified_at === +stamp, "the refused actions changed nothing on the demo shop");

  // ── Genuine staff can't work inside a demo shop ──
  const member = await prisma.businessMember.create({ data: { vendor_id: demoShop.v.id, user_id: realCustomer.id, email: realCustomer.email, status: "ACTIVE", accepted_at: new Date(), permissions: ["orders.view"] } }).catch((e) => ({ error: e.message.split("\n")[0] }));
  if (!member.error) {
    const res = await fetch(`${api.base}/vendor/orders`, { headers: { authorization: `Bearer ${tk.realCustomer}`, "x-business-id": String(demoShop.v.id) } });
    const body = await res.json().catch(() => null);
    await check(t, res.status === 403 && body?.code === "DEMO_LOCKED", "a genuine account working inside a demo shop → 403 DEMO_LOCKED", { status: res.status, body });
    await prisma.businessMember.delete({ where: { id: member.id } });
  } else {
    await check(t, false, "could create a business member for the staff check", member);
  }

  // ── Fail-safe: demo status that can't be read is refused, never treated as "no demo accounts" ──
  await prisma.platformSetting.update({ where: { key: "demo.account_ids" }, data: { value: "not a list" } });
  await api.start(); // fresh process: no last-known-good list
  const failSafe = [];
  r = await api.call("POST", "/orders", { token: tk.realCustomer, body: { vendor_id: demoShop.v.id, items: [{ menu_item_id: demoShop.item.id, quantity: 1 }], pickup_time: new Date(Date.now() + 30 * 60_000).toISOString(), payment_method: "CASH" } });
  failSafe.push(r);
  await check(t, r.status === 503 && r.data?.code === "DEMO_STATUS_UNAVAILABLE", "unreadable demo list: an order to the demo shop is refused (503), not accepted", r);
  r = await api.call("PUT", "/vendor/profile", { token: tk.demoVendor, body: { phone: "0788555555" } });
  failSafe.push(r);
  await check(t, r.status === 503, "unreadable demo list: the demo vendor's change is refused (503)", r);
  r = await api.call("GET", "/vendor/orders", { token: tk.demoVendor });
  failSafe.push(r);
  await check(t, r.status === 503 && !JSON.stringify(r.data).includes("0788111222"), "unreadable demo list: the demo shop's orders (with genuine customer details) are not shown", r.status);
  r = await api.call("GET", "/marketplace/demo");
  await check(t, r.status === 503 && !/public/.test(r.cache || ""), "unreadable demo list: the public list answers 503 and is not cached", { status: r.status, cache: r.cache });
  await check(t, (await prisma.order.count({ where: { vendor_id: demoShop.v.id } })) === 1, "no order reached the demo shop while its status was unknown");
  await check(t, (await prisma.vendor.findUnique({ where: { id: demoShop.v.id } })).phone === "0788000000", "the demo shop's phone is unchanged");
  await check(t, !failSafe.some((a) => LEAK.test(JSON.stringify(a.data))), "fail-safe answers expose no database details");

  await check(t, answers.every((a) => a.status < 500), "no request answered with a server error", answers.filter((a) => a.status >= 500).map((a) => a.data));
  await check(t, !answers.some((a) => LEAK.test(JSON.stringify(a.data))), "no answer exposes database details");
});
