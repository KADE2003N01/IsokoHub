// G3/G4/G7: customer and business management through the Admin Portal API, the permission
// matrix (responsibilities), owner-only data never reaching admins, vendor approval and its
// effect on the public catalogue and ordering, settings (owner only), review moderation and
// the "as recorded" financial labels.
import { test, after } from "node:test";
import {
  Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, ordinaryToken, PW, cleanup, createdIds, trackCleanup, TEST_RUN_ID,
} from "./harness.js";

const api = new Api();
const categoryIds = [];
const ORDERING_KEY = "marketplace.ordering_enabled";
let orderingSettingBefore;
let orderingSettingRead = false;
let orderingSettingTouched = false;
let testOwnerId = null;
trackCleanup(async (db) => {
  const ids = createdIds();
  if (ids.length) {
    await db.order.deleteMany({ where: { OR: [{ customer_id: { in: ids } }, { vendor: { user_id: { in: ids } } }] } });
  }
  if (categoryIds.length) await db.category.deleteMany({ where: { id: { in: categoryIds } } });
  if (orderingSettingRead && orderingSettingTouched) {
    if (orderingSettingBefore) {
      await db.platformSetting.update({
        where: { key: ORDERING_KEY },
        data: {
          value: orderingSettingBefore.value,
          updated_by_id: orderingSettingBefore.updated_by_id,
          updated_at: orderingSettingBefore.updated_at,
        },
      });
    } else if (testOwnerId) {
      const current = await db.platformSetting.findUnique({ where: { key: ORDERING_KEY } });
      if (current?.updated_by_id === testOwnerId) {
        await db.platformSetting.delete({ where: { key: ORDERING_KEY } });
      }
    }
  }
});
after(() => cleanup(api));

async function adminWith(n, responsibilities, permissions = []) {
  const u = await makeAdmin(n, { permissions });
  for (const key of responsibilities) await prisma.adminResponsibility.create({ data: { admin_id: u.id, responsibility_key: key } });
  return u;
}
async function makeVendor(n, vendor = {}, user = {}) {
  const u = await makeUser(n, { role: "VENDOR", ...user });
  const v = await prisma.vendor.create({ data: { user_id: u.id, shop_name: `Test Shop ${n}`, location: "Campus", phone: "0788000000", is_open: true, opens_at: "00:00", closes_at: "23:59", prep_minutes: 5, approval_status: "APPROVED", approval_basis: "REVIEWED", ...vendor } });
  const item = await prisma.menuItem.create({ data: { vendor_id: v.id, name: "Test meal", price: 1500, category: "Meals" } });
  return { u, v, item };
}
const pickup = () => new Date(Date.now() + 30 * 60_000).toISOString();
// The Admin Portal's step-up dialog: a two-factor code unlocks ONE kind of action on top of
// `token` (platform/auth/unlocks.js); kinds already unlocked are kept. On changeAs routes the
// unlock is checked BEFORE the service's permission check, so a permission refusal is only
// proven with the kind unlocked.
async function unlock(api, token, user, key, kind) {
  const u = await api.call("POST", "/platform/auth/step-up", { token, body: { code: await fresh(user.id, key), kind } });
  if (u.status !== 200 || !u.data?.token) throw new Error(`step-up for ${kind} failed: ${JSON.stringify(u.data)}`);
  return u.data.token;
}

