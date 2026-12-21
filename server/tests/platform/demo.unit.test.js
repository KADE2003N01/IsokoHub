// DB-free checks for the demo marketplace rules (utils/demoRules.js).
import test from "node:test";
import assert from "node:assert/strict";
import { demoRefusal, isDemoEmail, parseIdList, DEMO_LOCKED_SHOP_FIELDS } from "../../src/utils/demoRules.js";

const off = { editsEnabled: false };
const on = { editsEnabled: true };

test("reading is always allowed for a demo account", () => {
  for (const m of ["GET", "HEAD", "OPTIONS", "get"]) {
    assert.equal(demoRefusal(m, "/api/v1/vendor/orders", off), null);
    assert.equal(demoRefusal(m, "/api/v1/auth/me", off), null);
  }
});

test("signing out and the presence heartbeat are always allowed", () => {
  for (const p of ["/api/v1/presence/beat", "/api/v1/presence/end", "/api/v1/auth/logout-all", "/api/v1/auth/logout"]) {
    assert.equal(demoRefusal("POST", p, off), null, p);
  }
});

test("with demo edits off, every other change is refused as read-only", () => {
  for (const [m, p] of [["PUT", "/api/v1/vendor/profile"], ["POST", "/api/v1/vendor/menu"], ["PATCH", "/api/v1/vendor/orders/5/status"], ["POST", "/api/v1/orders"], ["DELETE", "/api/v1/favorites/3"]]) {
    assert.equal(demoRefusal(m, p, off)?.code, "DEMO_READ_ONLY", `${m} ${p}`);
  }
  assert.equal(demoRefusal("PUT", "/api/v1/vendor/profile")?.code, "DEMO_READ_ONLY", "off is the default");
});

test("with demo edits on, ordinary shop changes are allowed", () => {
  for (const [m, p] of [["PUT", "/api/v1/vendor/profile"], ["POST", "/api/v1/vendor/menu"], ["PATCH", "/api/v1/vendor/orders/5/status?x=1"]]) {
    assert.equal(demoRefusal(m, p, on), null, `${m} ${p}`);
  }
});

test("credentials, invitations, businesses, support and careers stay locked even with edits on", () => {
  for (const [m, p] of [
    ["PATCH", "/api/v1/auth/me"],
    ["POST", "/api/v1/auth/me/password"],
    ["POST", "/api/v1/auth/me/email"],
    ["POST", "/api/v1/auth/me/email/confirm"],
    ["DELETE", "/api/v1/auth/me/avatar"],
    ["POST", "/api/v1/vendor/staff"],
    ["POST", "/api/v1/vendor/staff/invitations"],
    ["POST", "/api/v1/vendor/application/resubmit"],
    ["POST", "/api/v1/business/invitations/accept"],
    ["POST", "/api/v1/support/cases"],
    ["POST", "/api/v1/careers/applications"],
    ["POST", "/api/v1/auth/me/password/"],
  ]) {
    assert.equal(demoRefusal(m, p, on)?.code, "DEMO_LOCKED", `${m} ${p}`);
    assert.equal(demoRefusal(m, p, off)?.code, "DEMO_LOCKED", `${m} ${p} (off)`);
  }
});

test("lookalike paths are not mistaken for locked or allowed ones", () => {
  assert.equal(demoRefusal("POST", "/api/v1/vendor/staffing", on), null);
  assert.equal(demoRefusal("POST", "/api/v1/presence/beat/extra", off)?.code, "DEMO_READ_ONLY");
  assert.equal(demoRefusal("POST", "/api/v1/auth/meeting", on), null);
});

test("isDemoEmail accepts only the @example.com domain", () => {
  assert.equal(isDemoEmail("jean@example.com"), true);
  assert.equal(isDemoEmail("Jean@EXAMPLE.COM"), true);
  assert.equal(isDemoEmail("platformtest+1@example.test"), false);
  assert.equal(isDemoEmail("jean@example.com.evil.rw"), false);
  assert.equal(isDemoEmail("jean@notexample.org"), false);
  assert.equal(isDemoEmail(null), false);
});

test("demo shops keep their public name, phone and location", () => {
  assert.deepEqual([...DEMO_LOCKED_SHOP_FIELDS].sort(), ["location", "phone", "shop_name"]);
});

test("parseIdList accepts arrays and text, dedupes and sorts", () => {
  assert.deepEqual(parseIdList("220, 218 219;218", 500), { ids: [218, 219, 220] });
  assert.deepEqual(parseIdList([5, "3", 5], 500), { ids: [3, 5] });
  assert.deepEqual(parseIdList("", 500), { ids: [] });
  assert.deepEqual(parseIdList([], 500), { ids: [] });
});

test("parseIdList refuses anything that isn't a list of positive whole ids", () => {
  for (const bad of ["218, abc", "-1", "0", "1.5", [1.5], [0], ["2147483648"], null, 42, { a: 1 }, "1e3"]) {
    assert.ok(parseIdList(bad, 500).error, JSON.stringify(bad));
  }
  assert.ok(parseIdList("1 2 3", 2).error, "more than max");
});

// ── Fail-safe demo directory (utils/demoDirectory.js) ──
import { createDemoDirectory, DemoStatusUnavailable } from "../../src/utils/demoDirectory.js";

