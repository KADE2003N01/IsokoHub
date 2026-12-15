<script setup>
// Date + exact time on a 24-hour clock (HH:mm), whatever the phone's or browser's 12/24-hour
// setting: a native date picker, then hour (00–23) and minute (00–59) lists. Emits an ISO
// timestamp in the person's local time zone, or "" while incomplete.
import { ref, watch, computed } from "vue";

const props = defineProps({
  modelValue: { type: String, default: "" },
  label: { type: String, required: true },
  /** Earliest selectable day, "YYYY-MM-DD" (default: today). */
  min: { type: String, default: "" },
  id: { type: String, default: () => `dt-${Math.random().toString(36).slice(2, 8)}` },
  required: Boolean,
});
const emit = defineEmits(["update:modelValue"]);

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = ymd(new Date());

const day = ref("");
const hour = ref("");
const minute = ref("");
function load(v) {
  const d = v ? new Date(v) : null;
  if (d && !Number.isNaN(d.getTime())) {
    day.value = ymd(d);
    hour.value = pad(d.getHours());
    minute.value = pad(d.getMinutes());
  }
}
load(props.modelValue);
watch(() => props.modelValue, (v) => { if (v !== value.value) load(v); });

const hours = Array.from({ length: 24 }, (_, i) => pad(i));
const minutes = Array.from({ length: 60 }, (_, i) => pad(i));
const value = computed(() => {
  if (!day.value || hour.value === "" || minute.value === "") return "";
  const [y, m, d] = day.value.split("-").map(Number);
  const at = new Date(y, m - 1, d, Number(hour.value), Number(minute.value), 0, 0);
  return Number.isNaN(at.getTime()) ? "" : at.toISOString();
});
watch(value, (v) => emit("update:modelValue", v));
const past = computed(() => value.value && new Date(value.value).getTime() < Date.now());
</script>

<template>
  <fieldset>
    <legend class="label">{{ label }}<span v-if="required" class="text-danger" aria-hidden="true"> *</span></legend>
    <div class="flex flex-wrap items-center gap-2">
      <input :id="`${id}-day`" v-model="day" type="date" :min="min || today" class="field w-auto min-w-[10.5rem] flex-1" :aria-label="`${label}: date`" :required="required" />
      <div class="flex items-center gap-1" role="group" :aria-label="`${label}: time, 24-hour clock`">
        <select v-model="hour" class="field w-[4.75rem] num" :aria-label="`${label}: hour (00–23)`" :required="required">
          <option value="" disabled>HH</option>
          <option v-for="h in hours" :key="h" :value="h">{{ h }}</option>
        </select>
        <span class="font-semibold text-muted" aria-hidden="true">:</span>
        <select v-model="minute" class="field w-[4.75rem] num" :aria-label="`${label}: minutes (00–59)`" :required="required">
          <option value="" disabled>mm</option>
          <option v-for="m in minutes" :key="m" :value="m">{{ m }}</option>
        </select>
      </div>
    </div>
    <p v-if="past" class="hint text-danger" role="alert">That time has already passed. Choose a later one.</p>
    <p v-else class="hint">24-hour clock, e.g. 15:30 for half past three in the afternoon.</p>
  </fieldset>
</template>
