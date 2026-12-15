<script setup>
// Right-hand detail panel (full screen on phones). Wide by default so detailed records and
// their actions fit without cramped columns; pass width for a narrower panel.
import { watch, onBeforeUnmount } from "vue";
const props = defineProps({ open: Boolean, title: String, width: { type: String, default: "max-w-5xl" } });
const emit = defineEmits(["close"]);
const onKey = (e) => e.key === "Escape" && emit("close");
watch(() => props.open, (v) => (v ? window.addEventListener("keydown", onKey) : window.removeEventListener("keydown", onKey)), { immediate: true });
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="fixed inset-0 z-50 flex justify-end bg-black/40" @mousedown.self="emit('close')">
      <aside class="flex h-full w-full flex-col bg-card shadow-2xl" :class="width" role="dialog" :aria-label="title">
        <header class="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 class="display min-w-0 truncate text-xl font-semibold">{{ title }}</h2>
          <button class="-mr-2 rounded-md p-2 text-muted hover:bg-paper-2 hover:text-ink" aria-label="Close" @click="emit('close')">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </header>
        <div class="flex-1 overflow-y-auto px-5 py-5 sm:px-8"><slot /></div>
        <footer v-if="$slots.actions" class="wf-actions flex flex-wrap gap-2 border-t border-line px-5 py-3.5 sm:px-8"><slot name="actions" /></footer>
      </aside>
    </div>
  </Teleport>
</template>
