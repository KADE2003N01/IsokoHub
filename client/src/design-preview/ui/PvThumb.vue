<script setup>
// Placeholder item photo for the preview (no images are loaded): a tile with initials.
defineProps({ name: String, tone: String, size: { type: String, default: "h-12 w-12" } });
</script>

<template>
  <span class="inline-flex shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white" :class="size" :style="{ background: tone }" aria-hidden="true">
    {{ name.split(" ").slice(0, 2).map((w) => w[0]).join("").toUpperCase() }}
  </span>
</template>
