<script setup>
// The marketplace-wide search bar under the main navigation (ShopLayout).
// Public data only: listed businesses (GET /vendors), available items (GET /menu/search),
// item categories (GET /menu/categories) and the fixed sector list. Never people, admins,
// candidates, contacts or audit data. Submitting goes to the existing /search page with ?q=,
// so the results page, its filters and its URLs are unchanged.
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import api from "../../composables/useApi.js";
import { useMarketplace } from "../../composables/useMarketplace.js";
import { matchSectors, matchVendors, sectorOf } from "../../lib/marketplace.js";
import { rwf } from "../../lib/format.js";

const route = useRoute();
const router = useRouter();
const market = useMarketplace();

const q = ref(route.query.q || "");
const open = ref(false);
const active = ref(-1);
const items = ref([]);
const loading = ref(false);
const failed = ref(false);
const root = ref(null);
const input = ref(null);
const listId = "global-search-options";
const MIN = 2;
let timer = null;
let seq = 0; // ignores answers to older keystrokes

watch(() => route.query.q, (v) => (q.value = v || ""));
watch(() => route.fullPath, () => close());

const term = computed(() => q.value.trim());
const ready = computed(() => term.value.length >= MIN);

const groups = computed(() => {
  if (!ready.value) return [];
  const t = term.value.toLowerCase();
  const shops = matchVendors(market.vendors.value, term.value).slice(0, 4).map((v) => ({
    key: `s${v.id}`, label: v.shop_name, hint: [sectorOf(v).short, v.location].filter(Boolean).join(" · "), to: { name: "shop", params: { id: v.id } },
  }));
  const products = items.value.slice(0, 5).map((i) => ({
    key: `p${i.id}`, label: i.name, hint: `${rwf(i.price)} · ${i.vendor.shop_name}`, to: { name: "product", params: { id: i.id } },
  }));
  const categories = market.categories.value.filter((c) => c.name.toLowerCase().includes(t)).slice(0, 3).map((c) => ({
    key: `c${c.name}`, label: c.name, hint: `${c.count} ${c.count === 1 ? "item" : "items"}`, to: { name: "search", query: { category: c.name } },
  }));
  const sectors = matchSectors(term.value).slice(0, 3).map((s) => ({
    key: `x${s.key}`, label: s.label, hint: "Sector", to: { name: "shops", query: { sector: s.key } },
  }));
  return [
    { title: "Shops", options: shops },
    { title: "Products & services", options: products },
    { title: "Categories", options: categories },
    { title: "Sectors", options: sectors },
  ].filter((g) => g.options.length);
});
// One flat list for the arrow keys; the last option is always "search everything".
const options = computed(() => [
  ...groups.value.flatMap((g) => g.options),
  ...(ready.value ? [{ key: "all", label: `Search everything for “${term.value}”`, to: { name: "search", query: { q: term.value } } }] : []),
]);
const indexOf = (o) => options.value.indexOf(o);
const optionId = (i) => `${listId}-${i}`;

function onInput() {
  active.value = -1;
  failed.value = false;
  clearTimeout(timer);
  if (!ready.value) {
    items.value = [];
    loading.value = false;
    open.value = term.value.length > 0;
    return;
  }
  open.value = true;
  loading.value = true;
  market.load();
  market.loadCategories();
  const mine = ++seq;
  const sent = term.value;
  timer = setTimeout(async () => {
    try {
      const { data } = await api.get("/menu/search", { params: { q: sent } });
      if (mine === seq) items.value = data.items;
    } catch {
      if (mine === seq) {
        items.value = [];
        failed.value = true;
      }
    } finally {
      if (mine === seq) loading.value = false;
    }
  }, 250);
}

function go(option) {
  if (!option) return;
  close();
  input.value?.blur();
  router.push(option.to);
}

function submit() {
  if (active.value >= 0 && options.value[active.value]) return go(options.value[active.value]);
  if (!term.value) return;
  close();
  router.push({ name: "search", query: { q: term.value } });
}

function move(step) {
  if (!open.value) {
    if (term.value) open.value = true;
    return;
  }
  const n = options.value.length;
  if (!n) return;
  active.value = (active.value + step + n) % n;
  document.getElementById(optionId(active.value))?.scrollIntoView({ block: "nearest" });
}

