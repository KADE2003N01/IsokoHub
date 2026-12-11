<script setup>
// Frame for an Admin Portal data table:
//   - filters slot on the left; "Rows" (10/25/50/100) and Expand / Collapse on the right
//   - expanded = the table fills the whole window (Esc or Collapse returns to normal)
//   - the table scrolls sideways inside its own box on narrow screens, first column pinned,
//     with a hint when there is more to the right
//   - loading / error / empty states and the pager
// `state` is a usePlatformList() result (or anything with the same fields and load / setPageSize).
import { ref, watch, onMounted, onBeforeUnmount, nextTick } from "vue";
import { Maximize2, Minimize2, MoveHorizontal } from "lucide-vue-next";
import { PAGE_SIZES } from "../../composables/usePlatformList.js";
import LoadState from "./LoadState.vue";
import Pager from "./Pager.vue";

const props = defineProps({
  state: { type: Object, required: true },
  title: { type: String, default: "" },
  emptyText: { type: String, default: "Nothing here." },
});

const expanded = ref(false);
const scroller = ref(null);
const moreRight = ref(false);

function measure() {
  const el = scroller.value;
  moreRight.value = !!el && el.scrollWidth - el.clientWidth - el.scrollLeft > 4;
}
function toggle() {
  expanded.value = !expanded.value;
}
function onKey(e) {
  if (e.key === "Escape" && expanded.value) expanded.value = false;
}
let ro;
onMounted(() => {
  window.addEventListener("keydown", onKey);
  ro = new ResizeObserver(measure);
  watch(scroller, (el) => el && ro.observe(el), { immediate: true });
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  ro?.disconnect();
  document.documentElement.style.overflow = "";
});
watch(expanded, async (on) => {
  document.documentElement.style.overflow = on ? "hidden" : ""; // no page scroll behind the expanded table
  await nextTick();
  measure();
});
watch(() => props.state.items, async () => (await nextTick(), measure()));
</script>

<template>
  <section :class="expanded ? 'fixed inset-0 z-50 flex flex-col overflow-hidden bg-paper p-3 sm:p-6' : ''" :aria-label="title || undefined" :role="expanded ? 'dialog' : undefined" :aria-modal="expanded || undefined">
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <p v-if="expanded && title" class="basis-full text-lg font-semibold sm:mr-2 sm:basis-auto">{{ title }}</p>
      <!-- Phones: filters take a full row (inputs full width), Rows + Expand go on the next row. -->
      <div class="dt-filters flex min-w-0 basis-full flex-wrap gap-2 sm:flex-1 sm:basis-auto"><slot name="filters" /></div>
      <label class="ml-auto flex items-center gap-2 text-sm text-ink-2">
        Rows
        <select class="field w-auto py-1.5" :value="state.pageSize" aria-label="Rows per page" @change="state.setPageSize?.(Number($event.target.value))">
          <option v-for="n in PAGE_SIZES" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <button type="button" class="btn btn-sm btn-outline" :title="expanded ? 'Collapse (Esc)' : 'Expand to full window'" :aria-pressed="expanded" @click="toggle">
        <component :is="expanded ? Minimize2 : Maximize2" class="h-4 w-4" aria-hidden="true" />
        <span class="hidden sm:inline">{{ expanded ? "Collapse" : "Expand" }}</span>
      </button>
    </div>

    <div :class="expanded ? 'min-h-0 flex-1 overflow-y-auto' : ''">
      <LoadState :loading="state.loading" :error="state.error" :empty="!state.items.length" :empty-text="emptyText" @retry="state.load()">
        <p v-if="moreRight" class="mb-2 flex items-center gap-1.5 text-xs text-muted lg:hidden"><MoveHorizontal class="h-3.5 w-3.5" aria-hidden="true" />Swipe sideways to see more columns</p>
        <div ref="scroller" class="dt-scroll overflow-x-auto overscroll-x-contain rounded-xl border border-line bg-card" tabindex="0" :aria-label="title ? `${title} table, scrolls sideways` : 'Table, scrolls sideways'" @scroll.passive="measure">
          <slot />
        </div>
        <Pager :page="state.page" :pages="state.pages" :total="state.total" @go="state.load" />
      </LoadState>
    </div>
  </section>
</template>
