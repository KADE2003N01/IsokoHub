<script setup>
// /products: every listing on IsokoHub (products, services and menu items) across all businesses,
// without opening a shop first. Filters live in the URL (?q=&sector=&kind=&min=&max=&sort=&vendor=)
// so category links, sharing and Back work. Data: GET /products (server-side filtering + paging).
import { computed, ref, watch } from "vue";
import ChipRail from "../../components/ui/ChipRail.vue";
import { useRoute, useRouter } from "vue-router";
import api, { errMsg } from "../../composables/useApi.js";
import { SECTORS, sectorByKey } from "../../lib/marketplace.js";
import ProductCard from "../../components/shop/ProductCard.vue";
import PageSpot from "../../components/site/PageSpot.vue";

const PAGE = 24;
const route = useRoute();
const router = useRouter();

const items = ref([]);
const total = ref(0);
const loading = ref(false);
const loadingMore = ref(false);
const error = ref("");
const q = ref(String(route.query.q || ""));

const filters = computed(() => ({
  q: String(route.query.q || ""),
  sector: sectorByKey(String(route.query.sector || "")) ? String(route.query.sector) : "",
  kind: ["PRODUCT", "SERVICE"].includes(route.query.kind) ? route.query.kind : "",
  min: /^\d+$/.test(route.query.min || "") ? route.query.min : "",
  max: /^\d+$/.test(route.query.max || "") ? route.query.max : "",
  sort: ["new", "price_asc", "price_desc", "name", "popular"].includes(route.query.sort) ? route.query.sort : "new",
  vendor: /^\d+$/.test(route.query.vendor || "") ? route.query.vendor : "",
  available: route.query.available === "1" ? "1" : "",
}));
const sector = computed(() => sectorByKey(filters.value.sector));
const narrowed = computed(() => Object.entries(filters.value).some(([k, v]) => v && k !== "sort"));

function setQuery(patch) {
  const next = { ...route.query, ...patch };
  for (const k of Object.keys(next)) if (next[k] === "" || next[k] == null) delete next[k];
  router.replace({ query: next });
}
let typing;
watch(q, (v) => {
  clearTimeout(typing);
  typing = setTimeout(() => v.trim() !== filters.value.q && setQuery({ q: v.trim() }), 300);
});
watch(() => route.query.q, (v) => (q.value = String(v || "")));

const params = (skip) => Object.fromEntries(Object.entries({ ...filters.value, take: PAGE, skip }).filter(([, v]) => v !== ""));

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const { data } = await api.get("/products", { params: params(0) });
    items.value = data.items;
    total.value = data.total;
  } catch (e) {
    error.value = errMsg(e);
    items.value = [];
  } finally {
    loading.value = false;
  }
}
async function more() {
  loadingMore.value = true;
  try {
    const { data } = await api.get("/products", { params: params(items.value.length) });
    items.value = [...items.value, ...data.items];
    total.value = data.total;
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    loadingMore.value = false;
  }
}
watch(filters, load, { immediate: true, deep: true });
watch(sector, (s) => (document.title = `${s ? `${s.label} products` : "Products & services"} · IsokoHub`), { immediate: true });

const minInput = ref(filters.value.min);
const maxInput = ref(filters.value.max);
watch(() => [filters.value.min, filters.value.max], ([a, b]) => ((minInput.value = a), (maxInput.value = b)));
const applyPrice = () => setQuery({ min: String(minInput.value || "").replace(/\D/g, ""), max: String(maxInput.value || "").replace(/\D/g, "") });
</script>

