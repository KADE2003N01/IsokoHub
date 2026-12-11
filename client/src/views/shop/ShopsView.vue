<script setup>
// /shops: browse every business on IsokoHub, by category, with search, "open now" and sort.
// Filters live in the URL (?sector=&q=&open=1&sort=) so category links and Back work.
import { computed, onMounted, ref, watch } from "vue";
import ChipRail from "../../components/ui/ChipRail.vue";
import { useRoute, useRouter } from "vue-router";
import { withinHours } from "../../lib/format.js";
import { SECTORS, OTHER_SECTOR, sectorByKey, sectorOf, sectorImage } from "../../lib/marketplace.js";
import { useMarketplace } from "../../composables/useMarketplace.js";
import { useAuthStore } from "../../stores/auth.js";
import ShopCard from "../../components/shop/ShopCard.vue";
import PageSpot from "../../components/site/PageSpot.vue";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const market = useMarketplace();

const q = ref(String(route.query.q || ""));
const sectorKey = computed(() => (sectorByKey(String(route.query.sector || "")) ? String(route.query.sector) : ""));
const sector = computed(() => sectorByKey(sectorKey.value));
const openOnly = computed(() => route.query.open === "1");
const sort = computed(() => String(route.query.sort || "recommended"));

function setQuery(patch) {
  const next = { ...route.query, ...patch };
  for (const k of Object.keys(next)) if (next[k] === "" || next[k] == null) delete next[k];
  router.replace({ query: next });
}
watch(() => route.query.q, (v) => (q.value = String(v || "")));
let typing;
watch(q, (v) => {
  clearTimeout(typing);
  typing = setTimeout(() => v !== String(route.query.q || "") && setQuery({ q: v.trim() }), 250);
});

const live = (v) => v.is_open && withinHours(v);
const chips = computed(() => [
  ...SECTORS.map((s) => ({ ...s, count: market.counts.value[s.key] || 0 })),
  ...(market.counts.value.other ? [{ ...OTHER_SECTOR, count: market.counts.value.other }] : []),
]);

const shown = computed(() => {
  let list = market.vendors.value;
  if (sectorKey.value) list = list.filter((v) => sectorOf(v).key === sectorKey.value);
  if (openOnly.value) list = list.filter(live);
  const term = q.value.trim().toLowerCase();
  if (term) list = list.filter((v) => [v.shop_name, v.cuisine, v.location, v.description].filter(Boolean).join(" ").toLowerCase().includes(term));
  const sorted = [...list];
  if (sort.value === "rating") sorted.sort((a, b) => b.rating_avg - a.rating_avg || b.rating_count - a.rating_count);
  else if (sort.value === "name") sorted.sort((a, b) => a.shop_name.localeCompare(b.shop_name));
  // Most recently joined first (created_at from the API; id as a fallback).
  else if (sort.value === "new") sorted.sort((a, b) => (new Date(b.created_at || 0) - new Date(a.created_at || 0)) || b.id - a.id);
  else if (sort.value === "price") sorted.sort((a, b) => (a.price_from || 1e12) - (b.price_from || 1e12));
  else sorted.sort((a, b) => Number(live(b)) - Number(live(a)) || b.rating_avg * Math.log(b.rating_count + 2) - a.rating_avg * Math.log(a.rating_count + 2));
  return sorted;
});

const filtered = computed(() => !!(q.value.trim() || openOnly.value));

onMounted(() => market.load());
watch(sector, (s) => (document.title = `${s ? s.label : "Shops & businesses"} · IsokoHub`), { immediate: true });
</script>

