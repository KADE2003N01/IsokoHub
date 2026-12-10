<script setup>
// /categories: every marketplace category with its live number of businesses, plus the
// item categories shops actually use (GET /menu/categories) for searching items directly.
import { onMounted, ref } from "vue";
import ChipRail from "../../components/ui/ChipRail.vue";
import api from "../../composables/useApi.js";
import { useMarketplace } from "../../composables/useMarketplace.js";
import SectorTile from "../../components/shop/SectorTile.vue";

const market = useMarketplace();
const itemCategories = ref([]);

onMounted(async () => {
  market.load();
  try {
    itemCategories.value = (await api.get("/menu/categories")).data.categories;
  } catch {
    itemCategories.value = []; // optional extra
  }
});
</script>

<template>
  <div class="mx-auto max-w-7xl px-4 py-10 sm:px-6">
    <h1 class="display text-[2.2rem] font-semibold">Browse categories</h1>
    <p class="mt-1 max-w-2xl text-ink-2">From welders and carpenters to clothing shops, phone accessories and restaurants. Pick a category to see the businesses in it.</p>

    <p v-if="market.error.value" class="mt-6 rounded-md bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">
      {{ market.error.value }} <button class="link ml-1" @click="market.load(true)">Try again</button>
    </p>

    <div class="mt-8 grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4">
      <SectorTile
        v-for="s in market.sectorsByCount.value"
        :key="s.key"
        :sector="s"
        :count="market.loaded.value ? market.counts.value[s.key] || 0 : null"
      />
    </div>
    <p class="mt-3 text-xs text-muted">Category photos are illustrations, not photos of a particular business.</p>

    <section v-if="itemCategories.length" class="mt-14" aria-labelledby="item-cats">
      <h2 id="item-cats" class="display text-xl font-semibold">Search by item type</h2>
      <p class="mt-1 text-sm text-muted">Item types that businesses on IsokoHub use for what they sell.</p>
      <ChipRail tag="nav" class="mt-4" label="Item types">
        <RouterLink v-for="c in itemCategories" :key="c.name" :to="{ name: 'search', query: { category: c.name } }" class="chip">
          {{ c.name }} <span class="text-xs opacity-60">{{ c.count }}</span>
        </RouterLink>
      </ChipRail>
    </section>
  </div>
</template>
