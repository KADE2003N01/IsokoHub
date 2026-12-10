<script setup>
// /collections/:slug — a collection the Owner curated and published. Every listing keeps its own
// business; listings that are hidden right now are left out by the API.
import { ref, watch } from "vue";
import { useRoute } from "vue-router";
import api, { errMsg } from "../../composables/useApi.js";
import { assetUrl } from "../../lib/urls.js";
import ProductCard from "../../components/shop/ProductCard.vue";

const route = useRoute();
const collection = ref(null);
const loading = ref(true);
const error = ref("");

async function load() {
  loading.value = true;
  error.value = "";
  try {
    collection.value = (await api.get(`/collections/${encodeURIComponent(route.params.slug)}`)).data.collection;
    document.title = `${collection.value.title} · IsokoHub`;
  } catch (e) {
    error.value = e.response?.status === 404 ? "This collection isn't available." : errMsg(e);
  } finally {
    loading.value = false;
  }
}
watch(() => route.params.slug, (s) => s && load(), { immediate: true });
</script>

<template>
  <div class="mx-auto max-w-7xl px-4 py-8 sm:px-6">
    <div v-if="loading" aria-busy="true"><div class="skeleton h-48 rounded-2xl" /><div class="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4"><div v-for="n in 4" :key="n" class="skeleton aspect-square rounded-xl" /></div></div>
    <div v-else-if="error" class="py-16 text-center">
      <p class="display text-3xl font-semibold">{{ error }}</p>
      <RouterLink :to="{ name: 'products' }" class="btn btn-outline mt-6">Browse products</RouterLink>
    </div>
    <template v-else-if="collection">
      <header class="relative overflow-hidden rounded-2xl bg-brand-navy text-white">
        <img v-if="collection.cover_url" :src="assetUrl(collection.cover_url)" alt="" class="absolute inset-0 h-full w-full object-cover opacity-35" />
        <div class="relative px-6 py-10 sm:px-10 sm:py-14">
          <p class="text-xs font-semibold uppercase tracking-[0.14em] text-brand-orange">Collection</p>
          <h1 class="display mt-2 max-w-2xl text-[2rem] font-semibold leading-tight sm:text-[2.6rem]">{{ collection.title }}</h1>
          <p v-if="collection.description" class="mt-3 max-w-2xl text-white/85">{{ collection.description }}</p>
          <p class="mt-4 text-sm text-white/75">{{ collection.item_count }} {{ collection.item_count === 1 ? "listing" : "listings" }} from businesses on IsokoHub, chosen by IsokoHub</p>
        </div>
      </header>
      <div class="mt-8 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4">
        <ProductCard v-for="i in collection.items" :key="i.id" :item="i" />
      </div>
    </template>
  </div>
</template>
