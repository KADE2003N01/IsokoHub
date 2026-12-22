<script setup>
import { computed } from "vue";
import { rwf, clock, minutesUntil, PAYMENT, FULFILMENT, scheduleState, appt } from "../../lib/format.js";

const props = defineProps({ order: Object, busy: Boolean, now: Number, fresh: Boolean });
const emit = defineEmits(["advance", "cancel", "schedule"]);

const NEXT = {
  SUBMITTED: { status: "ACCEPTED", label: "Accept" },
  ACCEPTED: { status: "PREPARING", label: "Start preparing" },
  PREPARING: { status: "READY", label: "Mark ready" },
  READY: { status: "COMPLETED", label: "Mark completed" },
};
const arranged = computed(() => props.order.fulfilment && props.order.fulfilment !== "PICKUP_SLOT");
const next = computed(() => {
  const n = NEXT[props.order.status];
  if (!n || !arranged.value) return n;
  if (props.order.status === "ACCEPTED") return { ...n, label: "Start production" };
  return n;
});
// An arranged order is handed over only at an agreed time (the server enforces it too).
const blocked = computed(() => arranged.value && props.order.status === "READY" && props.order.schedule_status !== "CONFIRMED");
const sched = computed(() => scheduleState(props.order, "vendor"));
const schedTone = { honey: "bg-honey-soft text-ink", sky: "bg-sky-soft text-sky", plum: "bg-plum-soft text-plum", forest: "bg-forest-soft text-forest", muted: "bg-paper-2 text-ink-2", chili: "bg-danger-soft text-danger" };
const overdue = computed(() => props.order.ready_by && new Date(props.order.ready_by) < new Date() && ["SUBMITTED", "ACCEPTED", "PREPARING"].includes(props.order.status));

const mins = computed(() => {
  void props.now;
  const at = props.order.pickup_time || props.order.appointment_for;
  return at ? minutesUntil(at) : null;
});
// "in 25 min", "in 1 h 10", "8 min late", "2 h late"
const span = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 && m < 600 ? ` ${m % 60}` : ""}`);
const countdown = computed(() => {
  const m = mins.value;
  if (m > 0) return `in ${span(m)}`;
  if (m === 0) return "now";
  return `${span(-m)} late`;
});
const paid = computed(() => props.order.payment_status === "PAID");
</script>

<template>
  <article
    class="rounded-lg border bg-card p-3 text-sm shadow-[0_1px_0_rgba(0,0,0,0.03)] transition"
    :class="fresh ? 'border-honey ring-2 ring-honey/30' : 'border-line'"
  >
    <header class="flex items-start justify-between gap-2">
      <div class="min-w-0">
        <RouterLink :to="`/vendor/orders/${order.id}/record`" class="block font-mono text-[0.8rem] font-semibold tracking-wide underline decoration-line-3 underline-offset-2 hover:text-forest" title="Open order record">{{ order.code }}</RouterLink>
        <p class="truncate font-medium">{{ order.customer?.name }}</p>
        <a v-if="order.customer?.phone" :href="`tel:${order.customer.phone}`" class="num text-xs text-muted hover:text-ink">{{ order.customer.phone }}</a>
      </div>
      <div v-if="!arranged" class="shrink-0 text-right">
        <p class="num font-semibold">{{ clock(order.pickup_time) }}</p>
        <p class="num text-xs font-semibold" :class="mins < 0 && order.status !== 'READY' ? 'text-danger' : mins <= 10 ? 'text-ink' : 'text-muted'">
          {{ countdown }}
        </p>
      </div>
      <div v-else class="shrink-0 text-right">
        <p class="text-xs font-semibold">{{ FULFILMENT[order.fulfilment].short }}</p>
        <p v-if="order.appointment_for" class="num text-xs">{{ appt(order.appointment_for) }}</p>
        <p v-else class="text-xs text-muted">No time agreed</p>
      </div>
    </header>

    <div v-if="arranged && sched" class="mt-2 flex flex-wrap items-center gap-1.5">
      <span class="tag text-[0.7rem]" :class="schedTone[sched.tone]">{{ sched.label }}</span>
      <span v-if="overdue" class="tag bg-danger-soft text-[0.7rem] text-danger">Ready date passed</span>
    </div>

    <ul class="mt-2.5 space-y-0.5 border-t border-dashed border-line pt-2.5">
      <li v-for="it in order.items" :key="it.id" class="flex gap-2">
        <span class="num w-6 shrink-0 font-semibold">{{ it.quantity }}×</span>
        <span class="min-w-0 flex-1">{{ it.menu_item.name }}</span>
      </li>
    </ul>

    <p v-if="order.note" class="mt-2 rounded bg-honey-soft px-2 py-1.5 text-xs font-medium text-ink">“{{ order.note }}”</p>

    <div class="mt-2.5 flex items-center justify-between gap-2 text-xs">
      <span class="tag" :class="paid ? 'bg-forest-soft text-forest' : 'bg-paper-2 text-ink-2'">
        {{ order.payment_method === "CASH" && order.fulfilment === "DELIVERY_ARRANGED" ? "Cash on delivery" : PAYMENT[order.payment_method] }} · {{ paid ? "Paid" : order.payment_method === "CASH" ? "Collect cash" : "Awaiting payment" }}
      </span>
      <span class="num font-semibold">{{ rwf(order.total_amount) }}</span>
    </div>

    <div class="wf-actions mt-3 flex flex-wrap gap-2">
      <button v-if="arranged" class="btn btn-sm btn-outline flex-1" @click="emit('schedule')">Arrange time</button>
      <button
        class="btn btn-sm flex-1"
        :class="order.status === 'READY' ? 'btn-dark' : 'btn-primary'"
        :disabled="busy || blocked"
        :title="blocked ? 'Agree the time with the customer first' : undefined"
        @click="emit('advance', next.status)"
      >
        {{ next.label }}
      </button>
      <button class="btn btn-sm btn-ghost text-danger" :disabled="busy" @click="emit('cancel')">Cancel</button>
    </div>
  </article>
</template>
