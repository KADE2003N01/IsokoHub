<script setup>
// Draws page-content blocks: one photo/video, media + text, a row of 2–4, or a slideshow.
// Used on the public pages (PageSpot) AND in the Admin Portal preview, so what the admin sees
// is what visitors get. Each block's media is [{ kind: "image" | "video", url, poster }].
// Layout follows the width of the space it's in (container queries), not the window, so the
// admin's "Phone" preview matches a real phone.
import { ref, onMounted, onBeforeUnmount } from "vue";
import { assetUrl } from "../../lib/urls.js";

const props = defineProps({
  blocks: { type: Array, default: () => [] },
  preview: { type: Boolean, default: false }, // admin preview: links don't navigate, blocks can be selected
  selected: { type: String, default: "" },
});
const emit = defineEmits(["select"]);

const reduceMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const slide = ref({});
let timer = null;
function start() {
  clearInterval(timer);
  if (reduceMotion) return;
  timer = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    const next = { ...slide.value };
    for (const b of props.blocks) if (b.type === "slides" && b.media.length > 1) next[b.id] = ((next[b.id] || 0) + 1) % b.media.length;
    slide.value = next;
  }, 4500);
}
onMounted(start);
onBeforeUnmount(() => clearInterval(timer));
// ‹ › and the dots: show that picture and restart the clock so it stays up a full turn.
function show(b, i) {
  slide.value = { ...slide.value, [b.id]: (i + b.media.length) % b.media.length };
  start();
}

const src = (u) => (u ? assetUrl(u) : "");
const autoplay = (b) => b.autoplay !== false && !reduceMotion;
const crop = (b) => ({ top: "object-top", bottom: "object-bottom" })[b.crop] || "object-center";
</script>

