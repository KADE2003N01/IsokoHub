<script setup>
// IsokoHub logo. `light` = version for dark backgrounds (e.g. the vendor sidebar).
// Without `light`, the logo is navy on light pages and switches to the
// dark-background treatment automatically when the app is in dark mode.
// `compact` shows the icon only. Source artwork: src/assets/brand/.
defineProps({ light: Boolean, compact: Boolean });
</script>

<template>
  <span class="inline-flex items-center gap-2">
    <svg viewBox="0 0 48 48" class="h-7 w-7 shrink-0" aria-hidden="true">
      <rect width="48" height="48" rx="11" :class="light ? 'fill-white' : 'fill-[#193B50] dark:fill-white'" />
      <g
        fill="none"
        stroke-width="2.75"
        stroke-linecap="round"
        stroke-linejoin="round"
        :class="light ? 'stroke-[#193B50]' : 'stroke-white dark:stroke-[#193B50]'"
      >
        <path d="M10 21l3-7h22l3 7a3.5 3.5 0 0 1-7 0a3.5 3.5 0 0 1-7 0a3.5 3.5 0 0 1-7 0a3.5 3.5 0 0 1-7 0z" />
        <path d="M12.5 25v11a2 2 0 0 0 2 2h19a2 2 0 0 0 2-2V25" />
        <path d="M20.5 38v-6a3.5 3.5 0 0 1 7 0v6" />
      </g>
    </svg>
    <span
      v-if="!compact"
      class="logo-text font-display text-[1.3rem] font-extrabold leading-none tracking-[-0.02em]"
      :class="light ? 'text-white' : 'text-[#193B50] dark:text-white'"
    >IsokoHub</span>
  </span>
</template>
