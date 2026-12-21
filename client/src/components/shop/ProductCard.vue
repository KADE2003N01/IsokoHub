<script setup>
// One listing (product, service or menu item) from GET /products or /collections. Shows only
// what its business recorded: photo, name, price, product/service type when stated, and the
// business it belongs to. `sold_30d` appears only when the API sent real sales.
import { computed } from "vue";
import { rwf } from "../../lib/format.js";
import { sectorByKey, exampleItemPhoto } from "../../lib/marketplace.js";
import FoodImage from "../ui/FoodImage.vue";
import DemoBadge from "./DemoBadge.vue";
import { isDemoShop } from "../../lib/demo.js";

const props = defineProps({ item: Object, showSales: Boolean });
const i = computed(() => props.item);
const sector = computed(() => sectorByKey(i.value.vendor?.sector));
const demo = computed(() => isDemoShop(i.value.vendor_id ?? i.value.vendor?.id));
const kindLabel = computed(() => ({ PRODUCT: "Product", SERVICE: "Service" })[i.value.kind] || null);
</script>

<template>
  <RouterLink :to="{ name: 'product', params: { id: i.id } }" class="group flex min-w-0 flex-col">
    <FoodImage :src="i.image_url" :example="exampleItemPhoto(i)" :alt="i.name" class="aspect-square text-3xl" rounded="rounded-xl">
      <div v-if="kindLabel || demo" class="absolute left-2 top-2 flex gap-1.5">
        <span v-if="kindLabel" class="tag bg-card/95 text-ink shadow-sm">{{ kindLabel }}</span>
        <DemoBadge v-if="demo" overlay />
      </div>
      <span v-if="!i.is_available" class="absolute inset-x-2 bottom-2 rounded-md bg-black/65 px-2 py-1 text-center text-xs font-semibold text-white">Currently unavailable</span>
    </FoodImage>
    <p class="mt-2.5 line-clamp-2 text-[0.95rem] font-semibold leading-snug group-hover:underline group-hover:underline-offset-4">{{ i.name }}</p>
    <p class="num mt-1 font-semibold text-brand-navy">{{ rwf(i.price) }}</p>
    <p class="mt-0.5 truncate text-xs text-muted">
      {{ i.vendor?.shop_name }}<template v-if="sector"> · {{ sector.short }}</template>
    </p>
    <p v-if="showSales && i.sold_30d" class="mt-0.5 text-xs text-muted">{{ i.sold_30d }} sold in the last 30 days</p>
  </RouterLink>
</template>