<template>
  <div class="pb-wrap">
    <div
      v-for="b in blocks"
      :key="b.id"
      class="pb-block"
      :class="[{ 'pb-centred': b.width === 'centred' && (b.type === 'media' || b.type === 'slides'), 'pb-sel': preview && selected === b.id, 'pb-click': preview }]"
      @click="preview && emit('select', b.id)"
    >
      <slot name="badge" :block="b" />

      <!-- One photo or video, text over the bottom -->
      <div v-if="b.type === 'media'" class="pb-frame" :class="`pb-h-${b.height}`">
        <template v-for="m in [b.media[0]]" :key="m?.url">
          <video v-if="m?.kind === 'video'" class="pb-fill" :class="crop(b)" :src="src(m.url)" :poster="src(m.poster)" :autoplay="autoplay(b)" :muted="autoplay(b)" :loop="autoplay(b)" :controls="!autoplay(b)" playsinline preload="metadata" />
          <template v-else-if="m"><img class="pb-fill pb-blur" :class="crop(b)" :src="src(m.url)" alt="" aria-hidden="true" loading="lazy" /><img class="pb-fill pb-whole" :src="src(m.url)" :alt="b.title || ''" loading="lazy" /></template>
        </template>
        <div v-if="preview && !b.media.length" class="pb-empty">No photo or video chosen yet</div>
        <div v-if="b.title || b.text || b.button" class="pb-over">
          <h3 v-if="b.title" class="pb-title">{{ b.title }}</h3>
          <p v-if="b.text" class="pb-text">{{ b.text }}</p>
          <a v-if="b.button && preview" href="#" class="pb-cta" @click.prevent>{{ b.button }}</a>
          <RouterLink v-else-if="b.button" :to="b.link" class="pb-cta">{{ b.button }}</RouterLink>
        </div>
      </div>

      <!-- Media beside text (stacks on small screens, media first) -->
      <div v-else-if="b.type === 'split'" class="pb-split" :class="{ 'pb-right': b.side === 'right' }">
        <div class="pb-frame pb-split-media" :class="`pb-h-${b.height}`">
          <template v-for="m in [b.media[0]]" :key="m?.url">
            <video v-if="m?.kind === 'video'" class="pb-fill" :class="crop(b)" :src="src(m.url)" :poster="src(m.poster)" :autoplay="autoplay(b)" :muted="autoplay(b)" :loop="autoplay(b)" :controls="!autoplay(b)" playsinline preload="metadata" />
            <template v-else-if="m"><img class="pb-fill pb-blur" :class="crop(b)" :src="src(m.url)" alt="" aria-hidden="true" loading="lazy" /><img class="pb-fill pb-whole" :src="src(m.url)" :alt="b.title || ''" loading="lazy" /></template>
          </template>
          <div v-if="preview && !b.media.length" class="pb-empty">No photo or video chosen yet</div>
        </div>
        <div class="pb-split-text">
          <h3 v-if="b.title" class="pb-split-title">{{ b.title }}</h3>
          <p v-if="b.text" class="pb-split-p">{{ b.text }}</p>
          <a v-if="b.button && preview" href="#" class="pb-cta" @click.prevent>{{ b.button }}</a>
          <RouterLink v-else-if="b.button" :to="b.link" class="pb-cta">{{ b.button }}</RouterLink>
        </div>
      </div>

      <!-- Row of 2–4 -->
      <div v-else-if="b.type === 'row'">
        <h3 v-if="b.title" class="pb-row-title">{{ b.title }}</h3>
        <div class="pb-row" :class="`pb-n${b.media.length}`">
          <div v-for="(m, i) in b.media" :key="i" class="pb-frame pb-tile" :class="`pb-h-${b.height}`">
            <video v-if="m.kind === 'video'" class="pb-fill" :class="crop(b)" :src="src(m.url)" :poster="src(m.poster)" :autoplay="autoplay(b)" :muted="autoplay(b)" :loop="autoplay(b)" :controls="!autoplay(b)" playsinline preload="metadata" />
            <template v-else><img class="pb-fill pb-blur" :class="crop(b)" :src="src(m.url)" alt="" aria-hidden="true" loading="lazy" /><img class="pb-fill pb-whole" :src="src(m.url)" :alt="(b.caps || [])[i] || ''" loading="lazy" /></template>
            <span v-if="(b.caps || [])[i]" class="pb-cap">{{ b.caps[i] }}</span>
          </div>
        </div>
      </div>

      <!-- Slideshow -->
      <div v-else-if="b.type === 'slides'" class="pb-frame" :class="`pb-h-${b.height}`">
        <div v-for="(m, i) in b.media" :key="i" class="pb-slide" :class="{ 'pb-on': (slide[b.id] || 0) === i }" :aria-hidden="(slide[b.id] || 0) !== i">
          <video v-if="m.kind === 'video'" class="pb-fill" :class="crop(b)" :src="src(m.url)" :poster="src(m.poster)" autoplay muted loop playsinline preload="metadata" />
          <template v-else><img class="pb-fill pb-blur" :class="crop(b)" :src="src(m.url)" alt="" aria-hidden="true" loading="lazy" /><img class="pb-fill pb-whole" :src="src(m.url)" :alt="i === 0 ? b.title || '' : ''" loading="lazy" /></template>
        </div>
        <div v-if="b.title || b.text || b.button" class="pb-over">
          <h3 v-if="b.title" class="pb-title">{{ b.title }}</h3>
          <p v-if="b.text" class="pb-text">{{ b.text }}</p>
          <a v-if="b.button && preview" href="#" class="pb-cta" @click.prevent>{{ b.button }}</a>
          <RouterLink v-else-if="b.button" :to="b.link" class="pb-cta">{{ b.button }}</RouterLink>
        </div>
        <template v-if="b.media.length > 1">
          <button type="button" class="pb-arrow pb-prev" aria-label="Previous picture" @click.stop="show(b, (slide[b.id] || 0) - 1)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
          </button>
          <button type="button" class="pb-arrow pb-next" aria-label="Next picture" @click.stop="show(b, (slide[b.id] || 0) + 1)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
          </button>
        </template>
        <div class="pb-dots">
          <button v-for="(m, i) in b.media" :key="i" type="button" :class="{ 'pb-on': (slide[b.id] || 0) === i }" :aria-label="`Show picture ${i + 1}`" @click.stop="show(b, i)" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pb-wrap { container-type: inline-size; display: flex; flex-direction: column; gap: 1.25rem; }
