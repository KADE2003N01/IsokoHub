<script setup>
// Period for a report: quick presets or any two dates (Kigali days, inclusive, at most 366 days).
import { ref, watch } from "vue";
import { periodPresets } from "../../lib/documents.js";

const model = defineModel({ type: Object, required: true }); // { from, to }
const presets = periodPresets();
const from = ref(model.value.from);
const to = ref(model.value.to);
watch(model, (v) => { from.value = v.from; to.value = v.to; });
const pick = (p) => (model.value = { from: p.from, to: p.to });
const apply = () => from.value && to.value && (model.value = { from: from.value, to: to.value });
</script>

<template>
  <div class="flex flex-wrap items-end gap-3">
    <div class="flex flex-wrap gap-2" role="group" aria-label="Quick periods">
      <button v-for="p in presets" :key="p.key" type="button" class="rounded-full border px-3 py-1.5 text-xs font-semibold" :class="model.from === p.from && model.to === p.to ? 'border-ink bg-ink text-paper' : 'border-line hover:border-ink'" @click="pick(p)">{{ p.label }}</button>
    </div>
    <form class="flex flex-wrap items-end gap-2" @submit.prevent="apply">
      <label class="text-xs text-muted">From<input v-model="from" type="date" class="field mt-1 block w-auto py-1.5" required data-test="period-from" /></label>
      <label class="text-xs text-muted">To<input v-model="to" type="date" class="field mt-1 block w-auto py-1.5" required data-test="period-to" /></label>
      <button class="btn btn-outline btn-sm" type="submit">Show</button>
    </form>
  </div>
</template>
