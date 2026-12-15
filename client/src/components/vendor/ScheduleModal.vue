<script setup>
// The vendor's scheduling controls for ONE arranged order, opened from its card so the orders
// board stays uncluttered. One action at a time: confirm the customer's request, propose another
// time (with the reason the customer will read), record the production dates, or cancel the
// arrangement. Confirm and propose carry the production calendar too, so a multi-day job is
// planned in one step (e.g. in production 15–19 Dec, delivered 20 Dec at 10:00).
// Every request quotes the version it was shown (a stale tab gets a 409 and reloads).
import { computed, ref, watch } from "vue";
import api, { errMsg } from "../../composables/useApi.js";
import { useToast } from "../../composables/useToast.js";
import { appt, FULFILMENT } from "../../lib/format.js";
import Modal from "../ui/Modal.vue";
import DateTime24 from "../ui/DateTime24.vue";
import ScheduleSummary from "../orders/ScheduleSummary.vue";
import ProductionCalendar from "./ProductionCalendar.vue";

const props = defineProps({ order: { type: Object, default: null }, canManage: Boolean });
const emit = defineEmits(["close", "updated"]);
const toast = useToast();

const o = computed(() => props.order);
const noun = computed(() => FULFILMENT[o.value?.fulfilment]?.noun || "collection");
const active = computed(() => o.value && ["SUBMITTED", "ACCEPTED", "PREPARING", "READY"].includes(o.value.status));
const customerAsked = computed(() => o.value?.proposal_by === "CUSTOMER" && !!o.value?.proposal_for && ["REQUESTED", "REVIEWING"].includes(o.value.schedule_status));
const confirmed = computed(() => o.value?.schedule_status === "CONFIRMED");

const mode = ref(""); // confirm | propose | estimate | cancel
const busy = ref(false);
const forAt = ref("");
const reason = ref("");
const prodFrom = ref("");
const prodTo = ref("");
const readyBy = ref("");
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => (d ? `${new Date(d).getFullYear()}-${pad(new Date(d).getMonth() + 1)}-${pad(new Date(d).getDate())}` : "");
// Production days and the ready date are calendar days (no time of day): sent as local midnight.
const dayIso = (v) => (v ? new Date(`${v}T00:00:00`).toISOString() : null);
watch(() => props.order?.id, () => {
  mode.value = "";
  reason.value = "";
  forAt.value = "";
  prodFrom.value = ymd(props.order?.production_from);
  prodTo.value = ymd(props.order?.production_to);
  readyBy.value = ymd(props.order?.ready_by);
}, { immediate: true });

async function send(action, body) {
  busy.value = true;
  try {
    const { data } = await api.post(`/vendor/orders/${o.value.id}/schedule/${action}`, { version: o.value.schedule_version, ...body });
    emit("updated", data);
    toast.success({ confirm: "Time confirmed. The customer was told.", propose: "Proposal sent. The customer will accept or decline it.", estimate: "Estimate saved.", cancel: "Arrangement cancelled. The customer was told." }[action], o.value.code);
    mode.value = "";
    reason.value = "";
    forAt.value = "";
  } catch (e) {
    toast.error(errMsg(e));
    if (e.response?.status === 409) emit("updated", null);
  } finally {
    busy.value = false;
  }
}
// The production calendar, sent only when something is filled in (confirm / propose: optional).
const anyProd = computed(() => !!(prodFrom.value || prodTo.value || readyBy.value));
const prodBody = () => (anyProd.value ? { production_from: dayIso(prodFrom.value), production_to: dayIso(prodTo.value), ready_by: dayIso(readyBy.value) } : {});
const submit = () => {
  if (mode.value === "confirm") return send("confirm", { reason: reason.value.trim() || undefined, ...prodBody() });
  if (mode.value === "propose") return send("propose", { for_at: forAt.value, reason: reason.value.trim(), ...prodBody() });
  if (mode.value === "cancel") return send("cancel", { reason: reason.value.trim() });
  if (mode.value === "estimate") return send("estimate", { ...prodBody(), reason: reason.value.trim() || undefined });
};
// The day of the appointment this step would agree to (confirm: the customer's request).
const apptDayYmd = computed(() => (mode.value === "confirm" ? ymd(o.value?.proposal_for) : mode.value === "propose" ? ymd(forAt.value) : mode.value === "estimate" ? ymd(o.value?.appointment_for) : ""));
const prodProblem = computed(() => {
  if (prodFrom.value && prodTo.value && prodTo.value < prodFrom.value) return "Production must end on or after the day it starts.";
  if (readyBy.value && prodFrom.value && readyBy.value < prodFrom.value) return "The ready date can't be before production starts.";
  if (readyBy.value && prodTo.value && readyBy.value < prodTo.value) return "The ready date can't be before the last production day.";
  const done = readyBy.value || prodTo.value;
  if (done && apptDayYmd.value && done > apptDayYmd.value) return `The order would be ready after the ${noun.value} day (${apptDayYmd.value.split("-").reverse().join("/")}). Choose earlier production dates${mode.value === "confirm" ? ", or propose a later time instead" : " or a later time"}.`;
  return "";
});
const prodDays = computed(() => {
  if (!prodFrom.value || !prodTo.value || prodTo.value < prodFrom.value) return 0;
  return Math.round((new Date(`${prodTo.value}T00:00:00Z`) - new Date(`${prodFrom.value}T00:00:00Z`)) / 864e5) + 1;
});
const valid = computed(() => {
  if (prodProblem.value && mode.value !== "cancel") return false;
  if (mode.value === "propose") return !!forAt.value && new Date(forAt.value) > new Date() && reason.value.trim().length > 0;
  if (mode.value === "cancel") return reason.value.trim().length > 0;
  if (mode.value === "estimate") return anyProd.value;
  return true;
});
const today = ymd(new Date());
// Back from a step: the calendar returns to what is saved on the order.
function back() {
  mode.value = "";
  prodFrom.value = ymd(o.value?.production_from);
  prodTo.value = ymd(o.value?.production_to);
  readyBy.value = ymd(o.value?.ready_by);
}
</script>

