<script setup>
// An action in the bulk bar: icon + name + how many of the ticked rows it applies to.
import { computed } from "vue";
import { actionLook } from "../../lib/actionIcons.js";

const props = defineProps({
  kind: { type: String, required: true },
  label: { type: String, default: "" },
  count: { type: Number, default: 0 },
});
const look = computed(() => actionLook({ kind: props.kind, label: props.label || undefined }));
</script>

<template>
  <button
    type="button"
    class="inline-flex min-h-9 items-center gap-1.5 rounded-lg border bg-card px-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-45 [@media(pointer:coarse)]:min-h-11"
    :class="look.danger ? 'border-danger/40 text-danger hover:bg-danger-soft' : 'border-[#159B83]/40 text-[#0F6E5D] hover:bg-[#159B83]/10 dark:text-[#5fd3bd]'"
    :disabled="!count"
  >
    <component :is="look.icon" v-if="look.icon" class="h-4 w-4" aria-hidden="true" />
    {{ look.label }} ({{ count }})
  </button>
</template>