.pb-block { position: relative; }
.pb-centred { width: 100%; max-width: 760px; margin-inline: auto; }
.pb-click { cursor: pointer; }
.pb-sel { outline: 3px solid #159b83; outline-offset: 3px; border-radius: 1rem; }
.pb-frame { position: relative; overflow: hidden; border-radius: 1rem; background: #1f2a33; }
.pb-empty { position: absolute; inset: 0; display: grid; place-items: center; padding: 1rem; text-align: center; color: #fca5a5; font-weight: 600; font-size: 0.9rem; border: 2px dashed #f87171; border-radius: inherit; }
.pb-fill { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
/* Photos are shown whole, exactly as adjusted when uploaded; a blurred copy fills any space around them. */
.pb-blur { transform: scale(1.1); filter: blur(20px); opacity: 0.6; }
.pb-whole { object-fit: contain; }
.pb-h-short { height: 200px; } .pb-h-medium { height: 320px; } .pb-h-tall { height: 460px; }
@container (max-width: 640px) { .pb-h-short { height: 150px; } .pb-h-medium { height: 220px; } .pb-h-tall { height: 320px; } }
.pb-over { position: absolute; inset: auto 0 0 0; z-index: 2; padding: 1.25rem 1.5rem; color: #fff; background: linear-gradient(transparent, rgba(0, 0, 0, 0.68)); }
.pb-title { margin: 0; font-size: 1.6rem; font-weight: 700; line-height: 1.15; }
.pb-text { margin: 0.3rem 0 0; max-width: 40rem; opacity: 0.92; }
@container (max-width: 640px) { .pb-over { padding: 1rem; } .pb-title { font-size: 1.2rem; } .pb-text { font-size: 0.9rem; } }
.pb-cta { display: inline-block; margin-top: 0.8rem; background: #159b83; color: #fff; padding: 0.55rem 1rem; border-radius: 0.6rem; font-weight: 600; font-size: 0.9rem; text-decoration: none; }
.pb-cta:hover { background: #12866f; text-decoration: none; }
.pb-split { display: grid; grid-template-columns: 1.1fr 1fr; overflow: hidden; border-radius: 1rem; background: var(--color-paper-2, #f4f5f6); }
.pb-split .pb-split-media { border-radius: 0; }
.pb-right .pb-split-media { order: 2; }
.pb-split-text { align-self: center; padding: 1.75rem 2rem; }
.pb-split-title { margin: 0 0 0.4rem; font-size: 1.6rem; font-weight: 700; line-height: 1.15; }
.pb-split-p { margin: 0; color: var(--color-ink-2, #555); }
@container (max-width: 640px) {
  .pb-split { grid-template-columns: 1fr; }
  .pb-right .pb-split-media { order: 0; }
  .pb-split-text { padding: 1rem 1.1rem 1.2rem; }
  .pb-split-title { font-size: 1.2rem; }
}
.pb-row-title { margin: 0 0 0.75rem; font-size: 1.35rem; font-weight: 700; }
.pb-row { display: grid; gap: 0.75rem; }
.pb-n2 { grid-template-columns: repeat(2, 1fr); } .pb-n3 { grid-template-columns: repeat(3, 1fr); } .pb-n4 { grid-template-columns: repeat(4, 1fr); }
@container (max-width: 640px) { .pb-n3, .pb-n4 { grid-template-columns: repeat(2, 1fr); } .pb-row .pb-h-short { height: 130px; } .pb-row .pb-h-medium { height: 170px; } .pb-row .pb-h-tall { height: 230px; } }
.pb-cap { position: absolute; inset: auto 0 0 0; z-index: 2; padding: 0.5rem 0.7rem; color: #fff; font-weight: 600; font-size: 0.9rem; background: linear-gradient(transparent, rgba(0, 0, 0, 0.6)); }
.pb-slide { position: absolute; inset: 0; opacity: 0; transition: opacity 0.7s; }
.pb-slide.pb-on { opacity: 1; }
.pb-dots { position: absolute; z-index: 3; top: 0.75rem; right: 0.9rem; display: flex; gap: 0.4rem; }
.pb-dots button { width: 9px; height: 9px; padding: 0; border: 0; border-radius: 50%; background: rgba(255, 255, 255, 0.55); cursor: pointer; }
.pb-dots button.pb-on { background: #fff; }
.pb-arrow { position: absolute; top: 50%; z-index: 3; transform: translateY(-50%); display: grid; place-items: center; width: 2.5rem; height: 2.5rem; padding: 0; border: 0; border-radius: 9999px; background: rgba(255, 255, 255, 0.88); color: #193b50; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25); cursor: pointer; }
.pb-arrow:hover { background: #fff; }
.pb-arrow:focus-visible { outline: 3px solid #159b83; outline-offset: 2px; }
.pb-prev { left: 0.75rem; } .pb-next { right: 0.75rem; }
</style>