<template>
  <div class="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
    <p class="eyebrow">Marketplace</p>
    <h1 class="display mt-1 text-[2.1rem] font-semibold leading-tight sm:text-[2.6rem]">{{ sector ? sector.label : "Products & services" }}</h1>
    <p class="mt-1 max-w-2xl text-ink-2">
      {{ sector ? sector.blurb : "Everything businesses on IsokoHub list, from furniture and phones to meals and repairs. Each listing links to the business that offers it." }}
    </p>

    <PageSpot spot="products.top" class="mt-6" />

    <div class="mt-6 flex flex-col gap-2 lg:flex-row">
      <label class="relative flex-1">
        <span class="sr-only">Search products and services</span>
        <svg class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <input v-model="q" type="search" class="field h-11 pl-9" placeholder="Search by name, description or business" />
      </label>
      <select class="field h-11 lg:w-48" aria-label="Listing type" :value="filters.kind" @change="setQuery({ kind: $event.target.value })">
        <option value="">Products and services</option>
        <option value="PRODUCT">Products only</option>
        <option value="SERVICE">Services only</option>
      </select>
      <select class="field h-11 lg:w-52" aria-label="Sort" :value="filters.sort" @change="setQuery({ sort: $event.target.value === 'new' ? '' : $event.target.value })">
        <option value="new">Newest first</option>
        <option value="price_asc">Price: low to high</option>
        <option value="price_desc">Price: high to low</option>
        <option value="name">Name A–Z</option>
        <option value="popular">Most ordered (last 30 days)</option>
      </select>
    </div>

    <ChipRail class="mt-3" label="Category" :active="filters.sector">
      <template #pinned>
        <button class="chip" :class="!filters.sector && 'chip-on'" :aria-pressed="!filters.sector" @click="setQuery({ sector: '' })">All categories</button>
      </template>
      <button v-for="s in SECTORS" :key="s.key" class="chip" :class="filters.sector === s.key && 'chip-on'" :aria-pressed="filters.sector === s.key" @click="setQuery({ sector: filters.sector === s.key ? '' : s.key })">{{ s.short }}</button>
    </ChipRail>

    <form class="mt-3 flex flex-wrap items-end gap-2 text-sm" @submit.prevent="applyPrice">
      <label class="flex flex-col"><span class="text-xs text-muted">Min price (RWF)</span><input v-model="minInput" inputmode="numeric" class="field h-9 w-32" /></label>
      <label class="flex flex-col"><span class="text-xs text-muted">Max price (RWF)</span><input v-model="maxInput" inputmode="numeric" class="field h-9 w-32" /></label>
      <button class="btn btn-outline btn-sm h-9">Apply</button>
      <label class="ml-1 flex h-9 items-center gap-2"><input type="checkbox" class="accent-forest" :checked="filters.available === '1'" @change="setQuery({ available: $event.target.checked ? '1' : '' })" /> Available now</label>
      <button v-if="narrowed" type="button" class="link ml-auto h-9" @click="router.replace({ query: {} })">Clear filters</button>
    </form>

    <p v-if="filters.sort === 'popular'" class="mt-4 rounded-md bg-paper-2 px-3 py-2 text-sm text-ink-2">Ranked by real units ordered in the last 30 days (cancelled orders excluded). Listings with no orders yet aren't shown in this view.</p>

    <div v-if="error" role="alert" class="mt-6 rounded-md bg-danger-soft px-4 py-3 text-sm text-danger">
      {{ error }} <button class="link ml-2" @click="load">Try again</button>
    </div>

    <div v-if="loading" class="mt-8 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4" aria-busy="true" aria-label="Loading products">
      <div v-for="n in 8" :key="n"><div class="skeleton aspect-square rounded-xl" /><div class="skeleton mt-3 h-4 w-3/4" /><div class="skeleton mt-2 h-4 w-1/3" /></div>
    </div>

    <template v-else-if="!error">
      <p class="mt-6 text-sm text-muted" aria-live="polite">{{ total }} {{ total === 1 ? "listing" : "listings" }}</p>
      <div v-if="items.length" class="mt-4 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4">
        <ProductCard v-for="i in items" :key="i.id" :item="i" :show-sales="filters.sort === 'popular'" />
      </div>
      <div v-else class="mt-6 rounded-2xl border border-dashed border-line-3 px-6 py-14 text-center">
        <p class="display text-2xl font-semibold">{{ narrowed || filters.sort === "popular" ? "Nothing matches yet" : "No listings yet" }}</p>
        <p class="mx-auto mt-2 max-w-md text-sm text-muted">
          <template v-if="filters.sort === 'popular'">Nothing has been ordered in the last 30 days{{ narrowed ? " with these filters" : "" }}.</template>
          <template v-else-if="sector">No business in {{ sector.label.toLowerCase() }} has listed anything yet.</template>
          <template v-else>Try a broader search or another category.</template>
        </p>
        <div class="mt-5 flex flex-wrap justify-center gap-2">
          <RouterLink :to="{ name: 'shops', query: sector ? { sector: sector.key } : {} }" class="btn btn-outline btn-sm">Browse businesses</RouterLink>
          <RouterLink to="/register" class="btn btn-brand btn-sm">List your business</RouterLink>
        </div>
      </div>
      <div v-if="items.length < total" class="mt-10 text-center">
        <button class="btn btn-outline" :disabled="loadingMore" @click="more">{{ loadingMore ? "Loading…" : `Show more (${total - items.length} left)` }}</button>
      </div>
    </template>
    <PageSpot spot="products.bottom" class="mt-12" />
  </div>
</template>
