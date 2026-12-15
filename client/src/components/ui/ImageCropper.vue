<script setup>
// Adjust an image before it is uploaded: drag to move, slider / mouse wheel / +/- keys to zoom.
// Zooming out below "fill" fits the whole photo inside the frame (the empty edges are filled
// white), so no part has to be cut off by accident. The frame has the shape the image is shown
// in (a circle for profile photos). Runs entirely in the browser; nothing is sent until "Save".
import { computed, onBeforeUnmount, ref, watch } from "vue";
import Modal from "./Modal.vue";

const props = defineProps({
  file: { type: Object, default: null },
  busy: Boolean,
  /** width / height of the frame; null = the photo's own shape */
  aspect: { type: Number, default: 1 },
  round: Boolean,
  /** width of the saved image in pixels */
  outWidth: { type: Number, default: 1600 },
  title: { type: String, default: "Adjust your image" },
  hint: { type: String, default: "Drag to position the image, then zoom in or out. Zoom all the way out to keep the whole photo." },
  saveLabel: { type: String, default: "Save" },
  /** optional frame shapes to choose from: [{ label, value }] (value null = original shape) */
  ratios: { type: Array, default: () => [] },
  /** show "Use as is" (uploads the original file unchanged) */
  allowOriginal: { type: Boolean, default: true },
});
const emit = defineEmits(["cancel", "save"]);

const BOX = 320; // longest side of the frame in CSS pixels
const src = ref("");
const img = ref(null);
const natural = ref({ w: 1, h: 1 });
const ratio = ref(props.aspect);
const zoom = ref(1);
const x = ref(0); // image centre offset from the frame centre
const y = ref(0);
const error = ref("");

watch(
  () => props.file,
  (f) => {
    if (src.value) URL.revokeObjectURL(src.value);
    src.value = f ? URL.createObjectURL(f) : "";
    ratio.value = props.aspect;
    zoom.value = 1;
    x.value = 0;
    y.value = 0;
    error.value = "";
  },
  { immediate: true },
);
onBeforeUnmount(() => src.value && URL.revokeObjectURL(src.value));

function loaded(e) {
  natural.value = { w: e.target.naturalWidth || 1, h: e.target.naturalHeight || 1 };
}
const frameRatio = computed(() => ratio.value || natural.value.w / natural.value.h);
const view = computed(() => (frameRatio.value >= 1 ? { w: BOX, h: BOX / frameRatio.value } : { w: BOX * frameRatio.value, h: BOX }));
const cover = computed(() => Math.max(view.value.w / natural.value.w, view.value.h / natural.value.h));
const contain = computed(() => Math.min(view.value.w / natural.value.w, view.value.h / natural.value.h));
const minZoom = computed(() => +(contain.value / cover.value).toFixed(3)); // 1 when the shapes match
const scale = computed(() => cover.value * zoom.value);
const shown = computed(() => ({ w: natural.value.w * scale.value, h: natural.value.h * scale.value }));

function clamp() {
  // Larger than the frame: no empty edge may show. Smaller: it must stay inside the frame.
  const mx = Math.abs(shown.value.w - view.value.w) / 2;
  const my = Math.abs(shown.value.h - view.value.h) / 2;
  x.value = Math.min(mx, Math.max(-mx, x.value));
  y.value = Math.min(my, Math.max(-my, y.value));
}
watch([zoom, ratio], clamp);
watch(ratio, () => {
  zoom.value = 1;
  x.value = 0;
  y.value = 0;
});
const left = computed(() => view.value.w / 2 - shown.value.w / 2 + x.value);
const top = computed(() => view.value.h / 2 - shown.value.h / 2 + y.value);
const setZoom = (z) => (zoom.value = Math.min(3, Math.max(minZoom.value, +z.toFixed(3))));

let drag = null;
function down(e) {
  drag = { px: e.clientX, py: e.clientY, x: x.value, y: y.value };
  e.currentTarget.setPointerCapture(e.pointerId);
}
function move(e) {
  if (!drag) return;
  x.value = drag.x + (e.clientX - drag.px);
  y.value = drag.y + (e.clientY - drag.py);
  clamp();
}
const up = () => (drag = null);
const wheel = (e) => setZoom(zoom.value - Math.sign(e.deltaY) * 0.1);
function key(e) {
  const step = e.shiftKey ? 20 : 5;
  const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
  if (moves[e.key]) {
    e.preventDefault();
    x.value += moves[e.key][0];
    y.value += moves[e.key][1];
    clamp();
  } else if (e.key === "+" || e.key === "=") setZoom(zoom.value + 0.1);
  else if (e.key === "-") setZoom(zoom.value - 0.1);
}
function reset(fit) {
  zoom.value = fit ? minZoom.value : 1;
  x.value = 0;
  y.value = 0;
}

