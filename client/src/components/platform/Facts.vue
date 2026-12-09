<script setup>
// Label/value grid for record details. rows: [[label, value], ...] (empty values show "—").
defineProps({ rows: Array });
</script>

<template>
  <dl class="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
    <div v-for="[k, v] in rows" :key="k" class="min-w-0">
      <dt class="text-xs font-semibold uppercase tracking-wide text-muted">{{ k }}</dt>
      <dd class="mt-0.5 break-words">{{ v === null || v === undefined || v === "" ? "—" : v }}</dd>
    </div>
  </dl>
</template>