<template>
  <div>
    <!-- Category banner (when a category is chosen) -->
    <section v-if="sector" class="relative overflow-hidden bg-brand-navy text-white">
      <img v-if="sectorImage(sector)" :src="sectorImage(sector)" alt="" class="absolute inset-0 h-full w-full object-cover opacity-35" />
      <div class="absolute inset-0 bg-gradient-to-r from-brand-navy via-brand-navy/85 to-brand-navy/30" aria-hidden="true" />
      <div class="relative mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14">
        <RouterLink :to="{ name: 'categories' }" class="text-sm text-white/75 underline-offset-4 hover:text-white hover:underline">← All categories</RouterLink>
        <h1 class="display mt-3 text-[2.3rem] font-semibold leading-tight sm:text-[2.9rem]">{{ sector.label }}</h1>
        <p class="mt-2 max-w-xl text-white/80">{{ sector.blurb }}.</p>
        <p v-if="market.loaded.value" class="mt-4 inline-flex items-center gap-2 text-sm font-semibold">
          <span class="h-2 w-2 rounded-full" :class="market.counts.value[sector.key] ? 'bg-brand-orange' : 'bg-white/50'" aria-hidden="true" />
          {{ market.counts.value[sector.key] || "No" }} {{ market.counts.value[sector.key] === 1 ? "business" : "businesses" }} on IsokoHub
        </p>
      </div>
    </section>

    <PageSpot spot="shops.top" class="mx-auto max-w-7xl px-4 sm:px-6 pt-8" />

    <div class="mx-auto max-w-7xl px-4 sm:px-6" :class="sector ? 'pt-8' : 'pt-10'">
      <template v-if="!sector">
        <h1 class="display text-[2.2rem] font-semibold">Shops &amp; businesses</h1>
        <p class="mt-1 max-w-2xl text-ink-2">Every business listed here was reviewed and approved by IsokoHub before appearing in the marketplace.</p>
      </template>

      <!-- Search, open now, sort -->
      <div class="mt-6 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div class="relative flex-1">
          <svg class="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input v-model="q" type="search" class="field h-11 pl-10" :placeholder="sector ? `Search ${sector.short.toLowerCase()} by name, type or location` : 'Search businesses by name, type or location'" aria-label="Search businesses" />
        </div>
        <div class="flex items-center gap-2">
          <button class="chip h-11" :class="openOnly && 'chip-on'" :aria-pressed="openOnly" @click="setQuery({ open: openOnly ? '' : '1' })">
            <span class="h-1.5 w-1.5 rounded-full" :class="openOnly ? 'bg-brand-orange' : 'bg-brand-teal'" aria-hidden="true" /> Open now
          </button>
          <label class="sr-only" for="shops-sort">Sort</label>
          <select id="shops-sort" :value="sort" class="field h-11 w-auto pr-8 text-sm" @change="setQuery({ sort: $event.target.value === 'recommended' ? '' : $event.target.value })">
            <option value="recommended">Recommended</option>
            <option value="rating">Top rated</option>
            <option value="new">Newest on IsokoHub</option>
            <option value="price">Lowest prices</option>
            <option value="name">Name A–Z</option>
          </select>
        </div>
      </div>

      <!-- Categories -->
      <ChipRail tag="nav" class="mt-4" label="Filter by category" :active="sectorKey">
        <template #pinned>
          <button class="chip" :class="!sectorKey && 'chip-on'" :aria-pressed="!sectorKey" @click="setQuery({ sector: '' })">
            All <span class="text-xs opacity-60">{{ market.vendors.value.length }}</span>
          </button>
        </template>
        <button
          v-for="c in chips"
          :key="c.key"
          class="chip"
          :class="[sectorKey === c.key && 'chip-on', !c.count && sectorKey !== c.key && 'text-muted']"
          :aria-pressed="sectorKey === c.key"
          @click="setQuery({ sector: sectorKey === c.key ? '' : c.key })"
        >
          {{ c.short }} <span class="text-xs opacity-60">{{ c.count }}</span>
        </button>
      </ChipRail>

      <p v-if="market.error.value" class="mt-8 rounded-md bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">
        {{ market.error.value }} <button class="link ml-1" @click="market.load(true)">Try again</button>
      </p>

      <p v-if="market.loaded.value && shown.length" class="mt-6 text-sm text-muted" aria-live="polite">
        {{ shown.length }} {{ shown.length === 1 ? "business" : "businesses" }}<template v-if="filtered"> match</template>
      </p>

      <div v-if="market.loading.value && !market.loaded.value" class="mt-6 grid gap-x-6 gap-y-9 sm:grid-cols-2 lg:grid-cols-3">
        <div v-for="i in 6" :key="i"><div class="skeleton aspect-[16/10]" /><div class="skeleton mt-3 h-4 w-2/3" /><div class="skeleton mt-2 h-3 w-1/2" /></div>
      </div>
      <div v-else-if="shown.length" class="mt-4 grid gap-x-6 gap-y-9 sm:grid-cols-2 lg:grid-cols-3">
        <ShopCard v-for="v in shown" :key="v.id" :vendor="v" />
      </div>

      <!-- Empty: filters hide everything -->
      <div v-else-if="market.loaded.value && filtered" class="mt-8 rounded-xl border border-dashed border-line-3 px-6 py-12 text-center">
        <p class="display text-xl font-semibold">No businesses match that</p>
        <button class="link mt-2 text-sm" @click="q = ''; setQuery({ q: '', open: '' })">Clear search and filters</button>
      </div>
      <!-- Empty: nobody in this category yet. An invitation, never placeholder businesses. -->
      <div v-else-if="market.loaded.value && !market.error.value" class="mt-8 grid overflow-hidden rounded-2xl border border-line bg-card md:grid-cols-[1.2fr_1fr]">
        <div class="p-7 sm:p-9">
          <p class="eyebrow text-brand-teal">{{ sector ? sector.short : "Marketplace" }}</p>
          <h2 class="display mt-2 text-2xl font-semibold">{{ sector ? `No ${sector.label.toLowerCase()} businesses yet` : "No businesses yet" }}</h2>
          <p class="mt-2 max-w-md text-ink-2">
            IsokoHub is open to businesses of every kind. Once a {{ sector ? sector.short.toLowerCase() : "local" }} business joins and is approved, it appears here.
          </p>
          <div class="mt-6 flex flex-wrap gap-2">
            <RouterLink v-if="!auth.isAuthenticated" :to="{ name: 'register', query: { as: 'vendor' } }" class="btn btn-brand">List your business</RouterLink>
            <RouterLink :to="{ name: 'shops' }" class="btn btn-outline">See all businesses</RouterLink>
          </div>
        </div>
        <img v-if="sectorImage(sector)" :src="sectorImage(sector)" :alt="sector.alt" class="h-48 w-full object-cover md:h-full" />
      </div>
    </div>
    <PageSpot spot="shops.bottom" class="mx-auto max-w-7xl px-4 sm:px-6 pt-12" />
  </div>
</template>
