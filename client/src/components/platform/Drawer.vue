<script setup>
// Right-hand detail panel (full screen on phones).
import { watch, onBeforeUnmount } from "vue";
const props = defineProps({ open: Boolean, title: String });
const emit = defineEmits(["close"]);
const onKey = (e) => e.key === "Escape" && emit("close");
watch(() => props.open, (v) => (v ? window.addEventListener("keydown", onKey) : window.removeEventListener("keydown", onKey)), { immediate: true });
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="fixed inset-0 z-50 flex justify-end bg-black/40" @mousedown.self="emit('close')">
      <aside class="flex h-full w-full max-w-2xl flex-col bg-card shadow-2xl" role="dialog" :aria-label="title">
        <header class="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 class="display min-w-0 truncate text-xl font-semibold">{{ title }}</h2>
          <button class="-mr-2 rounded-md p-2 text-muted hover:bg-paper-2 hover:text-ink" aria-label="Close" @click="emit('close')">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </header>
        <div class="flex-1 overflow-y-auto px-5 py-5"><slot /></div>
        <footer v-if="$slots.actions" class="flex flex-wrap gap-2 border-t border-line px-5 py-3.5"><slot name="actions" /></footer>
      </aside>
    </div>
  </Teleport>
</template>
