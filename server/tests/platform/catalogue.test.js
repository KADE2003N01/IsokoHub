// Marketplace catalogue, listing moderation and Owner collections (migration e).
// - /products lists only visible listings (not archived, not removed, business visible) and
//   filters by sector / kind / business; popularity is real sales only.
// - Restaurant ordering still works; a removed listing can't be ordered or re-enabled.
// - Collections: owner only; entries point at listings, never own them.
import { test, after } from "node:test";
import { Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, ordinaryToken, cleanup, trackCleanup } from "./harness.js";

const api = new Api();
after(() => cleanup(api));

async function makeVendor(n, vendor = {}, user = {}) {
  const u = await makeUser(n, { role: "VENDOR", ...user });
  const v = await prisma.vendor.create({ data: { user_id: u.id, shop_name: `Cat Shop ${n}`, location: "Campus", phone: "0788000000", is_open: true, opens_at: "00:00", closes_at: "23:59", prep_minutes: 5, approval_status: "APPROVED", approval_basis: "REVIEWED", ...vendor } });
  return { u, v };
}
const pickup = () => new Date(Date.now() + 30 * 60_000).toISOString();
// The Admin Portal's step-up dialog: a two-factor code unlocks ONE kind of action on top of
// `token` (platform/auth/unlocks.js); kinds already unlocked are kept.
async function unlock(api, token, user, key, kind) {
  const u = await api.call("POST", "/platform/auth/step-up", { token, body: { code: await fresh(user.id, key), kind } });
  if (u.status !== 200 || !u.data?.token) throw new Error(`step-up for ${kind} failed: ${JSON.stringify(u.data)}`);
  return u.data.token;
}

