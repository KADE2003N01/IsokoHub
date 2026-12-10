<script setup>
// A file drop zone with an upload button (arrow-up icon). Files can be dragged in from the
// computer, which never opens the browser's file picker (so no browser pop-ups such as Edge's
// "Upload from mobile"); the button opens the normal picker. v-model is the File (or null).
import { ref } from "vue";

const props = defineProps({
  modelValue: { type: [Object, null], default: null },
  accept: { type: String, default: ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" },
  label: { type: String, default: "Upload file" },
  id: { type: String, default: undefined },
  invalid: { type: Boolean, default: false },
  maxBytes: { type: Number, default: 5 * 1024 * 1024 },
});
const emit = defineEmits(["update:modelValue"]);
const input = ref(null);
const over = ref(false);
const problem = ref("");

// The accept list holds extensions (.pdf) and MIME types (application/pdf); a file passes if it matches either.
function allowed(file) {
  const rules = props.accept.split(",").map((r) => r.trim().toLowerCase()).filter(Boolean);
  const name = file.name.toLowerCase();
  const type = (file.type || "").toLowerCase();
  return rules.some((r) => (r.startsWith(".") ? name.endsWith(r) : r.endsWith("/*") ? type.startsWith(r.slice(0, -1)) : type === r));
}
function take(file) {
  problem.value = "";
  if (!file) return;
  if (!allowed(file)) {
    problem.value = "This file type isn't accepted. Use a PDF, JPG or PNG.";
    return;
  }
  if (file.size > props.maxBytes) {
    problem.value = `This file is too large. The limit is ${Math.round(props.maxBytes / 1048576)} MB.`;
    return;
  }
  emit("update:modelValue", file);
}
function pick(e) {
  take(e.target.files[0] || null);
  e.target.value = "";
}
function drop(e) {
  over.value = false;
  take(e.dataTransfer?.files?.[0] || null);
}
function clear() {
  problem.value = "";
  emit("update:modelValue", null);
}
const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
</script>

<template>
  <div class="min-w-0">
    <div
      class="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-2 transition-colors"
      :class="over ? 'border-[#159B83] bg-[#159B83]/10' : invalid && !props.modelValue ? 'border-danger' : props.modelValue ? 'border-[#159B83]/50' : 'border-line'"
      @dragenter.prevent="over = true"
      @dragover.prevent="over = true"
      @dragleave.prevent="over = false"
      @drop.prevent="drop"
    >
      <input :id="id" ref="input" type="file" class="sr-only" :accept="accept" @change="pick" />
      <button
        type="button"
        class="btn btn-sm inline-flex items-center gap-1.5 border"
        :class="invalid && !props.modelValue ? 'border-danger text-danger' : 'border-[#159B83]/50 text-[#159B83] hover:bg-[#159B83]/10'"
        :aria-label="props.modelValue ? `Replace file: ${props.modelValue.name}` : label"
        @click="input?.click()"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5" /><path d="M5 12l7-7 7 7" /></svg>
        {{ props.modelValue ? "Replace" : label }}
      </button>
      <template v-if="props.modelValue">
        <span class="min-w-0 truncate text-sm text-ink-2">✓ {{ props.modelValue.name }} <span class="text-xs text-muted">· {{ size(props.modelValue.size) }}</span></span>
        <button type="button" class="btn btn-ghost btn-sm" :aria-label="`Remove ${props.modelValue.name}`" @click="clear">×</button>
      </template>
      <span v-else class="text-sm text-muted">{{ over ? "Drop the file here" : "or drag a file here" }}</span>
    </div>
    <p v-if="problem" class="mt-1 text-xs text-danger" role="alert">{{ problem }}</p>
  </div>
</template>
