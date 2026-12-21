// People lists (customers, candidates) leave deleted accounts out unless the "Deleted" filter is
// chosen (platform/accounts/deletedFilter.js). Nothing is removed from the database.
import { test, after } from "node:test";
import { prisma, check, prepareDatabase, makeUser, cleanup, EXTERNAL_SERVICE_KEYS } from "./harness.js";

after(() => cleanup(null));

test("Deleted accounts are hidden from people lists by default", async (t) => {
  await check(t, EXTERNAL_SERVICE_KEYS.every((k) => process.env[k] === ""), "safety: every external-service credential is blank");
  const { db } = await prepareDatabase();
  await check(t, /^platform_test_/.test(db), `safety: throwaway database (${db})`);
  const customers = await import("../../src/platform/customers/service.js");
  const recruitment = await import("../../src/platform/recruitment/service.js");
  const owner = { kind: "platform", isOwner: true, id: null, role: "PLATFORM_OWNER", permissions: [], label: "deleted-list test" };

  const now = new Date();
  const alive = await makeUser("dl-alive");
  const suspended = await makeUser("dl-suspended", { suspended_at: now, suspended_reason: "Test suspension" });
  const erased = await makeUser("dl-erased", { name: "Deleted account", suspended_at: now, suspended_reason: "Account deleted" });
  for (const u of [alive, suspended, erased]) await prisma.candidateProfile.create({ data: { user_id: u.id } });
  const ids = (page) => new Set(page.items.map((r) => r.id));
  const candIds = (page) => new Set(page.items.map((r) => r.user?.id ?? r.userId ?? r.id));

  let page = await customers.list(owner, { pageSize: 100 });
  await check(t, ids(page).has(alive.id) && ids(page).has(suspended.id) && !ids(page).has(erased.id), "customers: a deleted account is not listed by default");
  page = await customers.list(owner, { status: "suspended", pageSize: 100 });
  await check(t, ids(page).has(suspended.id) && !ids(page).has(erased.id), "customers: 'Suspended' shows suspended accounts, not deleted ones");
  page = await customers.list(owner, { status: "deleted", pageSize: 100 });
  await check(t, ids(page).has(erased.id) && !ids(page).has(alive.id) && page.items.every((r) => r.status === "DELETED"), "customers: 'Deleted accounts' lists only deleted accounts");
  page = await customers.list(owner, { q: "dl-erased", pageSize: 100 });
  await check(t, !ids(page).has(erased.id), "customers: search doesn't bring a deleted account back");

  let cand = await recruitment.candidates(owner, { pageSize: 100 });
  const sample = cand.items[0];
  await check(t, !!sample, "candidates list loads", cand);
  await check(t, candIds(cand).has(alive.id) && !candIds(cand).has(erased.id), "candidates: a deleted account is not listed by default", [...candIds(cand)]);
  cand = await recruitment.candidates(owner, { status: "deleted", pageSize: 100 });
  await check(t, candIds(cand).has(erased.id) && !candIds(cand).has(alive.id), "candidates: 'Deleted accounts' lists only deleted accounts");

  await check(t, !!(await prisma.user.findUnique({ where: { id: erased.id } })), "the deleted account's record is still in the database (only hidden)");
});
