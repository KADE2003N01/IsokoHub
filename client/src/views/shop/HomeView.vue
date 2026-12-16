<script setup>
// The marketplace home page. Top to bottom: hero search, categories, featured products (one per
// business), featured businesses, the Owner's homepage collections, new arrivals, most ordered,
// category rows (furniture, electronics, fashion, groceries & food, services), newly added
// businesses, and (visitors) selling on IsokoHub.
//
// Data honesty: every listing, business, price, rating and count comes from the API. Sections
// with no real data are hidden; empty categories are gathered into one invitation, never filled
// with placeholders. "Most ordered" is real units ordered (GET /products?sort=popular). Category
// photos are illustrations from src/assets/marketplace, never a business's photo.
import { ref, computed, onMounted } from "vue";
import { useLive } from "../../composables/useLive.js";
import { useRouter } from "vue-router";
import api from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { useMarketplace } from "../../composables/useMarketplace.js";
import { clock, appt, withinHours, STATUS } from "../../lib/format.js";
import { sectorOf, sectorByKey } from "../../lib/marketplace.js";
import { siteImage } from "../../lib/siteImages.js";
import ShopCard from "../../components/shop/ShopCard.vue";
import SectorTile from "../../components/shop/SectorTile.vue";
import SectionHeader from "../../components/shop/SectionHeader.vue";
import ProductCard from "../../components/shop/ProductCard.vue";
import PageSpot from "../../components/site/PageSpot.vue";

const auth = useAuthStore();
const router = useRouter();
const market = useMarketplace();

const popular = ref([]);
const active = ref([]);
const latest = ref([]); // newest listings across every business
const collections = ref([]);
const sectorItems = ref({}); // sector key -> listings (4 each)
const productsLoaded = ref(false);
const productsError = ref("");

// Category rows of products, in this order. Groceries and food share a row.
const PRODUCT_ROWS = [
  { key: "furniture", title: "Furniture & home essentials", sectors: ["furniture"] },
  { key: "electronics", title: "Electronics & accessories", sectors: ["electronics"] },
  { key: "fashion", title: "Fashion & clothing", sectors: ["fashion", "shoes"] },
  { key: "groceries", title: "Groceries & food", sectors: ["groceries", "food"] },
  { key: "services", title: "Services & skilled trades", sectors: ["services", "welding"] },
];

const howSteps = [
  ["Find a business", "Browse by category or search for a product, service or shop. No account needed to look."],
  ["Order or get in touch", "Order online and pay with MoMo, Airtel Money or cash, or call the business about a job."],
  ["Pickup or delivery", "Collect it with your order code, or have it delivered where the business offers delivery. Your order page shows when it's ready."],
];

const q = ref("");
function search() {
  const term = q.value.trim();
  router.push(term ? { name: "products", query: { q: term } } : { name: "products" });
}

const greeting = computed(() => {
  const h = new Date().getHours();
  const part = h < 11 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  return auth.isCustomer ? `${part}, ${auth.firstName}.` : null;
});

const live = (v) => v.is_open && withinHours(v);
const liveCount = computed(() => market.vendors.value.filter(live).length);
const score = (v) => Number(live(v)) * 10 + v.rating_avg * Math.log(v.rating_count + 2);

// ── Business rows, filled in order without repeating a business ──
const rows = computed(() => {
  const used = new Set();
  const take = (list, n) => {
    const out = [];
    for (const v of list) {
      if (out.length >= n) break;
      if (!used.has(v.id)) {
        out.push(v);
        used.add(v.id);
      }
    }
    return out;
  };
  const all = market.vendors.value;
  // Featured: open and well-reviewed first, at most two per category so one kind can't fill it.
  const perSector = {};
  const varied = [...all].sort((a, b) => score(b) - score(a)).filter((v) => {
    const k = sectorOf(v).key;
    perSector[k] = (perSector[k] || 0) + 1;
    return perSector[k] <= 2;
  });
  const discover = take(varied, 4);
  const joined = (v) => new Date(v.created_at || 0).getTime() || v.id;
  const newest = take([...all].sort((a, b) => joined(b) - joined(a)), 4);
  return { discover, newest };
});