<template>
  <Modal :open="!!order" :title="order ? `Arrange ${noun} · ${order.code}` : ''" width="max-w-xl" @close="emit('close')">
    <template v-if="order">
      <ScheduleSummary :order="order" viewer="vendor" />

      <div v-if="active && canManage" class="mt-5 border-t border-line pt-4">
        <div v-if="!mode" class="wf-actions flex flex-wrap gap-2">
          <button v-if="customerAsked" class="btn btn-primary" @click="mode = 'confirm'">Confirm {{ appt(order.proposal_for) }}</button>
          <button class="btn btn-outline" @click="mode = 'propose'">
            {{ confirmed ? "Change the agreed time…" : order.proposal_by === "VENDOR" ? "Revise your proposal…" : "Propose another time…" }}
          </button>
          <button class="btn btn-outline" @click="mode = 'estimate'">Production dates…</button>
          <button v-if="order.schedule_status !== 'CANCELLED'" class="btn btn-ghost text-danger" @click="mode = 'cancel'">Cancel arrangement…</button>
        </div>

        <form v-else class="space-y-4" @submit.prevent="submit">
          <template v-if="mode === 'confirm'">
            <p class="text-sm">Confirm <strong class="num">{{ appt(order.proposal_for) }}</strong> as the agreed {{ noun }} time? The customer is notified.</p>
            <ProductionCalendar v-model:from="prodFrom" v-model:to="prodTo" v-model:ready="readyBy" :min="today" :days="prodDays" :problem="prodProblem" :optional="mode !== 'estimate'" :appointment-day="apptDayYmd" :noun="noun" />
            <div>
              <label class="label" for="sm-note">Message to the customer <span class="font-normal text-muted">(optional)</span></label>
              <input id="sm-note" v-model="reason" maxlength="500" class="field" />
            </div>
          </template>
          <template v-else-if="mode === 'propose'">
            <p class="text-sm text-ink-2">
              The customer's original request stays on record. Nothing changes until they accept your proposal.
              <template v-if="confirmed"> Until then the currently agreed time ({{ appt(order.appointment_for) }}) is shown as pending change.</template>
            </p>
            <DateTime24 v-model="forAt" :label="`Proposed ${noun} date and time`" required />
            <div>
              <label class="label" for="sm-why">Why this time? <span class="text-danger" aria-hidden="true">*</span></label>
              <textarea id="sm-why" v-model="reason" rows="2" maxlength="500" class="field" placeholder="e.g. The door needs 5 days to make and paint" required />
              <p class="hint">The customer reads this with your proposal.</p>
            </div>
            <ProductionCalendar v-model:from="prodFrom" v-model:to="prodTo" v-model:ready="readyBy" :min="today" :days="prodDays" :problem="prodProblem" :optional="mode !== 'estimate'" :appointment-day="apptDayYmd" :noun="noun" />
          </template>
          <template v-else-if="mode === 'estimate'">
            <p class="text-sm text-ink-2">When you'll work on the order and when it will be ready. The customer sees it as an estimate, never as a promise; the {{ noun }} appointment is agreed separately.</p>
            <ProductionCalendar v-model:from="prodFrom" v-model:to="prodTo" v-model:ready="readyBy" :min="today" :days="prodDays" :problem="prodProblem" :optional="mode !== 'estimate'" :appointment-day="apptDayYmd" :noun="noun" />
          </template>
          <template v-else-if="mode === 'cancel'">
            <p class="text-sm text-ink-2">The order stays open; only the arranged time is called off, and a new one will be needed. To cancel the whole order, use Cancel on the order card.</p>
            <div>
              <label class="label" for="sm-cancel">Reason <span class="text-danger" aria-hidden="true">*</span></label>
              <textarea id="sm-cancel" v-model="reason" rows="2" maxlength="500" class="field" required />
            </div>
          </template>
          <div class="wf-actions flex flex-wrap gap-2">
            <button class="btn" :class="mode === 'cancel' ? 'btn-danger' : 'btn-primary'" :disabled="busy || !valid">
              {{ busy ? "Saving…" : { confirm: "Confirm time", propose: "Send proposal", estimate: "Save estimate", cancel: "Cancel arrangement" }[mode] }}
            </button>
            <button type="button" class="btn btn-outline" :disabled="busy" @click="back">Back</button>
          </div>
        </form>
      </div>
      <p v-else-if="active" class="mt-4 text-sm text-muted">You can view this arrangement; changing it needs the “manage orders” permission.</p>
    </template>
  </Modal>
</template>
