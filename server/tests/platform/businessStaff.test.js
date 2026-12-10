// G8: business staff. A shop owner invites staff with business-only permissions; staff act
// only inside that business (X-Business-Id) and only with what they were given; business
// permissions never reach the Admin Portal; platform accounts can't be staff.
import { test, after } from "node:test";
import {
  Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, ordinaryToken, randomIp, cleanup, createdIds, trackCleanup,
} from "./harness.js";

const api = new Api();
trackCleanup(async (db) => {
  const ids = createdIds();
  if (ids.length) {
    await db.order.deleteMany({ where: { OR: [{ customer_id: { in: ids } }, { vendor: { user_id: { in: ids } } }] } });
  }
});
after(() => cleanup(api));

test("business staff: invitation, scoped permissions, separation", async (t) => {
  await prepareDatabase();
  await api.start();
  const call = async (method, path, { token, body, business } = {}) => {
    const headers = { "x-forwarded-for": randomIp() };
    if (body) headers["content-type"] = "application/json";
    if (token) headers.authorization = `Bearer ${token}`;
    if (business !== undefined) headers["x-business-id"] = String(business);
    const res = await fetch(api.base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const shopOwner = await makeUser("bs-owner", { role: "VENDOR" });
  const shop = await prisma.vendor.create({ data: { user_id: shopOwner.id, shop_name: "Staff Test Shop", location: "Campus", phone: "0788000001", approval_status: "APPROVED", approval_basis: "REVIEWED" } });
  const otherOwner = await makeUser("bs-other", { role: "VENDOR" });
  const otherShop = await prisma.vendor.create({ data: { user_id: otherOwner.id, shop_name: "Other Shop", location: "Campus", phone: "0788000002", approval_status: "APPROVED", approval_basis: "REVIEWED" } });
  const worker = await makeUser("bs-worker");
  const stranger = await makeUser("bs-stranger");
  const admin = await makeAdmin("bs-admin", { permissions: ["businesses.view"] });
  const OT = ordinaryToken(shopOwner);
  const WT = ordinaryToken(worker);

  let r = await call("POST", "/vendor/staff", { token: OT, body: { email: admin.email, permissions: ["orders.view"] } });
  await check(t, r.status === 409, "a platform account can't be invited as staff", r.data);
  r = await call("POST", "/vendor/staff", { token: OT, body: { email: worker.email, permissions: ["admins.manage"] } });
  await check(t, r.status === 400, "platform permissions can't be given to staff", r.data);
  r = await call("POST", "/vendor/staff", { token: OT, body: { email: worker.email, permissions: [] } });
  await check(t, r.status === 400, "staff need at least one permission", r.status);
  r = await call("POST", "/vendor/staff", { token: OT, body: { email: worker.email, permissions: ["orders.view", "orders.manage"], title: "Cashier" } });
  await check(t, r.status === 201 || r.status === 200, "owner invites a worker with order permissions", r.data);
  const memberId = r.data?.member?.id;
  const at = api.output.lastIndexOf(`To: ${worker.email}`);
  const token = at >= 0 && decodeURIComponent(api.output.slice(at).match(/invitation\?token=([A-Za-z0-9_\-%]+)/)?.[1] || "");
  await check(t, !!token, "the invitation link went to the worker's email (dev console)");

  r = await call("POST", "/business/invitations/accept", { token: ordinaryToken(stranger), body: { token } });
  await check(t, r.status === 403 && r.data?.code === "INVITATION_OTHER_EMAIL", "someone else can't accept it", r.data);
  r = await call("GET", "/vendor/orders", { token: WT, business: shop.id });
  await check(t, r.status === 403, "before accepting: no access", r.status);
  r = await call("POST", "/business/invitations/accept", { token: WT, body: { token } });
  await check(t, r.status === 200, "the worker accepts", r.data);
  r = await call("POST", "/business/invitations/accept", { token: WT, body: { token } });
  await check(t, r.status === 400, "the invitation works once", r.status);
  r = await call("GET", "/business/mine", { token: WT });
  await check(t, r.status === 200 && r.data.businesses.length === 1 && r.data.businesses[0].businessId === shop.id, "the worker sees the business they work for", r.data);
  {
    const w = await prisma.user.findUnique({ where: { id: worker.id } });
    await check(t, w.role === "CUSTOMER", "the worker stays a customer account");
  }

  // Scoped permissions.
  r = await call("GET", "/vendor/orders", { token: WT, business: shop.id });
  await check(t, r.status === 200, "staff with orders.view → shop orders", r.status);
  for (const [m, p, body] of [["GET", "/vendor/stats"], ["GET", "/vendor/promos"], ["PUT", "/vendor/profile", { shop_name: "Hijacked" }], ["GET", "/vendor/staff"], ["POST", "/vendor/staff", { email: "x@example.test", permissions: ["orders.view"] }], ["POST", "/vendor/application/resubmit", {}]]) {
    r = await call(m, p, { token: WT, business: shop.id, body });
    await check(t, r.status === 403, `staff without the permission: ${m} ${p} → 403`, { status: r.status, data: r.data });
  }
  r = await call("GET", "/vendor/orders", { token: WT, business: otherShop.id });
  await check(t, r.status === 403, "staff can't act in another business", r.status);
  r = await call("GET", "/vendor/orders", { token: WT });
  await check(t, r.status === 403, "without the business header a customer isn't a vendor", r.status);
  r = await call("GET", "/platform/businesses", { token: WT });
  await check(t, r.status === 401, "business staff have no Admin Portal access", r.status);
  r = await call("GET", "/vendor/orders", { token: ordinaryToken(otherOwner), business: shop.id });
  await check(t, r.status === 403, "another shop's owner can't use this business either", r.status);

  // Owner manages permissions; suspension and removal take effect at once.
  r = await call("PATCH", `/vendor/staff/${memberId}/permissions`, { token: OT, body: { permissions: ["orders.view", "stats.view"] } });
  await check(t, r.status === 200 && (await call("GET", "/vendor/stats", { token: WT, business: shop.id })).status === 200, "owner adds stats.view → applies on the next request", r.data);
  r = await call("POST", `/vendor/staff/${memberId}/suspend`, { token: OT, body: {} });
  await check(t, r.status === 200 && (await call("GET", "/vendor/orders", { token: WT, business: shop.id })).status === 403, "suspended staff lose access at once", r.status);
  r = await call("POST", `/vendor/staff/${memberId}/reinstate`, { token: OT, body: {} });
  await check(t, r.status === 200 && (await call("GET", "/vendor/orders", { token: WT, business: shop.id })).status === 200, "reinstated", r.status);
  r = await call("POST", `/vendor/staff/${memberId}/remove`, { token: ordinaryToken(otherOwner), body: {} });
  await check(t, r.status === 404, "another owner can't manage this team", r.status);
  r = await call("POST", `/vendor/staff/${memberId}/remove`, { token: OT, body: {} });
  await check(t, r.status === 200 && (await call("GET", "/vendor/orders", { token: WT, business: shop.id })).status === 403, "removed staff lose access", r.status);
  {
    const actions = (await prisma.auditLog.findMany({ where: { target_type: "Vendor", target_id: String(shop.id), action: { startsWith: "business.staff." } } })).map((a) => a.action);
    await check(t, ["business.staff.invited", "business.staff.joined", "business.staff.suspended", "business.staff.removed"].every((a) => actions.includes(a)), "staff changes are audited", actions);
  }
});
