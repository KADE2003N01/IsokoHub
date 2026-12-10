<script setup>
// Position a profile photo before it is uploaded: drag to move, slider / mouse wheel / keys to zoom.
// The circle shows exactly what will be kept; the result is a centred 512×512 JPEG, so every
// avatar fills its round frame. Runs entirely in the browser; nothing is sent until "Save photo".
import { computed, onBeforeUnmount, ref, watch } from "vue";
import Modal from "./Modal.vue";

const props = defineProps({ file: { type: Object, default: null }, busy: Boolean });
const emit = defineEmits(["cancel", "save"]);

const VIEW = 280; // viewport size in CSS pixels
const OUT = 512; // saved image size
const src = ref("");
const img = ref(null);
const natural = ref({ w: 1, h: 1 });
const zoom = ref(1);
const x = ref(0); // image centre offset from the viewport centre
const y = ref(0);
const error = ref("");

watch(
  () => props.file,
  (f) => {
    if (src.value) URL.revokeObjectURL(src.value);
    src.value = f ? URL.createObjectURL(f) : "";
    zoom.value = 1;
    x.value = 0;
    y.value = 0;
    error.value = "";
  },
  { immediate: true },
);
onBeforeUnmount(() => src.value && URL.revokeObjectURL(src.value));

function loaded(e) {
  natural.value = { w: e.target.naturalWidth, h: e.target.naturalHeight };
}
const base = computed(() => Math.max(VIEW / natural.value.w, VIEW / natural.value.h)); // "cover"
const scale = computed(() => base.value * zoom.value);
const shown = computed(() => ({ w: natural.value.w * scale.value, h: natural.value.h * scale.value }));
function clamp() {
  const mx = Math.max(0, (shown.value.w - VIEW) / 2);
  const my = Math.max(0, (shown.value.h - VIEW) / 2);
  x.value = Math.min(mx, Math.max(-mx, x.value));
  y.value = Math.min(my, Math.max(-my, y.value));
}
watch(zoom, clamp);
const left = computed(() => VIEW / 2 - shown.value.w / 2 + x.value);
const top = computed(() => VIEW / 2 - shown.value.h / 2 + y.value);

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
function wheel(e) {
  zoom.value = Math.min(3, Math.max(1, +(zoom.value - Math.sign(e.deltaY) * 0.1).toFixed(2)));
}
function key(e) {
  const step = e.shiftKey ? 20 : 5;
  const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
  if (moves[e.key]) {
    e.preventDefault();
    x.value += moves[e.key][0];
    y.value += moves[e.key][1];
    clamp();
  } else if (e.key === "+" || e.key === "=") zoom.value = Math.min(3, +(zoom.value + 0.1).toFixed(2));
  else if (e.key === "-") zoom.value = Math.max(1, +(zoom.value - 0.1).toFixed(2));
}
function center() {
  zoom.value = 1;
  x.value = 0;
  y.value = 0;
}

async function save() {
  try {
    const f = OUT / VIEW;
    const canvas = Object.assign(document.createElement("canvas"), { width: OUT, height: OUT });
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, OUT, OUT);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img.value, left.value * f, top.value * f, shown.value.w * f, shown.value.h * f);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) throw new Error("no image");
    emit("save", new File([blob], "profile-photo.jpg", { type: "image/jpeg" }));
  } catch {
    error.value = "This photo couldn't be prepared. Try another JPG or PNG.";
  }
}
</script>

<template>
  <Modal :open="!!file" title="Adjust your photo" width="max-w-md" @close="emit('cancel')">
    <div class="px-5 py-4">
      <p class="text-sm text-ink-2">Drag the photo to position your face in the circle, then zoom if needed.</p>
      <div class="mt-4 flex justify-center">
        <div
          class="relative cursor-grab touch-none select-none overflow-hidden rounded-xl bg-paper-2 outline-none focus-visible:ring-2 focus-visible:ring-[#159B83] active:cursor-grabbing"
          :style="{ width: VIEW + 'px', height: VIEW + 'px' }"
          tabindex="0"
          role="application"
          aria-label="Photo position. Use arrow keys to move, plus and minus to zoom."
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
          <!-- Everything outside the circle is dimmed: that part is cropped away. -->
          <div class="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_999px_rgba(25,59,80,0.55)] ring-2 ring-white/90" />
        </div>
      </div>
      <div class="mt-4 flex items-center gap-3">
        <span class="text-xs text-muted" aria-hidden="true">−</span>
        <input v-model.number="zoom" type="range" min="1" max="3" step="0.01" class="flex-1 accent-[#159B83]" aria-label="Zoom" />
        <span class="text-xs text-muted" aria-hidden="true">+</span>
        <button type="button" class="btn btn-ghost btn-sm" @click="center">Center</button>
      </div>
      <div class="mt-3 flex items-center justify-center gap-3 text-xs text-muted">
        Preview
        <span class="relative h-12 w-12 overflow-hidden rounded-full bg-paper-2 ring-1 ring-line">
          <img v-if="src" :src="src" alt="" class="absolute max-w-none" :style="{ width: (shown.w * 48) / VIEW + 'px', height: (shown.h * 48) / VIEW + 'px', left: (left * 48) / VIEW + 'px', top: (top * 48) / VIEW + 'px' }" />
        </span>
      </div>
      <p v-if="error" class="mt-3 text-sm text-danger" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <button type="button" class="btn btn-ghost" :disabled="busy" @click="emit('cancel')">Cancel</button>
      <button type="button" class="btn btn-primary" :disabled="busy || !src" @click="save">{{ busy ? "Saving…" : "Save photo" }}</button>
    </template>
  </Modal>
</template>
