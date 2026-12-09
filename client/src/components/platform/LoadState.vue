<script setup>
// Loading / error / empty states for a portal list or record.
defineProps({ loading: Boolean, error: String, empty: Boolean, emptyText: { type: String, default: "Nothing here yet." } });
const emit = defineEmits(["retry"]);
</script>

<template>
  <div v-if="error" class="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">
    {{ error }} <button class="link ml-2" @click="emit('retry')">Try again</button>
  </div>
  <div v-else-if="loading && empty" class="space-y-2" aria-busy="true" aria-label="Loading">
    <div v-for="i in 4" :key="i" class="skeleton h-12 rounded-lg" />
  </div>
  <p v-else-if="empty" class="rounded-lg border border-dashed border-line-3 px-4 py-10 text-center text-sm text-muted">{{ emptyText }}</p>
  <slot v-else />
</template>
