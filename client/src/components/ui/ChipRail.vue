<script setup>
// One line of filter chips that never wraps. The `pinned` slot (e.g. "All 9") stays fixed on the
// left; the default slot scrolls sideways: swipe on touch screens, mouse wheel or the arrow
// buttons on computers. Edges fade where more chips are hidden, and the selected chip
// (.chip-on) is scrolled into view, so a filter picked from a link is always visible.
import { ref, onMounted, onBeforeUnmount, nextTick, watch } from "vue";
import { ChevronLeft, ChevronRight } from "lucide-vue-next";

const props = defineProps({
  label: { type: String, default: "Filters" }, // accessible name of the group
  tag: { type: String, default: "div" }, // "nav" for rows of links
  active: { type: [String, Number, Boolean], default: null }, // change it to re-centre the selected chip
});

const track = ref(null);
const canLeft = ref(false);
const canRight = ref(false);
function measure() {
  const el = track.value;
  if (!el) return;
  canLeft.value = el.scrollLeft > 2;
  canRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
}
function page(dir) {
  userScrolled = true;
  const el = track.value;
  el?.scrollBy({ left: dir * Math.max(160, el.clientWidth * 0.8), behavior: "smooth" });
}
// A vertical mouse wheel scrolls the row sideways (only when there's somewhere to go,
// so the page keeps scrolling normally otherwise).
function wheel(e) {
  const el = track.value;
  if (!el || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  const max = el.scrollWidth - el.clientWidth;
  if (max <= 0) return;
  const next = Math.min(max, Math.max(0, el.scrollLeft + e.deltaY));
  if (next === el.scrollLeft) return;
  e.preventDefault();
  el.scrollLeft = next;
}
function showActive() {
  const el = track.value;
  const on = el?.querySelector(".chip-on");
  if (!on) return;
  const left = on.offsetLeft - el.offsetLeft;
  if (left < el.scrollLeft || left + on.offsetWidth > el.scrollLeft + el.clientWidth) {
    el.scrollTo({ left: Math.max(0, left - el.clientWidth / 2 + on.offsetWidth / 2) });
  }
}

let observer;
let mutations;
let userScrolled = false; // once the person scrolls the row, stop moving it for them
function refresh() {
  if (!track.value) return;
  for (const child of track.value.children) observer.observe(child);
  measure();
  if (!userScrolled) showActive();
}
onMounted(async () => {
  await nextTick();
  observer = new ResizeObserver(measure);
  observer.observe(track.value);
  // Chips often arrive after the row is drawn (data loading), or the selection changes class:
  // re-measure and bring the selected chip into view then too.
  mutations = new MutationObserver(refresh);
  mutations.observe(track.value, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  refresh();
});
onBeforeUnmount(() => {
  observer?.disconnect();
  mutations?.disconnect();
});
watch(
  () => props.active,
  async () => {
    userScrolled = false; // a new selection: show it
    await nextTick();
    showActive();
    measure();
  },
);
</script>

<template>
  <component :is="tag" class="flex min-w-0 items-center gap-2" :aria-label="label" :role="tag === 'nav' ? undefined : 'group'">
    <div v-if="$slots.pinned" class="flex shrink-0 items-center gap-2 border-r border-line pr-2">
      <slot name="pinned" />
    </div>
    <div class="relative min-w-0 flex-1">
      <div
        ref="track"
        class="no-scrollbar flex gap-2 overflow-x-auto scroll-smooth py-0.5 [&>*]:shrink-0"
        :style="{
          maskImage: `linear-gradient(to right, ${canLeft ? 'transparent, #000 2.5rem' : '#000, #000'}, ${canRight ? '#000 calc(100% - 2.5rem), transparent' : '#000'})`,
          WebkitMaskImage: `linear-gradient(to right, ${canLeft ? 'transparent, #000 2.5rem' : '#000, #000'}, ${canRight ? '#000 calc(100% - 2.5rem), transparent' : '#000'})`,
        }"
        @scroll.passive="measure"
        @wheel="userScrolled = true; wheel($event)"
        @touchstart.passive="userScrolled = true"
        @pointerdown="userScrolled = true"
      >
        <slot />
      </div>
      <!-- Arrows: computers only (touch screens swipe). Hidden from screen readers, which read every chip. -->
      <button v-if="canLeft" type="button" tabindex="-1" aria-hidden="true" class="absolute left-0 top-1/2 hidden h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-line-2 bg-card text-ink-2 shadow-sm hover:text-ink [@media(hover:hover)]:flex" @click="page(-1)">
        <ChevronLeft class="h-4 w-4" />
      </button>
      <button v-if="canRight" type="button" tabindex="-1" aria-hidden="true" class="absolute right-0 top-1/2 hidden h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-line-2 bg-card text-ink-2 shadow-sm hover:text-ink [@media(hover:hover)]:flex" @click="page(1)">
        <ChevronRight class="h-4 w-4" />
      </button>
    </div>
  </component>
</template>
