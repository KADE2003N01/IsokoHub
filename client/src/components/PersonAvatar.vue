<script setup>
// A person's profile photo (or initials when there is none), with an optional presence dot:
// green = online, grey = offline. The dot is decided by the server, never guessed here.
import { computed, ref, watch } from "vue";
import { assetUrl } from "../lib/urls.js";
import { initials } from "../lib/format.js";

const props = defineProps({
  name: { type: String, default: "" },
  src: { type: String, default: "" },
  /** true = online, false = offline, null = don't show a dot. */
  online: { default: null }, // no type: Vue would turn a missing Boolean into false
  /** "sm" 32px (tables), "md" 40px, "lg" 56px. */
  size: { type: String, default: "sm" },
});

const broken = ref(false);
watch(() => props.src, () => (broken.value = false));
const letters = computed(() => initials(props.name) || "?");
const box = computed(() => ({ sm: "h-8 w-8 text-xs", md: "h-10 w-10 text-sm", lg: "h-14 w-14 text-base" })[props.size] || "h-8 w-8 text-xs");
const dot = computed(() => ({ sm: "h-2.5 w-2.5", md: "h-3 w-3", lg: "h-3.5 w-3.5" })[props.size] || "h-2.5 w-2.5");
</script>

<template>
  <span class="relative inline-flex shrink-0" :class="box">
    <span class="flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-paper-2 font-semibold text-ink-2 ring-1 ring-line">
      <img v-if="src && !broken" :src="assetUrl(src)" alt="" class="h-full w-full object-cover" loading="lazy" decoding="async" @error="broken = true" />
      <span v-else aria-hidden="true">{{ letters }}</span>
    </span>
    <span
      v-if="online !== null"
      class="absolute bottom-0 right-0 rounded-full ring-2 ring-card"
      :class="[dot, online ? 'bg-[#22c55e]' : 'bg-[#9ca3af]']"
      aria-hidden="true"
    />
  </span>
</template>
