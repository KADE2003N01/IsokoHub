<script>
const openModals = []; // shared by every Modal instance
</script>

<script setup>
import { watch, onBeforeUnmount } from "vue";
const props = defineProps({
  open: Boolean,
  title: String,
  width: { type: String, default: "max-w-lg" },
});
const emit = defineEmits(["close"]);

// Windows can open on top of each other (e.g. "Adjust image" over a form): Escape closes only
// the top one, and the page stays unscrollable until the last one closes.
const me = Symbol("modal");
const onKey = (e) => e.key === "Escape" && openModals.at(-1) === me && emit("close");
function setOpen(v) {
  const i = openModals.indexOf(me);
  if (v && i < 0) openModals.push(me);
  if (!v && i >= 0) openModals.splice(i, 1);
  document.body.style.overflow = openModals.length ? "hidden" : "";
  v ? window.addEventListener("keydown", onKey) : window.removeEventListener("keydown", onKey);
}
watch(() => props.open, setOpen, { immediate: true });
onBeforeUnmount(() => setOpen(false));
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="open" class="fixed inset-0 z-[60] flex items-end justify-center bg-black/55 sm:items-center sm:p-6" @mousedown.self="emit('close')">
        <div class="flex max-h-[92vh] w-full flex-col rounded-t-2xl bg-card shadow-2xl sm:rounded-xl" :class="width" role="dialog" :aria-label="title">
          <header v-if="title" class="flex items-center justify-between gap-4 border-b border-line px-5 py-4">
            <h2 class="display text-xl font-semibold">{{ title }}</h2>
            <button class="-mr-2 inline-flex items-center justify-center rounded-md p-2 text-muted hover:bg-paper-2 hover:text-ink [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11" aria-label="Close" @click="emit('close')">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </header>
          <div class="overflow-y-auto px-5 py-5">
            <slot />
          </div>
          <footer v-if="$slots.footer" class="flex justify-end gap-2 border-t border-line px-5 py-3.5">
            <slot name="footer" />
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
