<script setup>
defineProps({ eyebrow: String, title: String, description: String });
</script>

<template>
  <header class="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div class="min-w-0">
      <p v-if="eyebrow" class="eyebrow">{{ eyebrow }}</p>
      <h1 class="display mt-1 text-2xl font-semibold sm:text-3xl">{{ title }}</h1>
      <p v-if="description" class="mt-1.5 max-w-3xl text-sm text-ink-2">{{ description }}</p>
    </div>
    <div v-if="$slots.default" class="flex flex-wrap gap-2"><slot /></div>
  </header>
</template>
