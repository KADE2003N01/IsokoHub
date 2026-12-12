<script setup>
// Search box for an Admin Portal list: search icon, the text, and a clear (×) button.
// It only holds the text (v-model). The page decides what to do with it (usually a server-side
// search after a short pause), so the same box works for every list.
import { ref } from "vue";
import { Search, X } from "lucide-vue-next";

const model = defineModel({ type: String, default: "" });
defineProps({
  placeholder: { type: String, default: "Search…" },
  label: { type: String, default: "Search" },
});
const input = ref(null);
function clear() {
  model.value = "";
  input.value?.focus();
}
/** Esc clears the text first; with nothing to clear it reaches the page (e.g. closes a full-window table). */
function onEsc(e) {
  if (!model.value) return;
  e.stopPropagation();
  clear();
}
</script>

<template>
  <div class="relative w-full max-w-xl">
    <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" />
    <input
      ref="input"
      v-model="model"
      type="search"
      class="field search-input pl-9 pr-9"
      :placeholder="placeholder"
      :aria-label="label"
      autocomplete="off"
      spellcheck="false"
      @keydown.esc="onEsc"
    />
    <button
      v-if="model"
      type="button"
      class="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-muted hover:bg-paper-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-[#159B83]"
      aria-label="Clear search"
      title="Clear search"
      @click="clear"
    >
      <X class="h-4 w-4" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
/* One clear button only: hide the browser's own × on type="search". */
.search-input::-webkit-search-cancel-button {
  -webkit-appearance: none;
  appearance: none;
}
</style>
