<script setup>
// A marketplace category tile: illustrative photo (or a brand panel when the asset library
// has no suitable photo), name and the live number of businesses in it.
// `count`: a number from the live vendor list, or null while loading (no number shown).
import { computed } from "vue";
import { sectorImage } from "../../lib/marketplace.js";

const props = defineProps({
  sector: { type: Object, required: true },
  count: { type: Number, default: null },
  size: { type: String, default: "md" }, // "md" grid tile · "lg" taller tile
});

const countLabel = computed(() => {
  if (props.count === null) return "";
  if (props.count === 0) return "No businesses yet";
  return `${props.count} ${props.count === 1 ? "business" : "businesses"}`;
});
</script>

<template>
  <RouterLink
    :to="{ name: 'shops', query: { sector: sector.key } }"
    class="group relative block overflow-hidden rounded-2xl bg-brand-navy text-white shadow-[var(--shadow-card)] focus-visible:outline-offset-4"
    :class="size === 'lg' ? 'aspect-[4/5]' : 'aspect-[4/3]'"
  >
    <img
      v-if="sectorImage(sector)"
      :src="sectorImage(sector)"
      alt=""
      loading="lazy"
      class="absolute inset-0 h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
    />
    <!-- No photo: a brand panel with a large initial, never a stand-in photo -->
    <div v-else class="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-brand-navy to-brand-teal" aria-hidden="true">
      <span class="display text-7xl font-extrabold text-white/15">{{ sector.short.slice(0, 1) }}</span>
    </div>
    <div class="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent" aria-hidden="true" />
    <div class="absolute inset-x-0 bottom-0 p-4">
      <p class="display text-[1.05rem] font-bold leading-snug">{{ sector.label }}</p>
      <p class="mt-0.5 line-clamp-1 text-xs text-white/80">{{ sector.blurb }}</p>
      <p v-if="countLabel" class="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold">
        <span class="h-1.5 w-1.5 rounded-full" :class="count ? 'bg-brand-orange' : 'bg-white/50'" aria-hidden="true" />
        {{ countLabel }}
      </p>
    </div>
  </RouterLink>
</template>
