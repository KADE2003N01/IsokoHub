// The public business list (GET /vendors), shared by the home page, /shops, /categories and
// the footer so they agree and don't each fetch it. Refetched when older than a minute, and
// after sign-in/out (favourites are per customer).
import { ref, computed, watch } from "vue";
import api, { errMsg } from "./useApi.js";
import { useAuthStore } from "../stores/auth.js";
import { SECTORS, groupBySector } from "../lib/marketplace.js";

const vendors = ref([]);
const loading = ref(false);
const loaded = ref(false);
const error = ref("");
let fetchedAt = 0;
let inflight = null;
let watching = false;

async function load(force = false) {
  if (inflight) return inflight;
  if (!force && loaded.value && Date.now() - fetchedAt < 60_000) return vendors.value;
  loading.value = true;
  error.value = "";
  inflight = api
    .get("/vendors")
    .then(({ data }) => {
      vendors.value = data.vendors;
      loaded.value = true;
      fetchedAt = Date.now();
      return vendors.value;
    })
    .catch((e) => {
      error.value = errMsg(e);
      return vendors.value;
    })
    .finally(() => {
      loading.value = false;
      inflight = null;
    });
  return inflight;
}

// Public item categories (GET /menu/categories), fetched once per page load.
const categories = ref([]);
let categoriesInflight = null;
function loadCategories() {
  if (categories.value.length) return Promise.resolve(categories.value);
  categoriesInflight ||= api
    .get("/menu/categories")
    .then(({ data }) => (categories.value = data.categories))
    .catch(() => categories.value)
    .finally(() => (categoriesInflight = null));
  return categoriesInflight;
}

const groups = computed(() => groupBySector(vendors.value));
const counts = computed(() => Object.fromEntries([...groups.value].map(([k, list]) => [k, list.length])));
/** Sectors with businesses first (most first), then the empty ones, in their defined order. */
const sectorsByCount = computed(() =>
  [...SECTORS].sort((a, b) => (counts.value[b.key] || 0) - (counts.value[a.key] || 0) || SECTORS.indexOf(a) - SECTORS.indexOf(b)),
);

export function useMarketplace() {
  if (!watching) {
    watching = true;
    const auth = useAuthStore();
    watch(() => auth.user?.id, () => loaded.value && load(true));
  }
  return { vendors, loading, loaded, error, load, groups, counts, sectorsByCount, categories, loadCategories };
}