function fakeDirectory({ ids = [10, 11], demoUsers = [10, 11], shops = [{ id: 100, user_id: 10 }], edits = false } = {}) {
  const state = { ids, demoUsers, shops, edits, failIds: false, failUsers: false, failShops: false, failEdits: false, reads: 0, clock: 1_000_000, stale: 0 };
  const dir = createDemoDirectory({
    ttlMs: 30_000,
    now: () => state.clock,
    onStale: () => state.stale++,
    readIds: async () => { state.reads++; if (state.failIds) throw new Error("db down"); return state.ids; },
    readEdits: async () => { if (state.failEdits) throw new Error("db down"); return state.edits; },
    findDemoUsers: async (list) => { if (state.failUsers) throw new Error("db down"); return state.demoUsers.filter((u) => list.includes(u)); },
    findShops: async (users) => { if (state.failShops) throw new Error("db down"); return state.shops.filter((s) => users.includes(s.user_id)); },
  });
  return { dir, state, expire: () => (state.clock += 31_000) };
}

test("directory: a first read that fails throws DemoStatusUnavailable (never 'no demo accounts')", async () => {
  const { dir, state } = fakeDirectory();
  state.failIds = true;
  await assert.rejects(dir.accountIds(), (e) => e instanceof DemoStatusUnavailable && e.code === "DEMO_STATUS_UNAVAILABLE" && e.statusCode === 503);
  await assert.rejects(dir.isDemoUser(10), DemoStatusUnavailable);
  await assert.rejects(dir.vendorIds(), DemoStatusUnavailable);
});

test("directory: a failed account or shop lookup on the first read also throws", async () => {
  for (const flag of ["failUsers", "failShops"]) {
    const { dir, state } = fakeDirectory();
    state[flag] = true;
    await assert.rejects(dir.accountIds(), DemoStatusUnavailable, flag);
  }
});

test("directory: a failed refresh keeps the last-known-good list", async () => {
  const { dir, state, expire } = fakeDirectory();
  assert.deepEqual([...(await dir.accountIds())], [10, 11]);
  assert.deepEqual([...(await dir.vendorIds())], [100]);
  for (const flag of ["failIds", "failUsers", "failShops"]) {
    state[flag] = true;
    expire();
    assert.equal(await dir.isDemoUser(10), true, `${flag}: still demo`);
    assert.deepEqual([...(await dir.vendorIds())], [100], `${flag}: shops kept`);
    state[flag] = false;
  }
  assert.ok(state.stale >= 3, "each stale use is reported");
});

test("directory: last-known-good survives many failed refreshes, however long", async () => {
  const { dir, state, expire } = fakeDirectory();
  await dir.load();
  state.failIds = true;
  for (let i = 0; i < 20; i++) {
    expire();
    assert.equal(await dir.isDemoUser(11), true);
  }
});

test("directory: a successful refresh replaces the list (including emptying it on purpose)", async () => {
  const { dir, state, expire } = fakeDirectory();
  await dir.load();
  state.ids = [];
  expire();
  assert.equal((await dir.accountIds()).size, 0, "an Owner-emptied list is honoured once read successfully");
  state.ids = [11];
  expire();
  assert.deepEqual([...(await dir.accountIds())], [11]);
});

test("directory: a malformed stored value counts as a failure, not an empty list", async () => {
  for (const bad of [null, "10,11", [10, "x"], [0], { a: 1 }, [1.5]]) {
    const { dir, state, expire } = fakeDirectory();
    state.ids = bad;
    await assert.rejects(dir.accountIds(), DemoStatusUnavailable, JSON.stringify(bad));
    state.ids = [10];
    await dir.load();
    state.ids = bad;
    expire();
    assert.equal(await dir.isDemoUser(10), true, `kept after ${JSON.stringify(bad)}`);
  }
});

test("directory: only listed ids that qualify as demo count", async () => {
  const { dir } = fakeDirectory({ ids: [10, 11, 12], demoUsers: [10, 11] });
  assert.equal(await dir.isDemoUser(12), false);
  assert.equal(await dir.isDemoUser("10"), true);
});

test("directory: within the cache time no extra reads happen; concurrent refreshes share one read", async () => {
  const { dir, state, expire } = fakeDirectory();
  await dir.load();
  const after1 = state.reads;
  await dir.load();
  await dir.isDemoUser(10);
  assert.equal(state.reads, after1);
  expire();
  await Promise.all([dir.load(), dir.load(), dir.load()]);
  assert.equal(state.reads, after1 + 1);
});

test("directory: demo edits — unknown means OFF; a failed refresh keeps the last value", async () => {
  const { dir, state, expire } = fakeDirectory({ edits: true });
  state.failEdits = true;
  assert.equal(await dir.editsEnabled(), false, "never read → read-only");
  state.failEdits = false;
  assert.equal(await dir.editsEnabled(), true);
  state.failEdits = true;
  expire();
  assert.equal(await dir.editsEnabled(), true, "kept");
  state.failEdits = false;
  state.edits = "yes";
  expire();
  assert.equal(await dir.editsEnabled(), true, "a malformed value keeps the last good one");
  const fresh = fakeDirectory({ edits: "yes" });
  assert.equal(await fresh.dir.editsEnabled(), false, "a malformed first value → read-only");
});
