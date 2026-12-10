<script setup>
// "User Reference: 48271639" — the permanent eight-digit account number (set by the server).
// Only for the account holder, administrators and the owner: never on public storefront pages.
import { ref } from "vue";

const props = defineProps({
  value: { type: String, default: "" },
  label: { type: String, default: "User Reference" },
  copy: { type: Boolean, default: false },
});
const copied = ref(false);
async function copyRef() {
  try {
    await navigator.clipboard.writeText(props.value);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1500);
  } catch {
    /* clipboard not available */
  }
}
</script>

<template>
  <span v-if="value" class="inline-flex items-center gap-1.5 text-sm">
    <span class="text-muted">{{ label }}:</span>
    <span class="num font-semibold tracking-wider text-ink">{{ value }}</span>
    <button v-if="copy" type="button" class="rounded px-1.5 py-0.5 text-xs text-muted hover:bg-paper-2 hover:text-ink" :aria-label="`Copy ${label}`" @click="copyRef">
      {{ copied ? "Copied" : "Copy" }}
    </button>
  </span>
</template>