test("catalogue, listing moderation and collections", async (t) => {
  await prepareDatabase();
  await api.start();
  const call = (m, p, token, body) => api.call(m, p, { token, body });
  const owner = await makeUser("ct-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  let O = await signIn(api, owner, ownerKey);
  const admin = await makeAdmin("ct-admin", { permissions: ["marketplace.view", "marketplace.manage", "businesses.view"] });
  const A = await signIn(api, admin, await enrolDirectly(admin));

  const furn = await makeVendor("ct-furn", { cuisine: "Furniture & home" });
  const food = await makeVendor("ct-food", { cuisine: "Restaurant & café" });
  const hidden = await makeVendor("ct-hidden", { cuisine: "Furniture & home", approval_status: "PENDING", approval_basis: null });
  const tag = `ct${Date.now().toString(36)}`;
  const chair = await prisma.menuItem.create({ data: { vendor_id: furn.v.id, name: `${tag} oak chair`, price: 45000, category: "Chairs", kind: "PRODUCT" } });
  const repair = await prisma.menuItem.create({ data: { vendor_id: furn.v.id, name: `${tag} chair repair`, price: 8000, kind: "SERVICE" } });
  const gone = await prisma.menuItem.create({ data: { vendor_id: furn.v.id, name: `${tag} archived stool`, price: 9000, is_archived: true } });
  const meal = await prisma.menuItem.create({ data: { vendor_id: food.v.id, name: `${tag} rice and beans`, price: 1500, category: "Meals" } });
  const secret = await prisma.menuItem.create({ data: { vendor_id: hidden.v.id, name: `${tag} pending table`, price: 70000 } });

  // ── Public catalogue ──
  let r = await call("GET", `/products?q=${tag}&take=48`);
  const ids = new Set((r.data?.items || []).map((i) => i.id));
  await check(t, r.status === 200 && ids.has(chair.id) && ids.has(repair.id) && ids.has(meal.id), "/products lists listings from different businesses", r.data?.items?.map((i) => i.name));
  await check(t, !ids.has(gone.id) && !ids.has(secret.id), "…but not archived listings or a pending business's listings", [...ids]);
  const chairCard = r.data.items.find((i) => i.id === chair.id);
  await check(t, chairCard?.vendor?.business_code === `SHOP-${String(furn.v.id).padStart(6, "0")}` && chairCard.vendor.sector === "furniture", "each listing names its own business (code + sector)", chairCard?.vendor);
  r = await call("GET", `/products?q=${tag}&sector=furniture`);
  await check(t, r.status === 200 && r.data.items.every((i) => i.vendor_id === furn.v.id) && r.data.items.length === 2, "sector filter uses the storefront's business-type rule", r.data?.items?.map((i) => i.name));
  r = await call("GET", `/products?q=${tag}&kind=SERVICE`);
  await check(t, r.status === 200 && r.data.items.length === 1 && r.data.items[0].id === repair.id, "kind filter: services only", r.data?.items?.map((i) => i.name));
  r = await call("GET", `/products?q=${tag}&sort=price_asc`);
  await check(t, r.status === 200 && r.data.items[0].id === meal.id, "sort by price", r.data?.items?.map((i) => i.price));
  r = await call("GET", "/products?sector=nonsense");
  await check(t, r.status === 400, "unknown sector → 400", r.status);
  r = await call("GET", `/products/${chair.id}`);
  await check(t, r.status === 200 && r.data.item.vendor.id === furn.v.id && r.data.more_from_business.some((i) => i.id === repair.id), "product page: listing, its business, more from the business", r.data);
  await check(t, (await call("GET", `/products/${secret.id}`)).status === 404 && (await call("GET", `/products/${gone.id}`)).status === 404, "product page hides pending-business and archived listings");
  r = await call("GET", "/vendors");
  const listed = r.data?.vendors?.find((v) => v.id === furn.v.id);
  await check(t, listed?.business_code?.startsWith("SHOP-") && !!listed.created_at, "public business list carries business_code and created_at", listed);

  // ── Popularity is real sales only ──
  r = await call("GET", `/products?q=${tag}&sort=popular`);
  await check(t, r.status === 200 && r.data.items.length === 0, "no sales → nothing is 'popular'", r.data?.items);
  const buyer = await makeUser("ct-buyer");
  const BT = ordinaryToken(buyer);
  r = await call("POST", "/orders", BT, { vendor_id: food.v.id, pickup_time: pickup(), items: [{ menu_item_id: meal.id, quantity: 2 }] });
  await check(t, r.status === 201, "restaurant ordering still works (regression)", { status: r.status, data: r.data });
  if (r.data?.id) trackCleanup((db) => db.order.deleteMany({ where: { id: r.data.id } }));
  r = await call("GET", `/products?q=${tag}&sort=popular`);
  await check(t, r.status === 200 && r.data.items.length === 1 && r.data.items[0].id === meal.id && r.data.items[0].sold_30d === 2, "…and the ordered dish becomes popular with its real count", r.data?.items);

  // ── Listing moderation (owner only) ──
  r = await call("POST", `/platform/marketplace/listings/${chair.id}/remove`, A, { reason: "Counterfeit brand" });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", "an admin, even with marketplace.manage, can't remove listings", r.data);
  r = await call("POST", `/platform/marketplace/listings/${chair.id}/remove`, O, { reason: "Photo shows a counterfeit brand" });
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED" && r.data.kind === "marketplace.listings", "the owner needs a two-factor unlock before removing listings", r.data);
  O = await unlock(api, O, owner, ownerKey, "marketplace.listings");
  r = await call("POST", `/platform/marketplace/listings/${chair.id}/remove`, O, { reason: "no" });
  await check(t, r.status === 400, "removal needs a reason", r.status);
  r = await call("POST", `/platform/marketplace/listings/${chair.id}/remove`, O, { reason: "Photo shows a counterfeit brand" });
  await check(t, r.status === 200 && r.data.listing.removed_at, "the owner removes a listing", r.data);
  await check(t, (await call("GET", `/products/${chair.id}`)).status === 404, "…it disappears from the catalogue");
  await check(t, !!(await prisma.menuItem.findUnique({ where: { id: chair.id } })), "…but the row still exists (nothing deleted)");
  r = await call("POST", "/orders", ordinaryToken(buyer), { vendor_id: furn.v.id, pickup_time: pickup(), items: [{ menu_item_id: chair.id, quantity: 1 }] });
  await check(t, r.status === 400, "a removed listing can't be ordered", r.status);
  const VT = ordinaryToken(furn.u);
  r = await call("PATCH", `/vendor/menu/${chair.id}/availability`, VT);
  await check(t, r.status === 409 && r.data?.code === "LISTING_REMOVED", "the business can't switch a removed listing back on", r.data);
  r = await call("GET", "/vendor/menu", VT);
  await check(t, r.status === 200 && r.data.items.find((i) => i.id === chair.id)?.removed_reason, "…and sees that IsokoHub removed it, with the reason", r.data?.items?.map((i) => i.removed_reason));
  const logged = await prisma.auditLog.findFirst({ where: { action: "listing.removed", target_id: String(chair.id) } });
  await check(t, logged?.actor_id === owner.id && logged.reason, "removal is audited with its reason", logged);
  r = await call("POST", `/platform/marketplace/listings/${chair.id}/restore`, O, { reason: "Seller showed the receipt" });
  await check(t, r.status === 200 && !r.data.listing.removed_at, "the owner restores it", r.data);

  // ── Vendor states product / service ──
  r = await call("PUT", `/vendor/menu/${repair.id}`, VT, { name: `${tag} chair repair`, price: 8000, kind: "WIDGET" });
  await check(t, r.status === 400, "listing type must be product, service or not stated", r.status);
  r = await call("PUT", `/vendor/menu/${repair.id}`, VT, { name: `${tag} chair repair`, price: 8500, kind: "SERVICE" });
  await check(t, r.status === 200 && r.data.item.kind === "SERVICE", "the business sets a listing as a service", r.data?.item);

  // ── Business ID in the vendor workspace (permanent, derived, not editable) ──
  r = await call("GET", "/vendor/profile", VT);
  const code = r.data?.vendor?.business_code;
  await check(t, r.status === 200 && /^SHOP-\d{6,}$/.test(code || ""), "the vendor sees its business ID", r.data?.vendor);
  r = await call("PUT", "/vendor/profile", VT, { business_code: "SHOP-999999", id: 1 });
  await check(t, r.data?.vendor?.business_code === code, "the business ID can't be changed through the profile", r.data?.vendor?.business_code);
  r = await call("PATCH", "/vendor/status", VT);
  await check(t, r.status === 200 && r.data.vendor.business_code === code, "profile updates keep returning the same business ID", r.data?.vendor?.business_code);
  await call("PATCH", "/vendor/status", VT);

  // ── Collections ──
  r = await call("GET", "/platform/collections", A);
  await check(t, r.status === 403, "admins can't see collection management", r.status);
  r = await call("POST", "/platform/collections", A, { title: "Admin picks" });
  await check(t, r.status === 403, "…or create collections", r.status);
  O = await unlock(api, O, owner, ownerKey, "collections.manage");
  r = await call("POST", "/platform/collections", O, { title: `${tag} Home essentials`, description: "Furniture and services for your home", showOnHome: true });
  await check(t, r.status === 201 && r.data.collection.status === "DRAFT" && r.data.collection.slug, "the owner creates a draft collection", r.data);
  const cid = r.data.collection.id;
  const slug = r.data.collection.slug;
  trackCleanup((db) => db.collection.deleteMany({ where: { id: cid } }));
  r = await call("POST", `/platform/collections/${cid}/status`, O, { action: "publish" });
  await check(t, r.status === 409, "an empty collection can't be published", r.status);
  r = await call("POST", `/platform/collections/${cid}/items`, O, { itemIds: [gone.id] });
  await check(t, r.status === 400, "archived listings can't be added", r.status);
  r = await call("POST", `/platform/collections/${cid}/items`, O, { itemIds: [chair.id, meal.id, secret.id] });
  await check(t, r.status === 200 && r.data.collection.items.length === 3, "listings from different businesses are added", r.data?.collection?.items?.map((i) => i.business.name));
  await check(t, r.data.collection.items.find((i) => i.id === secret.id)?.hiddenReason === "Business not visible", "the owner sees which entries are hidden publicly and why", r.data.collection.items);
  r = await call("POST", `/platform/collections/${cid}/status`, O, { action: "publish" });
  await check(t, r.status === 200 && r.data.collection.status === "PUBLISHED", "published", r.data?.collection?.status);
  r = await call("GET", `/collections/${slug}`);
  const pubIds = (r.data?.collection?.items || []).map((i) => i.id);
  await check(t, r.status === 200 && pubIds.includes(chair.id) && pubIds.includes(meal.id) && !pubIds.includes(secret.id), "public collection shows only visible listings, each with its own business", pubIds);
  r = await call("GET", "/collections?home=1");
  await check(t, r.status === 200 && r.data.collections.some((c) => c.id === cid), "…and it is on the homepage list", r.data?.collections?.map((c) => c.title));
  r = await call("PUT", `/platform/collections/${cid}/items/order`, O, { itemIds: [meal.id, chair.id] });
  await check(t, r.status === 409, "reorder must name every entry exactly once", r.status);
  r = await call("PUT", `/platform/collections/${cid}/items/order`, O, { itemIds: [meal.id, secret.id, chair.id] });
  await check(t, r.status === 200 && r.data.collection.items[0].id === meal.id, "the owner reorders entries", r.data?.collection?.items?.map((i) => i.id));
  r = await call("DELETE", `/platform/collections/${cid}/items/${meal.id}`, O);
  await check(t, r.status === 200 && !r.data.collection.items.some((i) => i.id === meal.id), "an entry is removed from the collection", r.data?.collection?.items);
  await check(t, !!(await prisma.menuItem.findFirst({ where: { id: meal.id, is_archived: false, removed_at: null } })), "…the listing itself is untouched");
  r = await call("POST", `/platform/collections/${cid}/delete`, O, { reason: "No longer needed", confirmTitle: `${tag} Home essentials` });
  await check(t, r.status === 409, "a published collection can't be deleted", r.status);
  r = await call("POST", `/platform/collections/${cid}/status`, O, { action: "archive" });
  await check(t, r.status === 200 && r.data.collection.status === "ARCHIVED" && !r.data.collection.showOnHome, "archived (and off the homepage)", r.data?.collection);
  await check(t, (await call("GET", `/collections/${slug}`)).status === 404, "archived collections are not public");
  r = await call("POST", `/platform/collections/${cid}/delete`, O, { reason: "No longer needed", confirmTitle: "wrong" });
  await check(t, r.status === 400 && r.data?.code === "CONFIRMATION_REQUIRED", "delete needs the title typed back", r.data);
  r = await call("POST", `/platform/collections/${cid}/delete`, O, { reason: "No longer needed", confirmTitle: `${tag} Home essentials` });
  await check(t, r.status === 200, "the owner deletes the archived collection", r.status);
  const after = await prisma.menuItem.count({ where: { id: { in: [chair.id, secret.id] } } });
  await check(t, after === 2 && !(await prisma.collection.findUnique({ where: { id: cid } })), "deleting a collection deletes no listing", after);
  const actions = (await prisma.auditLog.findMany({ where: { target_type: "Collection", target_id: String(cid) }, orderBy: { id: "asc" } })).map((a) => a.action);
  await check(t, ["collection.created", "collection.items_added", "collection.published", "collection.reordered", "collection.item_removed", "collection.archived", "collection.deleted"].every((a) => actions.includes(a)), "every collection change is audited", actions);
});