test("management API, permissions, approval, visibility, settings, moderation", async (t) => {
  await prepareDatabase();
  orderingSettingBefore = await prisma.platformSetting.findUnique({ where: { key: ORDERING_KEY } });
  orderingSettingRead = true;
  await api.start();
  const owner = await makeUser("m-owner", { role: "PLATFORM_OWNER" });
  testOwnerId = owner.id;
  const ownerKey = await enrolDirectly(owner);
  let ownerSession = await signIn(api, owner, ownerKey);
  const support = await adminWith("m-support", ["customer_support"]);
  const verifier = await adminWith("m-verify", ["business_verification"]);
  const trust = await adminWith("m-trust", ["trust_safety"]);
  const market = await adminWith("m-market", ["marketplace"]);
  const finance = await adminWith("m-finance", ["finance"]);
  const nobody = await adminWith("m-nobody", [], []);
  const S = {};
  const K = {};
  const U = { support, verifier, trust, market, finance, nobody };
  for (const [k, u] of Object.entries(U)) {
    K[k] = await enrolDirectly(u);
    S[k] = await signIn(api, u, K[k]);
  }
  const unlockAs = async (who, kind) => (S[who] = await unlock(api, S[who], U[who], K[who], kind));
  const customer = await makeUser("m-customer", { phone: "0788123456" });
  const get = (path, token) => api.call("GET", path, { token });
  const post = (path, token, body = { reason: "Routine management test" }) => api.call("POST", path, { token, body });

  // ── Permission matrix ──
  const matrix = [
    ["GET", "/platform/customers", { support: 200, trust: 200, verifier: 403, finance: 403, nobody: 403 }],
    ["GET", "/platform/businesses", { verifier: 200, trust: 200, market: 200, support: 403, nobody: 403 }],
    ["GET", "/platform/orders", { support: 200, finance: 200, verifier: 403, nobody: 403 }],
    ["GET", "/platform/payments/summary", { finance: 200, support: 403, trust: 403, nobody: 403 }],
    ["GET", "/platform/analytics", { finance: 200, support: 403 }],
    ["GET", "/platform/audit", { trust: 200, support: 403, finance: 403 }],
    ["GET", "/platform/marketplace/reviews", { market: 200, verifier: 403 }],
    ["GET", "/platform/support/cases", { support: 200, market: 403 }],
  ];
  for (const [method, path, expect] of matrix) {
    for (const [who, status] of Object.entries(expect)) {
      const r = await api.call(method, path, { token: S[who] });
      await check(t, r.status === status && (status !== 403 || r.data?.code === "PLATFORM_FORBIDDEN"), `${who}: ${method} ${path} → ${status}`, { status: r.status, data: r.data });
    }
  }
  for (const path of ["/platform/admins", "/platform/owner/status", "/platform/owner/security", "/platform/settings"]) {
    for (const who of ["support", "trust", "finance"]) {
      const r = await get(path, S[who]);
      await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", `${who}: GET ${path} → owner only`, r.data);
    }
  }
  {
    const r = await get("/platform/customers", ordinaryToken(customer));
    await check(t, r.status === 401, "a shop session can't call the Admin Portal API", r.status);
    const me = await get("/platform/auth/me", S.support);
    await check(t, me.data?.permissions?.includes("customers.sessions") && !me.data.permissions.includes("customers.suspend"), "effective permissions = the responsibility's permissions only", me.data?.permissions);
  }

  // ── Overview shows only permitted sections; owner-only data never reaches admins ──
  {
    const o = await get("/platform/overview", S.support);
    await check(t, o.status === 200 && o.data.customers && o.data.orders && !o.data.payments && !o.data.admins && !o.data.businesses, "support overview: customers/orders/support only", Object.keys(o.data || {}));
    const own = await get("/platform/overview", ownerSession);
    await check(t, own.data.admins && own.data.payments && own.data.businesses, "owner overview has every section incl. administrators", Object.keys(own.data || {}));
  }

  // ── Customers ──
  const C = `/platform/customers/${customer.id}`;
  let r = await get(`/platform/customers?q=${encodeURIComponent(customer.email)}`, S.support);
  await check(t, r.status === 200 && r.data.items?.length === 1 && r.data.items[0].id === customer.id, "search a customer by email", r.data);
  r = await get(C, S.support);
  await check(t, r.status === 200 && r.data.customer.status === "ACTIVE" && !JSON.stringify(r.data).match(/password_hash|totp_secret|token_version/), "customer profile without secrets", r.data);
  r = await get(`/platform/customers/${owner.id}`, ownerSession);
  await check(t, r.status === 404, "the owner isn't a 'customer' record", r.status);
  r = await post(`${C}/suspend`, S.trust, { reason: "Fraud investigation" });
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED" && r.data.kind === "customers.account", "suspending needs the customers.account unlock first", r.data);
  await unlockAs("support", "customers.account");
  await unlockAs("trust", "customers.account");
  r = await post(`${C}/suspend`, S.support);
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_FORBIDDEN", "support can't suspend (no customers.suspend), even unlocked", r.data);
  const shopToken = ordinaryToken(await prisma.user.findUnique({ where: { id: customer.id } }));
  r = await post(`${C}/suspend`, S.trust, {});
  await check(t, r.status === 400 && r.data?.code === "REASON_REQUIRED", "suspend without a reason → 400", r.data);
  r = await post(`${C}/suspend`, S.trust, { reason: "Fraud investigation" });
  await check(t, r.status === 200, "trust & safety suspends the customer", r.data);
  r = await api.call("GET", "/orders", { token: shopToken });
  await check(t, r.status === 401 || r.status === 403, "the customer's live shop session stops", r.status);
  r = await api.call("POST", "/auth/login", { body: { email: customer.email, password: PW } });
  await check(t, r.status === 403 && r.data?.code === "ACCOUNT_SUSPENDED", "the suspended customer can't sign in", r.data);
  r = await post(`${C}/suspend`, S.trust, { reason: "Again please" });
  await check(t, r.status === 409, "suspending twice → 409", r.status);
  {
    const a = await prisma.auditLog.findFirst({ where: { action: "customer.suspended", target_id: String(customer.id) }, orderBy: { id: "desc" } });
    await check(t, a && a.actor_id === trust.id && a.actor_role === "PLATFORM_ADMIN" && a.reason === "Fraud investigation", "customer.suspended audited with actor and reason", a);
  }
  r = await post(`${C}/reinstate`, S.trust, { reason: "Investigation closed" });
  await check(t, r.status === 200 && (await prisma.user.findUnique({ where: { id: customer.id } })).suspended_at === null, "reinstated", r.data);
  r = await post(`${C}/sessions/end`, S.support, { reason: "Customer asked for it" });
  await check(t, r.status === 200, "support ends the customer's sessions (customers.sessions)", r.data);
  r = await post(`${C}/password-reset`, S.support, { reason: "Customer locked out" });
  await check(t, r.status === 200 && /own email/.test(r.data?.message || ""), "support sends a reset code to the customer's OWN address", r.data);
  await check(t, !JSON.stringify(r.data).match(/\b\d{6}\b/), "…the code is never returned to the admin", r.data);

  // ── Vendors: approval statuses vs catalogue and ordering ──
  const legacy = await makeVendor("m-v-legacy", { approval_basis: "LEGACY" });
  const pending = await makeVendor("m-v-pending", { approval_status: "PENDING", approval_basis: null, submitted_at: new Date() });
  const rejected = await makeVendor("m-v-rejected", { approval_status: "REJECTED", approval_basis: null, rejection_reason: "Missing documents" });
  const bizSuspended = await makeVendor("m-v-bizsusp", { suspended_at: new Date(), suspended_reason: "Health inspection" });
  const ownerSuspended = await makeVendor("m-v-ownsusp", {}, { suspended_at: new Date() });
  const buyer = await makeUser("m-buyer");
  const buyerToken = ordinaryToken(buyer);
  const list = await get("/vendors", null);
  const listedIds = new Set((list.data?.vendors || list.data?.items || []).map((v) => v.id));
  for (const [label, x, visible] of [["legacy approved", legacy, true], ["pending", pending, false], ["rejected", rejected, false], ["business suspended", bizSuspended, false], ["owner account suspended", ownerSuspended, false]]) {
    const one = await get(`/vendors/${x.v.id}`, null);
    await check(t, (one.status === 200) === visible && listedIds.has(x.v.id) === visible, `catalogue: ${label} → ${visible ? "visible" : "hidden"}`, { status: one.status, listed: listedIds.has(x.v.id) });
    const order = await api.call("POST", "/orders", { token: buyerToken, body: { vendor_id: x.v.id, pickup_time: pickup(), items: [{ menu_item_id: x.item.id, quantity: 1 }] } });
    await check(t, visible ? order.status === 201 : order.status === 404, `ordering: ${label} → ${visible ? "allowed" : "refused"}`, { status: order.status, data: order.data });
  }
  r = await get(`/platform/businesses/${legacy.v.id}`, S.verifier);
  await check(t, r.status === 200 && r.data.business.verification === "Legacy, not verified" && r.data.business.approvalBasis === "LEGACY", "legacy shops are labelled 'Legacy, not verified'", r.data?.business?.verification);
  r = await get("/platform/businesses/applications", S.verifier);
  await check(t, r.status === 200 && r.data.items.some((x) => x.id === pending.v.id) && !r.data.items.some((x) => x.id === legacy.v.id), "applications queue lists pending businesses only", r.data?.items?.map((x) => x.id));
  await unlockAs("support", "businesses.review");
  await unlockAs("verifier", "businesses.review");
  r = await post(`/platform/businesses/${pending.v.id}/review`, S.support, { decision: "approve", reason: "Looks fine" });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_FORBIDDEN", "support can't review businesses, even unlocked", r.data);
  r = await post(`/platform/businesses/${pending.v.id}/review`, S.verifier, { decision: "approve", reason: "Documents checked", identityVerified: true });
  await check(t, r.status === 200 && r.data.business.approvalStatus === "APPROVED" && r.data.business.identityVerifiedAt && !r.data.business.ownershipVerifiedAt, "verifier approves; identity verified recorded, ownership not", r.data?.business);
  await check(t, (await get(`/vendors/${pending.v.id}`, null)).status === 200, "…and the business appears in the catalogue");
  r = await post(`/platform/businesses/${pending.v.id}/review`, S.verifier, { decision: "reject", reason: "Second decision" });
  await check(t, r.status === 409, "an already-decided application can't be reviewed again", r.status);
  {
    const vt = ordinaryToken(rejected.u);
    r = await api.call("GET", "/vendor/application", { token: vt });
    await check(t, r.status === 200 && r.data?.application?.status === "REJECTED" && /Missing documents/.test(JSON.stringify(r.data)), "the vendor sees the rejection and its reason", r.data);
    r = await api.call("POST", "/vendor/application/resubmit", { token: vt, body: {} });
    await check(t, r.status === 200 && (await prisma.vendor.findUnique({ where: { id: rejected.v.id } })).approval_status === "PENDING", "the vendor resubmits → PENDING again", r.data);
    r = await api.call("GET", "/vendor/menu", { token: vt });
    await check(t, r.status === 200, "a pending vendor can still prepare their menu", r.status);
  }
  await unlockAs("trust", "businesses.suspend");
  r = await post(`/platform/businesses/${legacy.v.id}/suspend`, S.trust, { reason: "Hygiene complaint" });
  await check(t, r.status === 200 && (await get(`/vendors/${legacy.v.id}`, null)).status === 404, "trust & safety suspends a business → hidden at once", r.status);
  r = await post(`/platform/businesses/${legacy.v.id}/reinstate`, S.trust, { reason: "Complaint resolved" });
  await check(t, r.status === 200 && (await get(`/vendors/${legacy.v.id}`, null)).status === 200, "reinstated → visible again", r.status);

  // ── Settings: owner only ──
  r = await api.call("PUT", "/platform/settings/marketplace.ordering_enabled", { token: S.trust, body: { value: false, reason: "Pause please" } });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", "an admin can't change settings", r.data);
  ownerSession = await unlock(api, ownerSession, owner, ownerKey, "settings.change");
  r = await api.call("PUT", "/platform/settings/vendors.require_approval", { token: ownerSession, body: { value: false, reason: "Try to unlock" } });
  await check(t, r.status === 400 && r.data?.code === "SETTING_LOCKED", "a locked setting can't be changed, even by the owner with settings unlocked", r.data);
  r = await api.call("PUT", "/platform/settings/marketplace.ordering_enabled", { token: ownerSession, body: { value: false, reason: "Maintenance window" } });
  await check(t, r.status === 200, "the owner pauses ordering", r.data);
  if (r.status === 200) orderingSettingTouched = true;
  r = await api.call("POST", "/orders", { token: buyerToken, body: { vendor_id: legacy.v.id, pickup_time: pickup(), items: [{ menu_item_id: legacy.item.id, quantity: 1 }] } });
  await check(t, r.status === 503 && r.data?.code === "ORDERING_PAUSED", "…orders are refused while paused", r.data);
  r = await api.call("PUT", "/platform/settings/marketplace.ordering_enabled", { token: ownerSession, body: { value: true, reason: "Maintenance finished" } });
  await check(t, r.status === 200 && (await prisma.auditLog.count({ where: { action: "settings.changed", target_id: "marketplace.ordering_enabled" } })) >= 2, "resumed; both changes audited", r.status);
  if (r.status === 200) orderingSettingTouched = true;

  // ── Review moderation ──
  const order = await prisma.order.create({ data: { code: `PT${Date.now().toString(36)}`, customer_id: buyer.id, vendor_id: legacy.v.id, status: "COMPLETED", pickup_time: new Date(), subtotal: 1500, total_amount: 1500 } });
  const review = await prisma.review.create({ data: { order_id: order.id, user_id: buyer.id, vendor_id: legacy.v.id, rating: 1, comment: "Abusive test review text" } });
  await unlockAs("verifier", "marketplace.reviews");
  await unlockAs("market", "marketplace.reviews");
  r = await post(`/platform/marketplace/reviews/${review.id}/hide`, S.verifier, { reason: "Abusive language" });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_FORBIDDEN", "without reviews.moderate → can't hide a review, even unlocked", r.data);
  r = await post(`/platform/marketplace/reviews/${review.id}/hide`, S.market, { reason: "Abusive language" });
  await check(t, r.status === 200 && (await prisma.review.findUnique({ where: { id: review.id } })).hidden_at, "marketplace admin hides the review", r.data);
  r = await get(`/vendors/${legacy.v.id}/reviews`, null);
  await check(t, r.status === 200 && !JSON.stringify(r.data).includes("Abusive test review text"), "hidden reviews are not public", r.status);
  await check(t, (await prisma.vendor.findUnique({ where: { id: legacy.v.id } })).rating_count === 0, "…and don't count in the rating");
  r = await post(`/platform/marketplace/reviews/${review.id}/restore`, S.market, { reason: "Appeal accepted" });
  await check(t, r.status === 200 && (await prisma.vendor.findUnique({ where: { id: legacy.v.id } })).rating_count === 1, "restored → counted again", r.status);
  const categoryName = `pt-cat-${TEST_RUN_ID}`;
  await unlockAs("market", "marketplace.categories");
  await unlockAs("support", "marketplace.categories");
  r = await api.call("POST", "/platform/marketplace/categories", { token: S.market, body: { name: categoryName } });
  if (r.status === 201) {
    const category = await prisma.category.findUnique({ where: { name: categoryName }, select: { id: true } });
    if (category) categoryIds.push(category.id);
  }
  await check(t, r.status === 201, "marketplace admin creates a category", r.data);
  r = await api.call("POST", "/platform/marketplace/categories", { token: S.support, body: { name: "pt-cat-nope" } });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_FORBIDDEN", "support can't create categories, even unlocked", r.data);

  // ── Financial labels ──
  r = await get("/platform/payments/summary", S.finance);
  await check(t, r.status === 200 && r.data.confirmedReceivedPayments === null && r.data.commissions === null && /simulated/.test(r.data.notes?.payments || "") && r.data.recordedOrderValue?.note, "money is 'as recorded'; confirmed payments and commissions are null, not invented", r.data);

  // ── Audit view for admins excludes owner and platform-security entries ──
  r = await get("/platform/audit?pageSize=200", S.trust);
  await check(t, r.status === 200 && r.data.ownerView === false && r.data.items.every((x) => x.actorRole !== "PLATFORM_OWNER" && !x.action.startsWith("platform.") && !x.action.startsWith("admin.") && !x.action.startsWith("settings.")), "admin audit view: no owner actions, no platform security, no admin or settings records", r.data?.items?.filter((x) => x.actorRole === "PLATFORM_OWNER" || /^(platform|admin|settings)\./.test(x.action)).slice(0, 3));
  r = await get("/platform/audit?pageSize=200", ownerSession);
  await check(t, r.status === 200 && r.data.ownerView === true && r.data.items.some((x) => x.action === "settings.changed"), "the owner's audit view has everything", r.status);
});