// ── Product rows ──
// Featured: the newest listing of each business (so one business can't fill the row), up to 8.
const featured = computed(() => {
  const seen = new Set();
  return latest.value.filter((i) => !seen.has(i.vendor_id) && seen.add(i.vendor_id)).slice(0, 8);
});
// New arrivals: the newest listings not already featured.
const arrivals = computed(() => {
  const shown = new Set(featured.value.map((i) => i.id));
  return latest.value.filter((i) => !shown.has(i.id)).slice(0, 8);
});
const productRows = computed(() =>
  PRODUCT_ROWS.map((r) => ({ ...r, items: r.sectors.flatMap((k) => sectorItems.value[k] || []).slice(0, 4) })),
);
const filledRows = computed(() => productRows.value.filter((r) => r.items.length));
const emptyRows = computed(() => (productsLoaded.value ? productRows.value.filter((r) => !r.items.length) : []));

async function loadProducts() {
  productsError.value = "";
  const keys = [...new Set(PRODUCT_ROWS.flatMap((r) => r.sectors))];
  const [newest, pop, cols, ...bySector] = await Promise.allSettled([
    api.get("/products", { params: { take: 48 } }),
    api.get("/products", { params: { sort: "popular", take: 8 } }),
    api.get("/collections", { params: { home: 1, items: 8 } }),
    ...keys.map((k) => api.get("/products", { params: { sector: k, take: 4 } })),
  ]);
  if (newest.status === "rejected") productsError.value = "Products couldn't be loaded.";
  latest.value = newest.status === "fulfilled" ? newest.value.data.items : [];
  popular.value = pop.status === "fulfilled" ? pop.value.data.items : [];
  collections.value = cols.status === "fulfilled" ? cols.value.data.collections : [];
  sectorItems.value = Object.fromEntries(keys.map((k, n) => [k, bySector[n].status === "fulfilled" ? bySector[n].value.data.items : []]));
  productsLoaded.value = true;
}

const tiles = computed(() => market.sectorsByCount.value.slice(0, 8));

useLive(["order.updated"], async () => {
  if (!auth.isCustomer) return;
  try {
    active.value = (await api.get("/orders", { params: { scope: "active" } })).data;
  } catch {
    /* banner is optional */
  }
});

onMounted(async () => {
  market.load();
  loadProducts();
  if (auth.isCustomer) {
    try {
      active.value = (await api.get("/orders", { params: { scope: "active" } })).data;
    } catch {
      /* optional */
    }
  }
});
</script>

