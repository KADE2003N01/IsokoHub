// DB-free checks for the demo baseline and restore plan (src/utils/demoBaseline.js).
import test from "node:test";
import assert from "node:assert/strict";
import { buildBaseline, checkBaseline, planRestore, applyToState, ARCHIVED } from "../../src/utils/demoBaseline.js";

const account = (id, over = {}) => ({ id, email: `demo${id}@example.com`, name: `Demo ${id}`, phone: "0700000000", avatar_url: null, avatar_file_id: null, avatar_storage_provider: null, password_hash: "$2a$12$never", token_version: 3, ...over });
const shop = (id, userId, over = {}) => ({
  id, user_id: userId, shop_name: `Demo shop ${id}`, description: "A demo shop", cuisine: "Bakery", location: "Kigali", phone: "0700000001", is_open: true,
  image_url: `https://ik.example/logo-${id}.jpg`, image_file_id: `logo-${id}`, image_storage_provider: "imagekit", cover_url: `https://ik.example/cover-${id}.jpg`, cover_file_id: `cover-${id}`, cover_storage_provider: "imagekit",
  opens_at: "07:00", closes_at: "20:00", prep_minutes: 15, slot_capacity: 8, fixed_hours: true, pickup_slots: true, pickup_arranged: false, delivery_arranged: false, lead_days: null,
  approval_status: "APPROVED", identity_verified_at: "2026-12-16", ...over,
});
const item = (id, vendorId, over = {}) => ({ id, vendor_id: vendorId, name: `Item ${id}`, description: null, price: 1000, category: "Bread", image_url: `https://ik.example/item-${id}.jpg`, image_file_id: `item-${id}`, image_storage_provider: "imagekit", is_available: true, is_archived: false, kind: "PRODUCT", showcase_position: null, ...over });

function world() {
  const accounts = [account(659), account(660)];
  const shops = [{ ...shop(218, 659), items: [item(1, 218, { showcase_position: 1 }), item(2, 218)] }, { ...shop(219, 660), items: [item(3, 219)] }];
  const baseline = buildBaseline({ accountIds: [659, 660], accounts, shops, exportedAt: "2026-12-21T00:00:00Z" });
  const current = () => ({
    demoAccountIds: new Set([659, 660]),
    accounts: new Map(accounts.map((a) => [a.id, { ...a }])),
    shops: new Map(shops.map(({ items, ...s }) => [s.id, { ...s }])),
    items: new Map(shops.flatMap((s) => s.items).map((i) => [i.id, { ...i }])),
  });
  return { baseline, current };
}

test("the baseline never holds password hashes, tokens or platform decisions", () => {
  const { baseline } = world();
  const text = JSON.stringify(baseline);
  for (const f of ["password_hash", "token_version", "approval_status", "identity_verified_at"]) assert.ok(!text.includes(f), f);
  assert.equal(checkBaseline(baseline), baseline);
});

test("export refuses accounts that aren't demo, and shops they don't own", () => {
  assert.throws(() => buildBaseline({ accountIds: [1], accounts: [account(1, { email: "real@gmail.com" })], shops: [] }), /not a demo account/);
  assert.throws(() => buildBaseline({ accountIds: [1], accounts: [account(2)], shops: [] }), /not a demo account/);
  assert.throws(() => buildBaseline({ accountIds: [659], accounts: [account(659)], shops: [shop(5, 999)] }), /not owned by a demo account/);
});

test("a changed or tampered baseline file is refused", () => {
  const { baseline } = world();
  const tampered = structuredClone(baseline);
  tampered.shops[0].phone = "0788999999";
  assert.throws(() => checkBaseline(tampered), /checksum/);
  assert.throws(() => checkBaseline({ ...baseline, format: "other" }), /Not a/);
});

test("an untouched marketplace needs no changes", () => {
  const { baseline, current } = world();
  const plan = planRestore(baseline, current());
  assert.equal(plan.summary.total, 0);
  assert.equal(plan.newImages.length, 0);
});

test("demonstration edits are put back, and a second restore changes nothing", () => {
  const { baseline, current } = world();
  const now = current();
  Object.assign(now.shops.get(218), { description: "Edited in a demo", opens_at: "09:00", fixed_hours: false, image_url: "https://ik.example/new-logo.jpg", image_file_id: "new-logo" });
  Object.assign(now.accounts.get(659), { name: "Changed", avatar_url: "https://ik.example/new-avatar.jpg", avatar_file_id: "new-avatar" });
  Object.assign(now.items.get(1), { price: 5, showcase_position: null, image_url: "https://ik.example/new-item.jpg", image_file_id: "new-item" });
  Object.assign(now.items.get(2), ARCHIVED); // the vendor deleted it during the demo
  now.items.set(99, item(99, 218, { name: "Added during demo", showcase_position: 2 }));
  const plan = planRestore(baseline, now);
  assert.equal(plan.summary.shopsChanged, 1);
  assert.equal(plan.summary.accountsChanged, 1);
  assert.equal(plan.summary.itemsChanged, 2, "edited item + revived deleted item");
  assert.equal(plan.summary.addedItemsArchived, 1);
  const urls = plan.newImages.map((i) => i.url).sort();
  assert.deepEqual(urls, ["https://ik.example/item-99.jpg", "https://ik.example/new-avatar.jpg", "https://ik.example/new-item.jpg", "https://ik.example/new-logo.jpg"], "new images are reported, not deleted");
  applyToState(plan, now);
  assert.equal(now.shops.get(218).opens_at, "07:00");
  assert.equal(now.items.get(1).showcase_position, 1, "slideshow place restored");
  assert.equal(now.items.get(2).is_archived, false, "deleted item revived");
  assert.ok(now.items.has(99), "added item kept (never deleted)…");
  assert.deepEqual([now.items.get(99).is_archived, now.items.get(99).is_available, now.items.get(99).showcase_position], [true, false, null], "…but archived and out of the slideshow");
  const again = planRestore(baseline, now);
  assert.equal(again.summary.total, 0, "idempotent");
});

test("an item that no longer exists at all is recreated with its original id", () => {
  const { baseline, current } = world();
  const now = current();
  now.items.delete(3);
  const plan = planRestore(baseline, now);
  assert.deepEqual(plan.changes.map((c) => [c.kind, c.id, c.data?.vendor_id]), [["item.recreate", 3, 219]]);
  applyToState(plan, now);
  assert.equal(planRestore(baseline, now).summary.total, 0);
});

test("restore is refused (nothing planned) unless every account and shop is still positively demo", () => {
  const cases = {
    "removed from the setting": (c) => c.demoAccountIds.delete(659),
    "email changed": (c) => (c.accounts.get(659).email = "someone@gmail.com"),
    "account gone": (c) => c.accounts.delete(660),
    "shop gone": (c) => c.shops.delete(219),
    "shop moved to another owner": (c) => (c.shops.get(218).user_id = 1),
    "item moved to a genuine shop": (c) => (c.items.get(1).vendor_id = 5),
  };
  for (const [label, mutate] of Object.entries(cases)) {
    const { baseline, current } = world();
    const now = current();
    mutate(now);
    const plan = planRestore(baseline, now);
    assert.ok(plan.refused?.length, label);
    assert.equal(plan.changes, undefined, `${label}: no changes planned`);
  }
});

test("only baseline shops are touched: other shops' items are never planned", () => {
  const { baseline, current } = world();
  const now = current();
  now.items.set(500, item(500, 777, { name: "Genuine shop item" }));
  const plan = planRestore(baseline, now);
  assert.ok(!plan.changes.some((c) => c.id === 500));
});
