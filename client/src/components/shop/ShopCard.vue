<script setup>
// A business in the marketplace. Shows only what the business itself or the platform
// recorded: its own photo, name, type, location, rating (only when it has reviews),
// open/closed state, number of items and lowest price. No invented badges or figures.
import { computed } from "vue";
import { rwf, withinHours } from "../../lib/format.js";
import { sectorOf, exampleShopPhoto } from "../../lib/marketplace.js";
import FoodImage from "../ui/FoodImage.vue";
import FavButton from "./FavButton.vue";
import DemoBadge from "./DemoBadge.vue";
import { isDemoShop } from "../../lib/demo.js";

const props = defineProps({ vendor: Object });
const v = computed(() => props.vendor);
const demo = computed(() => isDemoShop(v.value.id));
const live = computed(() => v.value.is_open && withinHours(v.value));
const sector = computed(() => sectorOf(v.value));
// The business's own cover, else its logo/profile image; else a lettered placeholder.
const photo = computed(() => v.value.cover_url || v.value.image_url || null);
</script>

<template>
  <RouterLink :to="`/shops/${v.id}`" class="group block min-w-0">
    <FoodImage :src="photo" :example="exampleShopPhoto(v)" :alt="v.shop_name" class="aspect-[16/10] text-4xl" rounded="rounded-2xl">
      <div class="absolute left-2.5 top-2.5 flex gap-1.5">
        <span class="tag bg-card/95 text-ink shadow-sm backdrop-blur">{{ sector.short }}</span>
        <DemoBadge v-if="demo" overlay />
      </div>
      <div class="absolute right-2.5 top-2.5"><FavButton :vendor-id="v.id" :value="v.is_favorite" overlay /></div>
      <div v-if="!live" class="absolute inset-0 flex items-end bg-black/45 p-3">
        <span class="tag bg-card text-ink">{{ v.is_open ? `Opens ${v.opens_at}` : "Not taking orders" }}</span>
      </div>
    </FoodImage>
    <div class="mt-3 flex items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 class="truncate text-[1.02rem] font-semibold group-hover:underline group-hover:decoration-1 group-hover:underline-offset-4">{{ v.shop_name }}</h3>
        <p class="truncate text-sm text-muted">
          <template v-if="v.cuisine">{{ v.cuisine }}</template>
          <template v-if="v.cuisine && v.location"> · </template>
          <template v-if="v.location">{{ v.location }}</template>
        </p>
      </div>
      <div v-if="v.rating_count" class="flex shrink-0 items-center gap-1 rounded-md bg-paper-2 px-2 py-1 text-sm font-semibold" :aria-label="`Rated ${v.rating_avg.toFixed(1)} out of 5 from ${v.rating_count} reviews`">
        <svg width="12" height="12" viewBox="0 0 20 20" aria-hidden="true"><path style="fill: var(--color-star)" d="M10 1.5l2.6 5.5 6 .8-4.4 4.1 1.1 5.9L10 15l-5.3 2.8 1.1-5.9L1.4 7.8l6-.8z" /></svg>
        <span class="num">{{ v.rating_avg.toFixed(1) }}</span>
      </div>
    </div>
    <p class="num mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.8rem] text-ink-2">
      <span class="inline-flex items-center gap-1">
        <span class="h-1.5 w-1.5 rounded-full" :class="live ? 'bg-brand-teal' : 'bg-line-3'" aria-hidden="true" />
        {{ live ? "Open now" : "Closed" }}
      </span>
      <template v-if="v.item_count != null"><span class="text-line-2" aria-hidden="true">/</span>{{ v.item_count }} {{ v.item_count === 1 ? "item" : "items" }}</template>
      <template v-if="v.price_from"><span class="text-line-2" aria-hidden="true">/</span>from {{ rwf(v.price_from) }}</template>
      <template v-if="v.rating_count"><span class="text-line-2" aria-hidden="true">/</span>{{ v.rating_count }} {{ v.rating_count === 1 ? "review" : "reviews" }}</template>
    </p>
  </RouterLink>
</template>