<template>
  <div>
    <!-- Live order banner -->
    <div v-if="active.length" class="border-b border-line bg-brand-navy text-white">
      <RouterLink
        v-for="o in active.slice(0, 2)"
        :key="o.id"
        :to="`/orders/${o.id}`"
        class="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3 text-sm sm:px-6"
      >
        <span class="h-2 w-2 shrink-0 animate-pulse rounded-full bg-brand-orange" />
        <span class="min-w-0 flex-1 truncate">
          <span class="font-mono font-semibold">{{ o.code }}</span>
          · {{ o.vendor.shop_name }} · {{ STATUS[o.status].label }}
          <span v-if="o.pickup_time" class="hidden sm:inline">· pickup {{ clock(o.pickup_time) }}</span>
          <span v-else-if="o.appointment_for" class="hidden sm:inline">· agreed {{ appt(o.appointment_for) }}</span>
          <span v-else class="hidden sm:inline">· time not agreed yet</span>
        </span>
        <span class="shrink-0 font-semibold hover:underline underline-offset-4">Track</span>
      </RouterLink>
    </div>

    <!-- 1. Hero -->
    <section class="mx-auto max-w-7xl px-4 pb-10 pt-10 sm:px-6 sm:pt-14" aria-labelledby="hero-title">
      <div class="grid items-center gap-10 lg:grid-cols-[1.1fr_1fr]">
        <div>
          <p v-if="greeting" class="text-sm font-semibold text-brand-teal">{{ greeting }}</p>
          <p v-else class="eyebrow inline-flex items-center gap-2"><span class="h-1.5 w-1.5 rounded-full bg-brand-orange" aria-hidden="true" />Your local marketplace</p>
          <h1 id="hero-title" class="display mt-3 text-[2.5rem] font-semibold leading-[1.04] sm:text-[3.4rem]">
            Shops, products and <span class="text-brand-teal">services</span> near you.
          </h1>
          <p class="mt-5 max-w-lg text-[1.05rem] leading-relaxed text-ink-2">
            Clothing, electronics, furniture, building supplies, skilled trades, groceries and food: discover local businesses on IsokoHub and order from them in one place.
          </p>
          <form class="mt-7 flex max-w-xl gap-2" role="search" @submit.prevent="search">
            <div class="relative flex-1">
              <svg class="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
              <input v-model="q" type="search" class="field h-12 pl-10 text-base" placeholder="Search products, services or shops" aria-label="Search products, services or shops" />
            </div>
            <button class="btn btn-brand btn-lg">Search</button>
          </form>
          <div class="mt-4 flex flex-wrap items-center gap-2 text-sm">
            <span class="text-muted">Popular categories:</span>
            <RouterLink
              v-for="key in ['fashion', 'electronics', 'furniture', 'welding', 'groceries']"
              :key="key"
              :to="{ name: 'shops', query: { sector: key } }"
              class="rounded-full border border-line-2 bg-card px-3 py-1 text-ink-2 transition hover:border-brand-teal hover:text-ink"
            >{{ sectorByKey(key).short }}</RouterLink>
          </div>
        </div>

        <!-- Illustrative collage (large screens) -->
        <div class="relative hidden lg:block" aria-hidden="true">
          <div class="grid grid-cols-5 grid-rows-2 gap-3">
            <img :src="siteImage('home.hero.1')" alt="" class="col-span-2 row-span-2 h-[360px] w-full rounded-2xl object-cover" />
            <img :src="siteImage('home.hero.2')" alt="" class="col-span-3 h-[174px] w-full rounded-2xl object-cover" />
            <img :src="siteImage('home.hero.3')" alt="" class="col-span-3 h-[174px] w-full rounded-2xl object-cover object-[50%_60%]" />
          </div>
          <div v-if="market.loaded.value && market.vendors.value.length" class="absolute -bottom-5 left-5 rounded-xl bg-card px-4 py-3 shadow-[var(--shadow-pop)]">
            <p class="num display text-2xl font-semibold leading-none">{{ market.vendors.value.length }} <span class="text-base font-normal text-muted">approved businesses</span></p>
            <p class="mt-1 text-xs text-ink-2"><span class="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-brand-teal" />{{ liveCount }} open right now</p>
          </div>
        </div>
      </div>
    </section>

    <!-- Website blocks (Admin Portal → Website → Page content); nothing renders when empty -->
    <PageSpot spot="home.top" class="mx-auto max-w-7xl px-4 sm:px-6 pb-8" />

    <!-- How it works (visitors) -->
    <section v-if="!auth.isAuthenticated" class="mx-auto max-w-7xl px-4 pb-4 sm:px-6" aria-labelledby="how-title">
      <h2 id="how-title" class="sr-only">How IsokoHub works</h2>
      <ol class="grid gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-3">
        <li v-for="(s, i) in howSteps" :key="i" class="bg-card px-5 py-4">
          <p class="font-mono text-xs text-brand-teal">Step {{ i + 1 }}</p>
          <p class="mt-1 font-semibold">{{ s[0] }}</p>
          <p class="mt-0.5 text-sm text-ink-2">{{ s[1] }}</p>
        </li>
      </ol>
    </section>

    <!-- 2. Categories -->
    <section class="mx-auto max-w-7xl px-4 pt-12 sm:px-6" aria-labelledby="cat-title">
      <SectionHeader id="cat-title" title="Browse the marketplace" subtitle="Every kind of local business, in one place" link-label="All categories" :link-to="{ name: 'categories' }" />
      <div class="mt-6 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4">
        <SectorTile v-for="s in tiles" :key="s.key" :sector="s" :count="market.loaded.value ? market.counts.value[s.key] || 0 : null" />
      </div>
    </section>

    <PageSpot spot="home.after_categories" class="mx-auto max-w-7xl px-4 sm:px-6 pt-14" />

    <p v-if="market.error.value" class="mx-auto mt-8 max-w-7xl px-4 sm:px-6" role="alert">
      <span class="block rounded-md bg-danger-soft px-4 py-3 text-sm text-danger">{{ market.error.value }} <button class="link ml-1" @click="market.load(true)">Try again</button></span>
    </p>

    <!-- 3. Featured products: one recent listing per business -->
    <section class="mx-auto max-w-7xl px-4 pt-14 sm:px-6" aria-labelledby="featured-title">
      <SectionHeader id="featured-title" title="Featured products" subtitle="Recently listed, one from each business" link-label="All products & services" :link-to="{ name: 'products' }" />
      <div v-if="!productsLoaded" class="mt-6 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-4" aria-busy="true" aria-label="Loading products">
        <div v-for="i in 4" :key="i"><div class="skeleton aspect-square rounded-xl" /><div class="skeleton mt-3 h-4 w-3/4" /></div>
      </div>
      <p v-else-if="productsError" class="mt-6 rounded-md bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">{{ productsError }} <button class="link ml-1" @click="loadProducts">Try again</button></p>
      <div v-else-if="featured.length" class="mt-6 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-4">
        <ProductCard v-for="i in featured" :key="i.id" :item="i" />
      </div>
      <p v-else class="mt-6 rounded-xl border border-dashed border-line-3 px-6 py-10 text-center text-muted">No products are listed yet.</p>
    </section>

    <!-- 4. Featured businesses -->
    <section class="mx-auto max-w-7xl px-4 pt-14 sm:px-6" aria-labelledby="discover-title">
      <SectionHeader id="discover-title" title="Featured local businesses" subtitle="Open and well-reviewed businesses first, from across the marketplace" :link-label="market.vendors.value.length ? `See all ${market.vendors.value.length}` : ''" :link-to="{ name: 'shops' }" />
      <div v-if="market.loading.value && !market.loaded.value" class="mt-6 grid gap-x-6 gap-y-9 sm:grid-cols-2 lg:grid-cols-4">
        <div v-for="i in 4" :key="i"><div class="skeleton aspect-[16/10]" /><div class="skeleton mt-3 h-4 w-2/3" /><div class="skeleton mt-2 h-3 w-1/2" /></div>
      </div>
      <div v-else-if="rows.discover.length" class="mt-6 grid gap-x-6 gap-y-9 sm:grid-cols-2 lg:grid-cols-4">
        <ShopCard v-for="v in rows.discover" :key="v.id" :vendor="v" />
      </div>
      <p v-else-if="market.loaded.value" class="mt-6 rounded-xl border border-dashed border-line-3 px-6 py-10 text-center text-muted">No businesses are listed yet.</p>
    </section>

    <PageSpot spot="home.after_businesses" class="mx-auto max-w-7xl px-4 sm:px-6 pt-14" />

    <!-- 5. Collections the Owner published for the homepage -->
    <section v-for="c in collections" :key="c.id" class="mx-auto max-w-7xl px-4 pt-14 sm:px-6" :aria-labelledby="`col-${c.id}`">
      <SectionHeader :id="`col-${c.id}`" :title="c.title" :subtitle="c.description || 'A collection chosen by IsokoHub'" :link-label="`See all ${c.item_count}`" :link-to="{ name: 'collection', params: { slug: c.slug } }" />
      <div class="mt-6 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-4">
        <ProductCard v-for="i in c.items.slice(0, 4)" :key="i.id" :item="i" />
      </div>
    </section>

    <!-- 6. New arrivals -->
    <section v-if="arrivals.length" class="mx-auto max-w-7xl px-4 pt-14 sm:px-6" aria-labelledby="arrivals-title">
      <SectionHeader id="arrivals-title" title="New arrivals" subtitle="The latest listings on IsokoHub" link-label="See newest" :link-to="{ name: 'products' }" />
      <div class="no-scrollbar -mx-4 mt-6 flex snap-x gap-4 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6">
        <ProductCard v-for="i in arrivals" :key="i.id" :item="i" class="w-40 shrink-0 snap-start sm:w-48" />
      </div>
    </section>

    <!-- 7. Most ordered: real orders only; hidden when there are none -->
    <section v-if="popular.length" class="mt-14 border-y border-line bg-paper-2/60 py-10" aria-labelledby="popular-title">
      <div class="mx-auto max-w-7xl px-4 sm:px-6">
        <SectionHeader id="popular-title" title="Most ordered" subtitle="Ranked by units ordered on IsokoHub in the last 30 days" link-label="See the ranking" :link-to="{ name: 'products', query: { sort: 'popular' } }" />
        <div class="no-scrollbar -mx-4 mt-5 flex snap-x gap-4 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6">
          <ProductCard v-for="i in popular" :key="i.id" :item="i" show-sales class="w-40 shrink-0 snap-start sm:w-48" />
        </div>
      </div>
    </section>

    <!-- 8–12. Category rows (only categories with real listings) -->
    <section v-for="r in filledRows" :key="r.key" class="mx-auto max-w-7xl px-4 pt-14 sm:px-6" :aria-labelledby="`row-${r.key}`">
      <SectionHeader :id="`row-${r.key}`" :title="r.title" :link-label="`More ${sectorByKey(r.sectors[0]).short.toLowerCase()}`" :link-to="{ name: 'products', query: { sector: r.sectors[0] } }" />
      <div class="mt-6 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-4">
        <ProductCard v-for="i in r.items" :key="i.id" :item="i" />
      </div>
    </section>

    <!-- Categories with nothing listed yet: one invitation, no placeholder products -->
    <section v-if="emptyRows.length" class="mx-auto max-w-7xl px-4 pt-14 sm:px-6" aria-labelledby="open-title">
      <div class="rounded-2xl bg-brand-navy p-7 text-white sm:p-9">
        <div class="grid gap-6 md:grid-cols-[1.3fr_1fr] md:items-center">
          <div>
            <h2 id="open-title" class="display text-xl font-semibold">Open for new businesses</h2>
            <p class="mt-2 max-w-lg text-white/75">Nothing is listed yet in {{ emptyRows.map((r) => r.title.toLowerCase()).join(", ") }}. Businesses and skilled trades in these categories are welcome on IsokoHub.</p>
            <RouterLink v-if="!auth.isAuthenticated" :to="{ name: 'register', query: { as: 'vendor' } }" class="btn btn-accent mt-5">List your business</RouterLink>
          </div>
          <ul class="grid grid-cols-2 gap-2 text-sm">
            <li v-for="r in emptyRows" :key="r.key">
              <RouterLink :to="{ name: 'shops', query: { sector: r.sectors[0] } }" class="flex h-full items-center rounded-lg border border-white/15 px-3 py-2.5 font-semibold transition hover:border-brand-orange hover:text-brand-orange">{{ r.title }}</RouterLink>
            </li>
          </ul>
        </div>
      </div>
    </section>

    <!-- 13. Newly added businesses -->
    <section v-if="rows.newest.length" class="mx-auto max-w-7xl px-4 pt-14 sm:px-6" aria-labelledby="new-title">
      <SectionHeader id="new-title" title="Newly added businesses" subtitle="The businesses that joined IsokoHub most recently" link-label="See newest" :link-to="{ name: 'shops', query: { sort: 'new' } }" />
      <div class="mt-6 grid gap-x-6 gap-y-9 sm:grid-cols-2 lg:grid-cols-4">
        <ShopCard v-for="v in rows.newest" :key="v.id" :vendor="v" />
      </div>
    </section>

    <!-- 14. Selling on IsokoHub (visitors) -->
    <section v-if="!auth.isAuthenticated" id="sell" class="mx-auto mt-20 max-w-7xl px-4 sm:px-6" aria-labelledby="sell-title">
      <div class="grid overflow-hidden rounded-2xl bg-brand-navy text-white md:grid-cols-[1.15fr_1fr]">
        <div class="p-8 sm:p-10">
          <p class="eyebrow text-brand-orange">For business owners</p>
          <h2 id="sell-title" class="display mt-3 text-3xl font-semibold leading-tight">Bring your business to IsokoHub</h2>
          <p class="mt-3 max-w-md text-white/75">Shops, workshops, salons, restaurants and service providers: show customers what you offer, with prices and photos, and take orders online.</p>
          <ol class="mt-6 space-y-2.5 text-sm">
            <li v-for="(s, i) in ['Create a business account', 'Set up your shop and add what you sell', 'IsokoHub reviews and approves your business', 'Customers find you and order']" :key="s" class="flex items-start gap-3">
              <span class="num flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-semibold text-brand-orange">{{ i + 1 }}</span>
              <span class="pt-0.5 text-white/85">{{ s }}</span>
            </li>
          </ol>
          <div class="mt-7 flex flex-wrap gap-2">
            <RouterLink :to="{ name: 'register', query: { as: 'vendor' } }" class="btn btn-accent btn-lg">List your business</RouterLink>
            <RouterLink :to="{ name: 'about', hash: '#how-it-works' }" class="btn btn-lg border border-white/30 text-white hover:border-brand-orange hover:text-brand-orange">How selling works</RouterLink>
          </div>
        </div>
        <div class="grid grid-cols-2 grid-rows-2 gap-2 p-2 md:p-3" aria-hidden="true">
          <img :src="siteImage('home.sell.1')" alt="" class="col-span-2 h-40 w-full rounded-xl object-cover md:h-full" />
          <img :src="siteImage('home.sell.2')" alt="" class="h-32 w-full rounded-xl object-cover md:h-full" />
          <img :src="siteImage('home.sell.3')" alt="" class="h-32 w-full rounded-xl object-cover md:h-full" />
        </div>
      </div>
    </section>
    <PageSpot spot="home.bottom" class="mx-auto max-w-7xl px-4 sm:px-6 pt-14" />
  </div>
</template>
