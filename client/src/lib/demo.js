// IsokoHub demo shops: shops (and their items) that are demonstration data, not genuine
// businesses. The server decides which they are (GET /marketplace/demo) and enforces the rules;
// this file only lets the pages label them. Loaded once per page load, refreshed at most every
// 30 seconds when a page asks again.
import { ref } from "vue";
import api from "../composables/useApi.js";

const ids = ref(new Set());
let loadedAt = 0;
let pending = null;

export function loadDemoShops() {
  if (pending) return pending;
  if (loadedAt && Date.now() - loadedAt < 30_000) return Promise.resolve(ids.value);
  pending = api
    .get("/marketplace/demo")
    .then(({ data }) => {
      ids.value = new Set((data?.vendorIds || []).map(Number));
      loadedAt = Date.now();
      return ids.value;
    })
    .catch(() => ids.value) // keep the last known list; the server still enforces the rules
    .finally(() => (pending = null));
  return pending;
}

/** True when this shop id is an IsokoHub demo shop. Reactive: re-renders once the list loads. */
export function isDemoShop(vendorId) {
  if (!loadedAt && !pending) loadDemoShops();
  return vendorId != null && ids.value.has(Number(vendorId));
}

export const DEMO_SHOP_NOTE = "Demo shop: it shows how IsokoHub works. It isn't a real business, so its items can't be ordered.";
