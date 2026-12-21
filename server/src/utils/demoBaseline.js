// IsokoHub demo marketplace baseline: what the demo shops looked like when approved, and the
// plan that puts them back. Pure (no database, no environment): scripts/demo-baseline.js reads
// and writes the database; the unit tests use plain objects.
//
// What a baseline holds (and nothing else):
//   accounts: the demo owners' public profile fields (name, phone, avatar) and their email, which
//             is used only to identify the account. Never a password hash, token or session.
//   shops:    the fields a demo vendor can change (details, opening hours, fulfilment, logo and
//             cover image links) and every item with its fields, image link and slideshow place.
// Approval, verification, suspension and ratings are platform decisions: never in the baseline,
// never changed by a restore.
//
// Restore rules (planRestore):
//   - Positive identification first: every baseline account must still be a demo account now
//     (listed in demo.account_ids AND an @example.com email) with the same email, and every
//     baseline shop must still belong to the same demo account. If anything fails, the whole
//     restore is refused and nothing is planned.
//   - Changed fields go back to the baseline value.
//   - Baseline items that were removed (archived) come back; one that no longer exists at all is
//     recreated with its original id.
//   - Items added during a demonstration are never deleted (orders may refer to them): they are
//     archived, made unavailable and taken out of the slideshow, exactly like a vendor's delete.
//   - Images are links: the baseline link is put back. Images uploaded during a demonstration are
//     never deleted; they are listed in the plan (newImages) for the Owner to review.
//   - Running the plan twice makes no further change (the second plan is empty).
import crypto from "node:crypto";
import { isDemoEmail } from "./demoRules.js";

export const BASELINE_FORMAT = "isokohub-demo-baseline/1";
export const ACCOUNT_FIELDS = ["name", "phone", "avatar_url", "avatar_file_id", "avatar_storage_provider"];
export const SHOP_FIELDS = [
  "shop_name", "description", "cuisine", "location", "phone", "is_open",
  "image_url", "image_file_id", "image_storage_provider", "cover_url", "cover_file_id", "cover_storage_provider",
  "opens_at", "closes_at", "prep_minutes", "slot_capacity", "fixed_hours", "pickup_slots", "pickup_arranged", "delivery_arranged", "lead_days",
];
export const ITEM_FIELDS = ["name", "description", "price", "category", "image_url", "image_file_id", "image_storage_provider", "is_available", "is_archived", "kind", "showcase_position"];
const IMAGE_FIELDS = { avatar_url: "avatar_file_id", image_url: "image_file_id", cover_url: "cover_file_id" };
/** What a vendor's own delete does (routes/vendor.js DELETE /menu/:id). */
export const ARCHIVED = { is_archived: true, is_available: false, showcase_position: null };

const pick = (row, fields) => Object.fromEntries(fields.map((f) => [f, row[f] ?? null]));
const same = (a, b) => (a ?? null) === (b ?? null);

/** Stable JSON (sorted keys) for the checksum. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
const checksumOf = (body) => crypto.createHash("sha256").update(canonical(body)).digest("hex");

/**
 * accounts: [{ id, email, ...ACCOUNT_FIELDS }]; shops: [{ id, user_id, ...SHOP_FIELDS, items: [{ id, ...ITEM_FIELDS }] }].
 * Only the listed fields are kept, whatever else the rows carry.
 */
export function buildBaseline({ accountIds, accounts, shops, database = null, exportedAt = new Date().toISOString() }) {
  const ids = [...new Set(accountIds)].sort((a, b) => a - b);
  for (const a of accounts) {
    if (!ids.includes(a.id) || !isDemoEmail(a.email)) throw new Error(`Account #${a.id} is not a demo account; refusing to export it.`);
  }
  for (const s of shops) {
    if (!accounts.some((a) => a.id === s.user_id)) throw new Error(`Shop #${s.id} is not owned by a demo account; refusing to export it.`);
  }
  const body = {
    accountIds: ids,
    accounts: accounts.map((a) => ({ id: a.id, email: a.email, ...pick(a, ACCOUNT_FIELDS) })).sort((x, y) => x.id - y.id),
    shops: shops
      .map((s) => ({ id: s.id, user_id: s.user_id, ...pick(s, SHOP_FIELDS), items: (s.items || []).map((i) => ({ id: i.id, ...pick(i, ITEM_FIELDS) })).sort((x, y) => x.id - y.id) }))
      .sort((x, y) => x.id - y.id),
  };
  return { format: BASELINE_FORMAT, exportedAt, database, ...body, checksum: checksumOf(body) };
}

/** Throws unless this is an untouched baseline file of this format. */
export function checkBaseline(b) {
  if (!b || b.format !== BASELINE_FORMAT) throw new Error(`Not a ${BASELINE_FORMAT} file.`);
  const body = { accountIds: b.accountIds, accounts: b.accounts, shops: b.shops };
  if (checksumOf(body) !== b.checksum) throw new Error("The baseline file was changed after export (checksum mismatch). Refusing to use it.");
  const forbidden = JSON.stringify(body).match(/"(password_hash|token_hash|totp|secret|token_version)"/);
  if (forbidden) throw new Error(`The baseline file holds a field it must never hold (${forbidden[1]}).`);
  return b;
}

