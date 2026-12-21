// Owner "Delete account" removes the account AND everything that belongs to it
// (platform/accounts/deleteService.js), on the throwaway database: orders as customer and at
// their shop, reviews (and other shops' ratings are recalculated), support cases, shop and
// listings, staff memberships, candidate profile and applications. Other people's accounts and
// unrelated records stay. The audit log keeps one record without the email.
// No stored file ids are used, so no external storage is contacted.
import { test, after } from "node:test";
import { prisma, check, prepareDatabase, makeUser, cleanup, trackCleanup, EXTERNAL_SERVICE_KEYS, TEST_RUN_ID } from "./harness.js";

after(() => cleanup(null));

test("Delete account: cascade removes everything that belongs to the account", async (t) => {
  await check(t, EXTERNAL_SERVICE_KEYS.every((k) => process.env[k] === ""), "safety: every external-service credential is blank");
  const { db } = await prepareDatabase();
  await check(t, /^platform_test_/.test(db), `safety: throwaway database (${db})`);
  const { deleteAccount } = await import("../../src/platform/accounts/deleteService.js");
  const owner = { kind: "platform", isOwner: true, id: null, role: "PLATFORM_OWNER", permissions: [], label: "cascade test owner" };
  const REASON = "Cascade delete test";

  let seq = 0;
  const code = () => `CB-DEL${TEST_RUN_ID}-${++seq}`.slice(0, 40);
  const shopOf = async (u, n) => {
    const v = await prisma.vendor.create({ data: { user_id: u.id, shop_name: `Del ${n}`, location: "Kigali", phone: "0700000000", approval_status: "APPROVED", is_open: true } });
    const item = await prisma.menuItem.create({ data: { vendor_id: v.id, name: `Item ${n}`, price: 1000 } });
    return { v, item };
  };
  const order = async (customer, shop) =>
    prisma.order.create({ data: { code: code(), customer_id: customer.id, vendor_id: shop.v.id, subtotal: 1000, total_amount: 1000, fulfilment: "PICKUP_SLOT", pickup_time: new Date(Date.now() + 3600_000), items: { create: [{ menu_item_id: shop.item.id, quantity: 1, unit_price: 1000, subtotal: 1000 }] } } });

  // A: customer + candidate + staff elsewhere. B: vendor. C, D: other people.
  const A = await makeUser("del-a", { phone: "0711111111" });
  const B = await makeUser("del-b", { role: "VENDOR" });
  const C = await makeUser("del-c");
  const D = await makeUser("del-d", { role: "VENDOR" });
  const shopB = await shopOf(B, "b");
  const shopD = await shopOf(D, "d");

  const aAtD = await order(A, shopD);
  const cAtD = await order(C, shopD);
  const cAtB = await order(C, shopB);
  await prisma.review.create({ data: { order_id: aAtD.id, user_id: A.id, vendor_id: shopD.v.id, rating: 1 } });
  await prisma.review.create({ data: { order_id: cAtD.id, user_id: C.id, vendor_id: shopD.v.id, rating: 5 } });
  await prisma.review.create({ data: { order_id: cAtB.id, user_id: C.id, vendor_id: shopB.v.id, rating: 4 } });
  const { recomputeRating } = await import("../../src/utils/helpers.js");
  await recomputeRating(shopD.v.id, prisma);
  await check(t, (await prisma.vendor.findUnique({ where: { id: shopD.v.id } })).rating_count === 2, "setup: shop D has 2 reviews");
  const caseA = await prisma.supportCase.create({ data: { reference: `CS-DEL-${TEST_RUN_ID}-1`.slice(0, 40), opener_role: "CUSTOMER", subject: "Help", category: "order", opened_by_id: A.id, order_id: aAtD.id } });
  const caseCaboutB = await prisma.supportCase.create({ data: { reference: `CS-DEL-${TEST_RUN_ID}-2`.slice(0, 40), opener_role: "CUSTOMER", subject: "About B", category: "order", opened_by_id: C.id, vendor_id: shopB.v.id } });
  await prisma.businessMember.create({ data: { vendor_id: shopD.v.id, user_id: A.id, email: A.email, status: "ACTIVE", permissions: ["orders.view"] } });
  const vacancy = await prisma.vacancy.create({ data: { title: `Del test ${TEST_RUN_ID}`, summary: "s", description: "d", employment_type: "EMPLOYEE" } });
  trackCleanup(async (p) => p.vacancy.deleteMany({ where: { id: vacancy.id } }));
  const profileA = await prisma.candidateProfile.create({ data: { user_id: A.id } });
  const appA = await prisma.application.create({ data: { vacancy_id: vacancy.id, candidate_id: profileA.id } });
  await prisma.favorite.create({ data: { user_id: A.id, vendor_id: shopD.v.id } });
  trackCleanup(async (p) => p.order.deleteMany({ where: { vendor_id: { in: [shopB.v.id, shopD.v.id] } } }));

  // ── Delete A (customer + candidate + staff) ──
  const resA = await deleteAccount(owner, String(A.id), REASON);
  await check(t, resA.result === "removed" && resA.removed.orders === 1 && resA.removed.applications === 1, "A deleted, with counts", resA);
  await check(t, !(await prisma.user.findUnique({ where: { id: A.id } })), "A's account is gone");
  await check(t, !(await prisma.order.findUnique({ where: { id: aAtD.id } })), "A's order is gone");
  await check(t, (await prisma.review.count({ where: { user_id: A.id } })) === 0, "A's review is gone");
  await check(t, !(await prisma.supportCase.findUnique({ where: { id: caseA.id } })), "A's support case is gone");
  await check(t, (await prisma.businessMember.count({ where: { email: A.email } })) === 0, "A's staff membership in another business is gone");
  await check(t, !(await prisma.application.findUnique({ where: { id: appA.id } })) && !(await prisma.candidateProfile.findUnique({ where: { id: profileA.id } })), "A's candidate profile and application are gone");
  await check(t, (await prisma.favorite.count({ where: { user_id: A.id } })) === 0, "A's favourites are gone");
  const d = await prisma.vendor.findUnique({ where: { id: shopD.v.id } });
  await check(t, d && d.rating_count === 1 && d.rating_avg === 5, "shop D's rating is recalculated without A's review", { count: d?.rating_count, avg: d?.rating_avg });
  await check(t, !!(await prisma.order.findUnique({ where: { id: cAtD.id } })) && !!(await prisma.user.findUnique({ where: { id: C.id } })), "other people's orders and accounts stay");
  const auditA = await prisma.auditLog.findFirst({ where: { action: "account.deleted", target_id: String(A.id) }, orderBy: { id: "desc" } });
  await check(t, auditA?.reason === REASON && auditA.details?.method === "removed_with_related_data" && !JSON.stringify(auditA.details).includes(A.email), "one audit record, without the email", auditA?.details);

  // ── Delete B (vendor) ──
  const resB = await deleteAccount(owner, String(B.id), REASON);
  await check(t, resB.removed.shop === true && resB.removed.orders === 1, "B deleted with its shop and its shop's orders", resB);
  await check(t, !(await prisma.vendor.findUnique({ where: { id: shopB.v.id } })) && (await prisma.menuItem.count({ where: { vendor_id: shopB.v.id } })) === 0, "B's shop and listings are gone");
  await check(t, !(await prisma.order.findUnique({ where: { id: cAtB.id } })), "orders at B's shop are gone");
  await check(t, !(await prisma.supportCase.findUnique({ where: { id: caseCaboutB.id } })), "support cases about B's shop are gone");
  await check(t, !!(await prisma.user.findUnique({ where: { id: C.id } })) && !!(await prisma.vendor.findUnique({ where: { id: shopD.v.id } })), "customer C and shop D stay");

  // ── An account erased by the older "safe delete" can now be removed ──
  const E = await makeUser("del-e", { name: "Deleted account", suspended_at: new Date(), suspended_reason: "Account deleted" });
  await prisma.candidateProfile.create({ data: { user_id: E.id } });
  const resE = await deleteAccount(owner, String(E.id), REASON);
  await check(t, resE.result === "removed" && !(await prisma.user.findUnique({ where: { id: E.id } })), "a previously erased account is removed completely");

  // ── Refusals ──
  const err = await deleteAccount({ ...owner, isOwner: false, permissions: ["customers.view"] }, String(C.id), REASON).then(() => null, (e) => e);
  await check(t, err?.statusCode === 403 && !!(await prisma.user.findUnique({ where: { id: C.id } })), "only the Owner can delete", err?.message);
  const noReason = await deleteAccount(owner, String(C.id), "").then(() => null, (e) => e);
  await check(t, !!noReason && !!(await prisma.user.findUnique({ where: { id: C.id } })), "a reason is required");
});
