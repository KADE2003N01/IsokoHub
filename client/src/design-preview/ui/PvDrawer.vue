<script setup>
// Right-side panel on desktop and tablet, full-screen sheet on phones (plan 2.1 Drawer).
import { watch, onBeforeUnmount } from "vue";
import { X } from "lucide-vue-next";
const props = defineProps({ open: Boolean, title: String, subtitle: String, width: { type: String, default: "lg:w-[36rem]" } });
const emit = defineEmits(["close"]);
const onKey = (e) => e.key === "Escape" && emit("close");
function lock(v) {
  document.body.style.overflow = v ? "hidden" : "";
  v ? window.addEventListener("keydown", onKey) : window.removeEventListener("keydown", onKey);
}
watch(() => props.open, lock, { immediate: true });
onBeforeUnmount(() => lock(false));
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="open" class="fixed inset-0 z-[55] bg-[#0b1d28]/55" @mousedown.self="emit('close')">
        <section
          class="absolute inset-y-0 right-0 flex w-full flex-col bg-card shadow-2xl sm:w-[80vw]"
          :class="width"
          role="dialog"
          aria-modal="true"
          :aria-label="title"
        >
          <header class="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
            <div class="min-w-0">
              <h2 class="display truncate text-xl font-bold text-[#193B50]">{{ title }}</h2>
              <p v-if="subtitle" class="mt-0.5 text-sm text-muted">{{ subtitle }}</p>
            </div>
            <div class="flex items-center gap-1">
              <slot name="head" />
              <button class="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-paper-2 hover:text-ink" aria-label="Close" @click="emit('close')">
                <X class="h-5 w-5" />
              </button>
            </div>
          </header>
          <div class="flex-1 overflow-y-auto px-5 py-5">
            <slot />
          </div>
          <footer v-if="$slots.footer" class="flex flex-wrap justify-end gap-2 border-t border-line bg-card px-5 py-3">
            <slot name="footer" />
          </footer>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>
