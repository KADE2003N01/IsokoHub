// Stage A: saved shops (favourites) through the real customer routes on the throwaway database.
// Valid saves work and are idempotent; a missing, malformed, out-of-range or hidden (pending,
// rejected, suspended) shop is refused with a clean 4xx; non-customers and visitors are refused;
// no answer exposes database internals. Run-scoped users only: their shops and saved rows go with
// them (ON DELETE CASCADE).
import { test, after } from "node:test";
import { Api, prisma, check, prepareDatabase, makeUser, ordinaryToken, cleanup, EXTERNAL_SERVICE_KEYS } from "./harness.js";

const api = new Api();
after(() => cleanup(api));
const LEAK = /prisma|invalid `|constraint|foreign key|P20\d\d|\bat \w+ \(|postgres/i;

test("Stage A: saved shops (favourites)", async (t) => {
  await check(t, EXTERNAL_SERVICE_KEYS.every((k) => process.env[k] === ""), "safety: every external-service credential is blank");
  const { db } = await prepareDatabase();
  await check(t, /^platform_test_/.test(db), `safety: throwaway database (${db})`);
  await api.start();

  const shop = async (n, data = {}) => {
    const owner = await makeUser(`fav-vendor-${n}`, { role: "VENDOR" });
    const v = await prisma.vendor.create({ data: { user_id: owner.id, shop_name: `Fav test ${n}`, location: "Kigali", phone: "0788000000", approval_status: "APPROVED", ...data } });
    return { owner, v };
  };
  const open = await shop("open");
  const pending = await shop("pending", { approval_status: "PENDING" });
  const rejected = await shop("rejected", { approval_status: "REJECTED" });
  const suspended = await shop("suspended", { suspended_at: new Date(), suspended_reason: "test" });
  const customer = await makeUser("fav-customer");
  const token = ordinaryToken(customer);
  const put = (id, tk = token) => api.call("PUT", `/favorites/${id}`, { token: tk });
  const del = (id, tk = token) => api.call("DELETE", `/favorites/${id}`, { token: tk });
  const saved = async () => (await api.call("GET", "/favorites", { token })).data?.vendors?.map((v) => v.id) ?? [];
  const answers = [];
  const call = async (p) => { const r = await p; answers.push(r); return r; };

  // Valid operations
  let r = await call(put(open.v.id));
  await check(t, r.status === 200 && r.data?.is_favorite === true, "save a visible shop → 200", r);
  r = await call(put(open.v.id));
  await check(t, r.status === 200 && r.data?.is_favorite === true, "saving it again is harmless (idempotent) → 200", r);
  await check(t, (await saved()).includes(open.v.id), "the saved shop is listed under Saved");
  r = await call(del(open.v.id));
  await check(t, r.status === 200 && r.data?.is_favorite === false, "remove it → 200", r);
  await check(t, !(await saved()).includes(open.v.id), "it is no longer listed");
  r = await call(del(open.v.id));
  await check(t, r.status === 200 && r.data?.is_favorite === false, "removing it again is harmless → 200", r);

  // Missing or malformed resources
  const missing = (await prisma.vendor.aggregate({ _max: { id: true } }))._max.id + 1000;
  r = await call(put(missing));
  await check(t, r.status === 404, "save a shop that doesn't exist → 404", r);
  r = await call(put(99999999999));
  await check(t, r.status === 404, "save an id beyond the database range → 404", r);
  r = await call(put("abc"));
  await check(t, r.status === 400, "save a non-numeric id → 400", r);
  r = await call(put(-4));
  await check(t, r.status === 404, "save a negative id → 404", r);
  r = await call(del(99999999999));
  await check(t, r.status === 404, "remove an id beyond the database range → 404", r);
  r = await call(del(missing));
  await check(t, r.status === 200 && r.data?.is_favorite === false, "remove a shop that doesn't exist → 200, not saved (idempotent)", r);

  // Hidden shops: not saveable (the public can't see them)
  for (const [label, s] of [["pending", pending], ["rejected", rejected], ["suspended", suspended]]) {
    r = await call(put(s.v.id));
    await check(t, r.status === 404, `save a ${label} shop → 404`, r);
  }
  await check(t, (await prisma.favorite.count({ where: { user_id: customer.id } })) === 0, "nothing was saved by the refused requests");

  // Who may use it
  r = await call(api.call("PUT", `/favorites/${open.v.id}`));
  await check(t, r.status === 401, "visitor (no token) → 401", r);
  r = await call(put(open.v.id, ordinaryToken(open.owner)));
  await check(t, r.status === 403, "business account → 403", r);
  r = await call(api.call("GET", "/favorites", { token: "not-a-token" }));
  await check(t, r.status === 401, "forged token → 401", r);

  await check(t, answers.every((a) => a.status < 500), "no request answered with a server error", answers.filter((a) => a.status >= 500).map((a) => a.data));
  await check(t, !answers.some((a) => LEAK.test(JSON.stringify(a.data))), "no answer exposes database details");
});
