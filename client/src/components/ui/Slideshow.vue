<script setup>
// A slideshow with ‹ › buttons, dots, swipe and arrow keys. Each picture is shown WHOLE
// (as the person adjusted it); any space around it is filled with a blurred copy of the
// same picture, so nothing they chose is cut off.
// slides: [{ url, alt, title?, subtitle?, key? }]. Emits "open" with the slide clicked.
import { ref, computed, watch, onMounted, onBeforeUnmount } from "vue";
import { assetUrl } from "../../lib/urls.js";

const props = defineProps({
  slides: { type: Array, default: () => [] },
  interval: { type: Number, default: 5000 },
  label: { type: String, default: "Slideshow" },
});
const emit = defineEmits(["open"]);

const index = ref(0);
const paused = ref(false);
const count = computed(() => props.slides.length);
const reduceMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
watch(count, (n) => { if (index.value >= n) index.value = 0; });

let timer = null;
function restart() {
  clearInterval(timer);
  if (reduceMotion || count.value < 2) return;
  timer = setInterval(() => { if (!paused.value && document.visibilityState === "visible") index.value = (index.value + 1) % count.value; }, props.interval);
}
// Going back or forward by hand restarts the clock, so the chosen picture stays up a full turn.
function go(i) {
  index.value = (i + count.value) % count.value;
  restart();
}
onMounted(restart);
watch(count, restart);
onBeforeUnmount(() => clearInterval(timer));

let touchX = null;
function touchEnd(e) {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  touchX = null;
  if (Math.abs(dx) > 40) go(index.value + (dx < 0 ? 1 : -1));
}
</script>

<template>
  <div
    v-if="count"
    class="ss group relative h-full w-full overflow-hidden bg-[#1f2a33]"
    role="region"
    aria-roledescription="carousel"
    :aria-label="label"
    tabindex="0"
    @mouseenter="paused = true"
    @mouseleave="paused = false"
    @focusin="paused = true"
    @focusout="paused = false"
    @keydown.left.prevent="go(index - 1)"
    @keydown.right.prevent="go(index + 1)"
    @touchstart.passive="touchX = $event.touches[0].clientX"
    @touchend="touchEnd"
  >
    <div
      v-for="(s, i) in slides"
      :key="s.key ?? i"
      class="ss-slide absolute inset-0"
      :class="{ 'ss-on': i === index }"
      :aria-hidden="i !== index"
      role="group"
      aria-roledescription="slide"
      :aria-label="`${i + 1} of ${count}`"
    >
      <img :src="assetUrl(s.url)" alt="" aria-hidden="true" class="absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-xl" />
      <button type="button" class="absolute inset-0 h-full w-full cursor-pointer" :tabindex="i === index ? 0 : -1" :aria-label="s.title ? `Open ${s.title}` : s.alt" @click="emit('open', s)">
        <img :src="assetUrl(s.url)" :alt="s.alt || s.title || ''" :loading="i === 0 ? 'eager' : 'lazy'" class="relative h-full w-full object-contain" />
      </button>
      <div v-if="s.title" class="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-4 pb-3 pt-10 text-white sm:px-6 sm:pb-4">
        <slot name="caption" :slide="s">
          <p class="truncate text-base font-semibold sm:text-lg">{{ s.title }}</p>
          <p v-if="s.subtitle" class="num text-sm opacity-90">{{ s.subtitle }}</p>
        </slot>
      </div>
    </div>

    <template v-if="count > 1">
      <button type="button" class="ss-arrow left-2 sm:left-3" aria-label="Previous picture" @click.stop="go(index - 1)">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
      </button>
      <button type="button" class="ss-arrow right-2 sm:right-3" aria-label="Next picture" @click.stop="go(index + 1)">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
      </button>
      <div class="absolute right-3 top-3 z-10 flex gap-1.5">
        <button
          v-for="(s, i) in slides"
          :key="s.key ?? i"
          type="button"
          class="h-2 rounded-full transition-all"
          :class="i === index ? 'w-5 bg-white' : 'w-2 bg-white/55 hover:bg-white/80'"
          :aria-label="`Show picture ${i + 1}`"
          :aria-current="i === index"
          @click.stop="go(i)"
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
.ss-slide { opacity: 0; visibility: hidden; transition: opacity 0.6s, visibility 0.6s; }
.ss-slide.ss-on { opacity: 1; visibility: visible; }
.ss-arrow {
  position: absolute; top: 50%; z-index: 10; transform: translateY(-50%);
  display: grid; place-items: center; width: 2.5rem; height: 2.5rem; border-radius: 9999px;
  background: rgba(255, 255, 255, 0.88); color: #193b50; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
  transition: background 0.15s, transform 0.15s;
}
.ss-arrow:hover { background: #fff; transform: translateY(-50%) scale(1.06); }
.ss-arrow:focus-visible { outline: 3px solid #159b83; outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { .ss-slide { transition: none; } }
</style>
