<script setup>
// The collection/delivery arrangement of an arranged order, for the customer or the vendor:
// where it stands, the original request, any open proposal, the agreed appointment, the
// vendor's production estimate, and (on request) the full history. Unconfirmed times are
// always labelled as such; only `appointment_for` is ever shown as "agreed".
import { computed, ref } from "vue";
import { appt, apptDay, scheduleState, FULFILMENT, SCHEDULE_EVENT, NOTICE, stamp } from "../../lib/format.js";

const props = defineProps({
  order: { type: Object, required: true },
  viewer: { type: String, default: "customer" },
  compact: Boolean,
});
const o = computed(() => props.order);
const state = computed(() => scheduleState(o.value, props.viewer));
const method = computed(() => FULFILMENT[o.value.fulfilment]);
const showHistory = ref(false);
const tones = {
  honey: "bg-paper-2 text-ink ring-1 ring-line-2",
  sky: "bg-sky-soft text-sky",
  plum: "bg-plum-soft text-plum",
  forest: "bg-forest text-white",
  muted: "bg-paper-2 text-ink-2",
  chili: "bg-danger-soft text-danger",
};
const whoName = (role) => (role === "CUSTOMER" ? (props.viewer === "customer" ? "You" : "Customer") : role === "VENDOR" ? (props.viewer === "vendor" ? "You (shop)" : "The shop") : "IsokoHub");
const proposer = computed(() => (o.value.proposal_by === "CUSTOMER" ? (props.viewer === "customer" ? "Your request" : "Customer's request") : props.viewer === "vendor" ? "Your proposal" : "Shop's proposal"));
const production = computed(() => {
  const f = o.value.production_from, t = o.value.production_to;
  if (f && t) return `${apptDay(f)} – ${apptDay(t)} (${daySpan(f, t)})`;
  return f ? `from ${apptDay(f)}` : t ? `until ${apptDay(t)}` : "";
});
// Calendar days from the first to the last production day, both included ("5 days").
function daySpan(f, t) {
  const a = new Date(f), b = new Date(t);
  const n = Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 864e5) + 1;
  return `${n} day${n === 1 ? "" : "s"}`;
}
const overdue = computed(() => o.value.ready_by && new Date(o.value.ready_by) < new Date() && ["SUBMITTED", "ACCEPTED", "PREPARING"].includes(o.value.status));
</script>

<template>
  <div v-if="state" class="space-y-3 text-sm">
    <div class="flex flex-wrap items-center gap-2">
      <span class="tag" :class="tones[state.tone]"><span class="h-1.5 w-1.5 rounded-full bg-current" />{{ state.label }}</span>
      <span class="text-xs text-muted">{{ method.label }}</span>
    </div>

    <dl class="grid gap-x-6 gap-y-2" :class="compact ? 'grid-cols-1' : 'sm:grid-cols-2'">
      <div v-if="o.appointment_for">
        <dt class="text-xs font-semibold uppercase tracking-wide text-forest">Agreed {{ method.noun }}</dt>
        <dd class="num font-semibold">{{ appt(o.appointment_for) }}</dd>
      </div>
      <div v-if="o.proposal_for">
        <dt class="text-xs font-semibold uppercase tracking-wide text-muted">{{ proposer }} · not agreed yet</dt>
        <dd class="num font-semibold">{{ appt(o.proposal_for) }}</dd>
      </div>
      <!-- The original request, unless it is exactly the open request shown just above. -->
      <div v-if="!(o.proposal_by === 'CUSTOMER' && o.proposal_for && new Date(o.proposal_for).getTime() === new Date(o.requested_for).getTime())">
        <dt class="text-xs font-semibold uppercase tracking-wide text-muted">Original request</dt>
        <dd class="num">{{ appt(o.requested_for) }}</dd>
      </div>
      <div v-if="production">
        <dt class="text-xs font-semibold uppercase tracking-wide text-muted">Production (estimate)</dt>
        <dd class="num">{{ production }}</dd>
      </div>
      <div v-if="o.ready_by">
        <dt class="text-xs font-semibold uppercase tracking-wide text-muted">Expected ready (estimate)</dt>
        <dd class="num">{{ apptDay(o.ready_by) }} <span v-if="overdue" class="tag ml-1 bg-danger-soft text-danger">Overdue</span></dd>
      </div>
      <div v-if="o.delivery_address && !compact">
        <dt class="text-xs font-semibold uppercase tracking-wide text-muted">Delivery address</dt>
        <dd>{{ o.delivery_address }}</dd>
      </div>
      <div v-if="o.schedule_note && !compact" class="sm:col-span-2">
        <dt class="text-xs font-semibold uppercase tracking-wide text-muted">Scheduling instructions</dt>
        <dd class="whitespace-pre-line">{{ o.schedule_note }}</dd>
      </div>
    </dl>

    <div v-if="!compact && o.schedule_events?.length">
      <button type="button" class="btn btn-sm btn-outline [@media(pointer:coarse)]:min-h-11" :aria-expanded="showHistory" @click="showHistory = !showHistory">
        {{ showHistory ? "Hide" : "Show" }} arrangement history ({{ o.schedule_events.length }})
      </button>
      <ol v-if="showHistory" class="mt-3 space-y-2 border-l-2 border-line pl-4">
        <li v-for="e in o.schedule_events" :key="e.id">
          <p class="font-semibold">{{ SCHEDULE_EVENT[e.kind] || e.kind }}<span v-if="e.for_at" class="num font-normal"> · {{ appt(e.for_at) }}</span></p>
          <p v-if="e.production_from || e.production_to || e.ready_by" class="num text-ink-2">
            <span v-if="e.production_from || e.production_to">Production {{ apptDay(e.production_from) || "?" }} – {{ apptDay(e.production_to) || "?" }}</span>
            <span v-if="e.ready_by"> · ready {{ apptDay(e.ready_by) }}</span>
          </p>
          <p v-if="e.reason" class="text-ink-2">“{{ e.reason }}”</p>
          <p class="text-xs text-muted">{{ whoName(e.actor_role) }} · {{ stamp(e.created_at) }}<span v-if="e.environment && e.environment !== 'PRODUCTION'"> · {{ e.environment.toLowerCase() }}</span><span v-if="e.notice_status && viewer === 'vendor'"> · {{ NOTICE[e.notice_status] || e.notice_status }}</span></p>
        </li>
      </ol>
    </div>
  </div>
</template>