function close() {
  open.value = false;
  active.value = -1;
  clearTimeout(timer);
}
function clear() {
  q.value = "";
  items.value = [];
  close();
  input.value?.focus();
}
function onFocusOut(e) {
  if (!root.value?.contains(e.relatedTarget)) close();
}
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <div class="border-b border-[#193B50]/30 bg-[#193B50]">
    <div class="mx-auto max-w-7xl px-4 py-2.5 sm:px-6">
    <!-- Left-aligned and capped in width on every screen size, so it never stretches under the account menu. -->
    <div ref="root" class="relative w-full max-w-2xl" @focusout="onFocusOut">
      <form role="search" class="flex items-center gap-2" @submit.prevent="submit">
        <label for="global-search" class="sr-only">Search shops, products, services, categories and sectors</label>
        <div class="relative flex-1">
          <svg class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#193B50]/60" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <input
            id="global-search"
            ref="input"
            v-model="q"
            type="search"
            autocomplete="off"
            enterkeyhint="search"
            class="h-10 w-full rounded-lg border-2 border-transparent bg-white pl-9 pr-9 text-sm text-[#193B50] placeholder:text-[#193B50]/55 focus:border-[#159B83] focus:outline-none [&::-webkit-search-cancel-button]:appearance-none"
            placeholder="Search shops, products, services or categories"
            role="combobox"
            aria-autocomplete="list"
            :aria-expanded="open"
            :aria-controls="listId"
            :aria-activedescendant="active >= 0 ? optionId(active) : undefined"
            @input="onInput"
            @focus="term && (open = true)"
            @keydown.down.prevent="move(1)"
            @keydown.up.prevent="move(-1)"
            @keydown.esc="open ? close() : clear()"
          />
          <button v-if="q" type="button" class="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[#193B50]/60 hover:text-[#193B50]" aria-label="Clear search" @click="clear">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <button type="submit" class="h-10 shrink-0 rounded-lg bg-[#F4A340] px-4 text-sm font-semibold text-[#193B50] hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
          Search
        </button>
      </form>

      <!-- Suggestions: absolutely positioned over the page (not the header), closed by default. -->
      <div
        v-show="open"
        :id="listId"
        role="listbox"
        aria-label="Search suggestions"
        class="absolute left-0 right-0 top-full z-40 mt-1 max-h-[min(70vh,28rem)] overflow-y-auto rounded-lg border border-line bg-card p-1.5 text-ink shadow-lg"
      >
        <p v-if="!ready" class="px-3 py-2 text-sm text-muted">Type at least {{ MIN }} characters.</p>
        <template v-else>
          <div v-for="g in groups" :key="g.title" role="group" :aria-label="g.title">
            <p class="px-3 pb-1 pt-2 text-[0.7rem] font-semibold uppercase tracking-wide text-[#159B83]">{{ g.title }}</p>
            <div
              v-for="o in g.options"
              :id="optionId(indexOf(o))"
              :key="o.key"
              role="option"
              :aria-selected="active === indexOf(o)"
              class="flex cursor-pointer items-baseline justify-between gap-3 rounded-md px-3 py-2 text-sm"
              :class="active === indexOf(o) ? 'bg-[#159B83]/10 text-ink' : 'hover:bg-paper-2'"
              @mousedown.prevent
              @click="go(o)"
              @mousemove="active = indexOf(o)"
            >
              <span class="truncate font-medium">{{ o.label }}</span>
              <span class="shrink-0 truncate text-xs text-muted">{{ o.hint }}</span>
            </div>
          </div>
          <p v-if="loading" class="px-3 py-2 text-sm text-muted" role="status">Searching…</p>
          <p v-else-if="failed" class="px-3 py-2 text-sm text-danger" role="status">Suggestions couldn't load. Press Enter to search anyway.</p>
          <p v-else-if="!groups.length" class="px-3 py-2 text-sm text-muted" role="status">No quick matches for “{{ term }}”.</p>
          <div
            :id="optionId(options.length - 1)"
            role="option"
            :aria-selected="active === options.length - 1"
            class="mt-1 cursor-pointer rounded-md border-t border-line px-3 py-2 text-sm font-semibold text-[#159B83]"
            :class="active === options.length - 1 && 'bg-[#159B83]/10'"
            @mousedown.prevent
            @click="go(options[options.length - 1])"
            @mousemove="active = options.length - 1"
          >
            Search everything for “{{ term }}” →
          </div>
        </template>
      </div>
    </div>
    </div>
  </div>
</template>