async function save() {
  try {
    const outW = props.outWidth;
    const outH = Math.round(outW / frameRatio.value);
    const f = outW / view.value.w;
    const png = props.file?.type === "image/png" && !props.round; // keep transparency (logos)
    const canvas = Object.assign(document.createElement("canvas"), { width: outW, height: outH });
    const ctx = canvas.getContext("2d");
    if (!png) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, outW, outH);
    }
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img.value, left.value * f, top.value * f, shown.value.w * f, shown.value.h * f);
    const type = png ? "image/png" : "image/jpeg";
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.88));
    if (!blob) throw new Error("no image");
    const base = (props.file?.name || "image").replace(/\.[^.]+$/, "");
    emit("save", new File([blob], `${base}.${png ? "png" : "jpg"}`, { type }));
  } catch {
    error.value = "This image couldn't be prepared. Try another JPG or PNG.";
  }
}

const PREVIEW = 56;
const pv = computed(() => PREVIEW / Math.max(view.value.w, view.value.h));
</script>

<template>
  <Modal :open="!!file" :title="title" width="max-w-md" @close="emit('cancel')">
    <div class="px-5 py-4">
      <p class="text-sm text-ink-2">{{ hint }}</p>
      <div v-if="ratios.length" class="mt-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Frame shape">
        <button
          v-for="r in ratios"
          :key="r.label"
          type="button"
          role="radio"
          :aria-checked="ratio === r.value"
          class="rounded-md border px-2.5 py-1 text-xs font-medium transition"
          :class="ratio === r.value ? 'border-[#159B83] bg-[#159B83] text-white' : 'border-line text-ink-2 hover:bg-paper-2'"
          @click="ratio = r.value"
        >
          {{ r.label }}
        </button>
      </div>
      <div class="mt-4 flex justify-center" :style="{ minHeight: BOX + 'px' }">
        <div
          class="relative cursor-grab touch-none select-none self-center overflow-hidden rounded-xl bg-white outline-none ring-1 ring-line focus-visible:ring-2 focus-visible:ring-[#159B83] active:cursor-grabbing"
          :style="{ width: view.w + 'px', height: view.h + 'px' }"
          tabindex="0"
          role="application"
          aria-label="Image position. Use arrow keys to move, plus and minus to zoom."
          @pointerdown="down"
          @pointermove="move"
          @pointerup="up"
          @pointercancel="up"
          @wheel.prevent="wheel"
          @keydown="key"
        >
          <img
            v-if="src"
            ref="img"
            :src="src"
            alt=""
            draggable="false"
            class="pointer-events-none absolute max-w-none"
            :style="{ width: shown.w + 'px', height: shown.h + 'px', left: left + 'px', top: top + 'px' }"
            @load="loaded"
          />
          <!-- Profile photos: everything outside the circle is dimmed (cropped away). -->
          <div v-if="round" class="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_999px_rgba(25,59,80,0.55)] ring-2 ring-white/90" />
          <div v-else class="pointer-events-none absolute inset-0 rounded-xl ring-2 ring-inset ring-white/80" />
        </div>
      </div>
      <div class="mt-4 flex items-center gap-3">
        <span class="text-xs text-muted" aria-hidden="true">−</span>
        <input :value="zoom" type="range" :min="minZoom" max="3" step="0.01" class="flex-1 accent-[#159B83]" aria-label="Zoom" @input="setZoom(+$event.target.value)" />
        <span class="text-xs text-muted" aria-hidden="true">+</span>
      </div>
      <div class="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div class="flex gap-1">
          <button type="button" class="btn btn-ghost btn-sm" @click="reset(false)">Fill frame</button>
          <button v-if="minZoom < 1" type="button" class="btn btn-ghost btn-sm" @click="reset(true)">Show whole photo</button>
        </div>
        <span class="flex items-center gap-2 text-xs text-muted">
          Preview
          <span class="relative overflow-hidden bg-white ring-1 ring-line" :class="round ? 'rounded-full' : 'rounded-md'" :style="{ width: view.w * pv + 'px', height: view.h * pv + 'px' }">
            <img v-if="src" :src="src" alt="" class="absolute max-w-none" :style="{ width: shown.w * pv + 'px', height: shown.h * pv + 'px', left: left * pv + 'px', top: top * pv + 'px' }" />
          </span>
        </span>
      </div>
      <p v-if="error" class="mt-3 text-sm text-danger" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <button type="button" class="btn btn-ghost" :disabled="busy" @click="emit('cancel')">Cancel</button>
      <button v-if="allowOriginal" type="button" class="btn btn-outline" :disabled="busy || !file" @click="emit('save', file)">Use as is</button>
      <button type="button" class="btn btn-primary" :disabled="busy || !src" @click="save">{{ busy ? "Saving…" : saveLabel }}</button>
    </template>
  </Modal>
</template>
