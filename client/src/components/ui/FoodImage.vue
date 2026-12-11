<script setup>
// An image slot (shop cover, item photo, thumbnail).
// 1. The real uploaded photo, when there is one and it loads.
// 2. Otherwise `example`: an illustrative photo from src/assets/marketplace, ALWAYS tagged
//    "Example photo" so it's never mistaken for the business's own photo (rule D-3).
// 3. Otherwise a lettered tile.
import { assetUrl } from "../../lib/urls.js";
import { ref, computed, watch } from "vue";
const props = defineProps({
  src: String,
  alt: { type: String, default: "" },
  rounded: { type: String, default: "rounded-xl" },
  eager: Boolean,
  example: String, // fallback photo URL (bundled asset)
  compactTag: Boolean, // small thumbnails: a shorter "Example" tag
});
const imageSrc = computed(() => assetUrl(props.src));
const failed = ref(false);
watch(() => props.src, () => (failed.value = false));
const showReal = computed(() => !!props.src && !failed.value);
const showExample = computed(() => !showReal.value && !!props.example);
// placeholder tiles (no photo): palette tints, with darker versions for dark mode
const palette = [
  "bg-[#F3F3D9] text-[#4A4A4A] dark:bg-[#2b2b26] dark:text-[#CBCBCB]",
  "bg-[#E3E8ED] text-[#56697E] dark:bg-[#2a323b] dark:text-[#aebfd0]",
  "bg-[#E6E6E6] text-[#4A4A4A] dark:bg-[#2c2c2c] dark:text-[#CBCBCB]",
  "bg-[#EDEDD3] text-[#6D8196] dark:bg-[#29291f] dark:text-[#aebfd0]",
];
const tone = computed(() => palette[(props.alt.length * 7 + (props.alt.charCodeAt(0) || 0)) % palette.length]);
const letter = computed(() => props.alt.replace(/[^A-Za-z]/g, "").slice(0, 1).toUpperCase() || "·");
</script>

<template>
  <div class="relative overflow-hidden" :class="[rounded, tone]">
    <img
      v-if="showReal"
      :src="imageSrc"
      :alt="alt"
      :loading="eager ? 'eager' : 'lazy'"
      :fetchpriority="eager ? 'high' : undefined"
      class="h-full w-full object-cover"
      @error="failed = true"
    />
    <img
      v-else-if="showExample"
      :src="example"
      :alt="alt ? `Example photo for ${alt}` : 'Example photo'"
      :loading="eager ? 'eager' : 'lazy'"
      class="h-full w-full object-cover"
    />
    <div v-else class="flex h-full w-full items-center justify-center" aria-hidden="true">
      <span class="display text-[2.2em] italic leading-none opacity-70" >{{ letter }}</span>
    </div>
    <slot />
    <span
      v-if="showExample"
      class="pointer-events-none absolute z-10 font-semibold text-white"
      :class="compactTag
        ? 'inset-x-0 bottom-0 bg-black/55 py-px text-center text-[8px] leading-tight tracking-wide'
        : 'bottom-2 right-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] leading-tight backdrop-blur-sm'"
      title="Example photo: this business hasn't added its own photo yet"
    >{{ compactTag ? "Example" : "Example photo" }}</span>
  </div>
</template>