const diff = (current, target, fields) => {
  const out = {};
  for (const f of fields) if (!same(current[f], target[f])) out[f] = { from: current[f] ?? null, to: target[f] ?? null };
  return out;
};
const newImagesIn = (where, changes) =>
  Object.entries(IMAGE_FIELDS)
    .filter(([url]) => changes[url] && changes[url].from)
    .map(([url, fileId]) => ({ where, field: url, url: changes[url].from, fileId: changes[fileId]?.from ?? null }));

/**
 * baseline: a checked baseline.
 * current: {
 *   demoAccountIds: Set of ids that are demo accounts NOW (setting AND @example.com),
 *   accounts: Map id → { id, email, ...ACCOUNT_FIELDS },
 *   shops: Map id → { id, user_id, ...SHOP_FIELDS },
 *   items: Map id → { id, vendor_id, ...ITEM_FIELDS }  (every item of the baseline shops, plus any baseline item id found elsewhere),
 * }
 * Returns { refused: [reasons] } or { changes: [...], newImages: [...], summary }.
 */
export function planRestore(baseline, current) {
  const refused = [];
  const shopIds = new Set(baseline.shops.map((s) => s.id));
  for (const a of baseline.accounts) {
    const now = current.accounts.get(a.id);
    if (!now) refused.push(`Account #${a.id} no longer exists.`);
    else if (!current.demoAccountIds.has(a.id)) refused.push(`Account #${a.id} is not a demo account now (not in demo.account_ids, or not @example.com).`);
    else if (!isDemoEmail(now.email) || String(now.email).toLowerCase() !== String(a.email).toLowerCase()) refused.push(`Account #${a.id}'s email changed since the baseline.`);
  }
  for (const s of baseline.shops) {
    const now = current.shops.get(s.id);
    if (!now) refused.push(`Shop #${s.id} no longer exists.`);
    else if (now.user_id !== s.user_id) refused.push(`Shop #${s.id} now belongs to another account.`);
    for (const i of s.items) {
      const item = current.items.get(i.id);
      if (item && item.vendor_id !== s.id) refused.push(`Item #${i.id} now belongs to another shop (#${item.vendor_id}).`);
    }
  }
  if (refused.length) return { refused };

  const changes = [];
  const newImages = [];
  for (const a of baseline.accounts) {
    const d = diff(current.accounts.get(a.id), a, ACCOUNT_FIELDS);
    if (Object.keys(d).length) {
      changes.push({ kind: "account.update", id: a.id, fields: d });
      newImages.push(...newImagesIn(`account #${a.id}`, d));
    }
  }
  for (const s of baseline.shops) {
    const d = diff(current.shops.get(s.id), s, SHOP_FIELDS);
    if (Object.keys(d).length) {
      changes.push({ kind: "shop.update", id: s.id, fields: d });
      newImages.push(...newImagesIn(`shop #${s.id}`, d));
    }
    const known = new Set(s.items.map((i) => i.id));
    for (const i of s.items) {
      const item = current.items.get(i.id);
      if (!item) {
        changes.push({ kind: "item.recreate", id: i.id, shopId: s.id, data: { id: i.id, vendor_id: s.id, ...pick(i, ITEM_FIELDS) } });
        continue;
      }
      const di = diff(item, i, ITEM_FIELDS);
      if (Object.keys(di).length) {
        changes.push({ kind: "item.update", id: i.id, shopId: s.id, fields: di });
        newImages.push(...newImagesIn(`item #${i.id}`, di));
      }
    }
    // Items added during a demonstration: archived (never deleted).
    for (const item of current.items.values()) {
      if (item.vendor_id !== s.id || known.has(item.id)) continue;
      const da = diff(item, ARCHIVED, Object.keys(ARCHIVED));
      if (Object.keys(da).length) changes.push({ kind: "item.archive", id: item.id, shopId: s.id, fields: da });
      if (item.image_url) newImages.push({ where: `added item #${item.id}`, field: "image_url", url: item.image_url, fileId: item.image_file_id ?? null });
    }
  }
  const count = (k) => changes.filter((c) => c.kind === k).length;
  return {
    changes,
    newImages,
    summary: {
      shops: baseline.shops.length,
      accountsChanged: count("account.update"),
      shopsChanged: count("shop.update"),
      itemsChanged: count("item.update"),
      itemsRecreated: count("item.recreate"),
      addedItemsArchived: count("item.archive"),
      newImages: newImages.length,
      total: changes.length,
    },
  };
}

/** Applies a plan to plain in-memory state (the unit tests; the script applies it to the database). */
export function applyToState(plan, current) {
  for (const c of plan.changes) {
    const set = (row) => { for (const [f, v] of Object.entries(c.fields)) row[f] = v.to; };
    if (c.kind === "account.update") set(current.accounts.get(c.id));
    else if (c.kind === "shop.update") set(current.shops.get(c.id));
    else if (c.kind === "item.update" || c.kind === "item.archive") set(current.items.get(c.id));
    else if (c.kind === "item.recreate") current.items.set(c.id, { ...c.data });
  }
  return current;
}
