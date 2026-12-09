<script setup>
defineProps({ page: Number, pages: Number, total: Number });
const emit = defineEmits(["go"]);
</script>

<template>
  <nav v-if="pages > 1 || total" class="mt-4 flex items-center justify-between gap-3 text-sm text-ink-2" aria-label="Pages">
    <span>{{ total }} {{ total === 1 ? "record" : "records" }} · page {{ page }} of {{ pages }}</span>
    <span class="flex gap-2">
      <button class="btn btn-sm btn-outline" :disabled="page <= 1" @click="emit('go', page - 1)">Previous</button>
      <button class="btn btn-sm btn-outline" :disabled="page >= pages" @click="emit('go', page + 1)">Next</button>
    </span>
  </nav>
</template>
