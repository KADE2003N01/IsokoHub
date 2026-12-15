<script setup>
// Calendar for a multi-day production job: first day, last day and the expected ready date
// (calendar days, no time of day). Used inside the vendor's "Arrange" window for confirm,
// propose and production dates. Values are "YYYY-MM-DD" strings; the parent checks the rules
// and passes the first problem back as `problem`.
const props = defineProps({
  from: { type: String, default: "" },
  to: { type: String, default: "" },
  ready: { type: String, default: "" },
  /** Earliest selectable day, "YYYY-MM-DD". */
  min: { type: String, required: true },
  /** Production days counted from `from` to `to` (0 when unknown). */
  days: { type: Number, default: 0 },
  problem: { type: String, default: "" },
  /** true: the whole block may be left empty. */
  optional: Boolean,
  /** The appointment day this step agrees to ("YYYY-MM-DD"), for the quick fill. */
  appointmentDay: { type: String, default: "" },
  noun: { type: String, default: "collection" },
});
const emit = defineEmits(["update:from", "update:to", "update:ready"]);
const show = (v) => (v ? v.split("-").reverse().join("/") : "");
function readyOnAppointmentDay() {
  emit("update:ready", props.appointmentDay);
  if (!props.to || props.to > props.appointmentDay) emit("update:to", props.appointmentDay);
}
</script>

<template>
  <fieldset class="rounded-xl border border-line-2 p-3 sm:p-4">
    <legend class="px-1 text-sm font-semibold">
      Production calendar <span v-if="optional" class="font-normal text-muted">(optional)</span>
    </legend>
    <p class="hint mt-0">For work that takes days. The customer sees these dates as an estimate.</p>
    <div class="mt-3 grid gap-3 sm:grid-cols-3">
      <div>
        <label class="label" for="pc-from">In production from</label>
        <input id="pc-from" type="date" class="field" :min="min" :value="from" @input="emit('update:from', $event.target.value)" />
      </div>
      <div>
        <label class="label" for="pc-to">Until (last day)</label>
        <input id="pc-to" type="date" class="field" :min="from || min" :value="to" @input="emit('update:to', $event.target.value)" />
      </div>
      <div>
        <label class="label" for="pc-ready">Expected ready</label>
        <input id="pc-ready" type="date" class="field" :min="to || from || min" :max="appointmentDay || undefined" :value="ready" @input="emit('update:ready', $event.target.value)" />
      </div>
    </div>
    <p v-if="problem" class="hint text-danger" role="alert">{{ problem }}</p>
    <p v-else-if="days" class="hint num">
      {{ days }} day{{ days === 1 ? "" : "s" }} in production ({{ show(from) }} – {{ show(to) }})<template v-if="ready">, ready {{ show(ready) }}</template><template v-if="appointmentDay">, {{ noun }} {{ show(appointmentDay) }}</template>.
    </p>
    <button
      v-if="appointmentDay && ready !== appointmentDay && appointmentDay >= min"
      type="button"
      class="btn btn-sm btn-ghost mt-2 [@media(pointer:coarse)]:min-h-11"
      @click="readyOnAppointmentDay"
    >Ready on the {{ noun }} day ({{ show(appointmentDay) }})</button>
  </fieldset>
</template>
