<script setup>
// The customer's side of an arrangement: answer the shop's proposal (accept / decline, with an
// optional different time), or ask for a time when nothing is pending. Every request quotes the
// arrangement version it was shown, so a stale or repeated tap can't overwrite a newer change.
import { computed, ref } from "vue";
import api, { errMsg } from "../../composables/useApi.js";
import { useToast } from "../../composables/useToast.js";
import { appt, FULFILMENT } from "../../lib/format.js";
import DateTime24 from "../ui/DateTime24.vue";

const props = defineProps({ order: { type: Object, required: true } });
const emit = defineEmits(["updated"]);
const toast = useToast();
const o = computed(() => props.order);
const noun = computed(() => FULFILMENT[o.value.fulfilment]?.noun || "collection");
const active = computed(() => ["SUBMITTED", "ACCEPTED", "PREPARING", "READY"].includes(o.value.status));
const proposal = computed(() => active.value && o.value.schedule_status === "PROPOSED" && o.value.proposal_by === "VENDOR");
const canRequest = computed(() => active.value && ["REVIEWING", "CANCELLED"].includes(o.value.schedule_status));

const mode = ref(""); // "" | "decline" | "request"
const reason = ref("");
const counter = ref("");
const busy = ref(false);

async function send(action, body = {}) {
  busy.value = true;
  try {
    const { data } = await api.post(`/orders/${o.value.id}/schedule/${action}`, { version: o.value.schedule_version, ...body });
    emit("updated", data);
    mode.value = "";
    reason.value = "";
    counter.value = "";
    toast.success({ accept: "Time agreed with the shop.", decline: "You declined the proposed time.", request: "Your requested time was sent to the shop." }[action]);
  } catch (e) {
    toast.error(errMsg(e));
    if (e.response?.status === 409) emit("updated", null); // reload: the arrangement changed meanwhile
  } finally {
    busy.value = false;
  }
}
const decline = () => (counter.value ? send("request", { for_at: counter.value, reason: reason.value.trim() || undefined }) : send("decline", { reason: reason.value.trim() || undefined }));
</script>

<template>
  <div v-if="proposal || canRequest" class="rounded-lg border border-line-2 bg-forest-soft p-4 text-ink">
    <template v-if="proposal">
      <p class="font-semibold">The shop proposes {{ noun }} on <span class="num">{{ appt(o.proposal_for) }}</span>.</p>
      <p class="mt-1 text-sm text-ink-2">Nothing is agreed until you accept. If it doesn't suit you, decline, and you can suggest a different time.</p>
      <div v-if="mode !== 'decline'" class="mt-3 flex flex-wrap gap-2">
        <button class="btn btn-primary" :disabled="busy" @click="send('accept')">Accept this time</button>
        <button class="btn btn-outline" :disabled="busy" @click="mode = 'decline'">Decline…</button>
      </div>
      <form v-else class="mt-3 space-y-3" @submit.prevent="decline">
        <div>
          <label class="label" for="sa-reason">Why doesn't it suit you? <span class="font-normal text-muted">(optional)</span></label>
          <input id="sa-reason" v-model="reason" maxlength="500" class="field" placeholder="e.g. I'm away that day" />
        </div>
        <DateTime24 v-model="counter" :label="`Suggest a different ${noun} time (optional)`" />
        <div class="flex flex-wrap gap-2">
          <button class="btn btn-primary" :disabled="busy">{{ counter ? "Decline and suggest this time" : "Decline" }}</button>
          <button type="button" class="btn btn-outline" :disabled="busy" @click="mode = ''">Back</button>
        </div>
      </form>
    </template>
    <template v-else>
      <p class="font-semibold">No {{ noun }} time is agreed yet.</p>
      <p class="mt-1 text-sm text-ink-2">Suggest a date and time; the shop confirms it or proposes another.</p>
      <form v-if="mode === 'request'" class="mt-3 space-y-3" @submit.prevent="send('request', { for_at: counter, reason: reason.trim() || undefined })">
        <DateTime24 v-model="counter" :label="`Requested ${noun} date and time`" required />
        <div>
          <label class="label" for="sa-note">Note for the shop <span class="font-normal text-muted">(optional)</span></label>
          <input id="sa-note" v-model="reason" maxlength="500" class="field" />
        </div>
        <div class="flex flex-wrap gap-2">
          <button class="btn btn-primary" :disabled="busy || !counter">Send request</button>
          <button type="button" class="btn btn-outline" :disabled="busy" @click="mode = ''">Cancel</button>
        </div>
      </form>
      <button v-else class="btn btn-primary mt-3" @click="mode = 'request'">Request a time</button>
    </template>
  </div>
</template>
