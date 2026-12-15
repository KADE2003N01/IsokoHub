<script setup>
// A time of day on the 24-hour clock ("HH:mm"), whatever the browser's 12/24-hour setting:
// hour (00–23) and minute lists instead of the native AM/PM time input. v-model is "HH:mm" or "".
import { computed } from "vue";

const props = defineProps({
  modelValue: { type: String, default: "" },
  label: { type: String, required: true },
  id: { type: String, default: () => `t24-${Math.random().toString(36).slice(2, 8)}` },
  /** Minute step for the list (a saved value off the step is still listed). */
  step: { type: Number, default: 5 },
});
const emit = defineEmits(["update:modelValue"]);

const pad = (n) => String(n).padStart(2, "0");
const parts = computed(() => (/^\d{2}:\d{2}$/.test(props.modelValue) ? props.modelValue.split(":") : ["", ""]));
const hours = Array.from({ length: 24 }, (_, i) => pad(i));
const minutes = computed(() => {
  const list = Array.from({ length: Math.ceil(60 / props.step) }, (_, i) => pad(i * props.step));
  const m = parts.value[1];
  return m && !list.includes(m) ? [...list, m].sort() : list;
});
function set(h, m) {
  if (h === "" && m === "") return emit("update:modelValue", "");
  emit("update:modelValue", `${h === "" ? "00" : h}:${m === "" ? "00" : m}`);
}
</script>

<template>
  <div class="flex items-center gap-1" role="group" :aria-label="`${label}, 24-hour clock`">
    <select :id="id" class="field w-[5rem] num" :value="parts[0]" :aria-label="`${label}: hour (00–23)`" @change="set($event.target.value, parts[1])">
      <option value="">HH</option>
      <option v-for="h in hours" :key="h" :value="h">{{ h }}</option>
    </select>
    <span class="font-semibold text-muted" aria-hidden="true">:</span>
    <select class="field w-[5rem] num" :value="parts[1]" :aria-label="`${label}: minutes`" @change="set(parts[0], $event.target.value)">
      <option value="">mm</option>
      <option v-for="m in minutes" :key="m" :value="m">{{ m }}</option>
    </select>
  </div>
</template>
