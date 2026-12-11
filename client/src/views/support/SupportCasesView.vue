<script setup>
// Help & support for customers (/support) and vendors (/vendor/support): open a case, follow
// your own cases and reply. You only ever see your own cases; IsokoHub staff notes stay internal.
import { ref, onMounted } from "vue";
import api, { errMsg } from "../../composables/useApi.js";
import { useToast } from "../../composables/useToast.js";
import { when } from "../../lib/format.js";

const props = defineProps({ vendor: Boolean });
const toast = useToast();
const cases = ref(null);
const categories = ref({});
const error = ref("");
const open = ref(null);
const form = ref({ category: "", subject: "", message: "", orderId: "" });
const creating = ref(false);
const reply = ref("");
const busy = ref(false);

async function load() {
  try {
    const { data } = await api.get("/support/cases");
    cases.value = data.cases;
    categories.value = data.categories;
  } catch (e) {
    error.value = errMsg(e);
  }
}
onMounted(load);
async function show(id) {
  try {
    open.value = (await api.get(`/support/cases/${id}`)).data.case;
    creating.value = false;
  } catch (e) {
    toast.error(errMsg(e));
  }
}
async function create() {
  busy.value = true;
  try {
    const { data } = await api.post("/support/cases", { ...form.value, orderId: form.value.orderId || undefined });
    form.value = { category: "", subject: "", message: "", orderId: "" };
    toast.success(`Case opened. Your Reference ID is ${data.case.reference}. We'll reply here.`);
    await load();
    open.value = data.case;
    creating.value = false;
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    busy.value = false;
  }
}
async function send() {
  busy.value = true;
  try {
    open.value = (await api.post(`/support/cases/${open.value.id}/messages`, { message: reply.value })).data.case;
    reply.value = "";
    load();
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    busy.value = false;
  }
}
const LABEL = { OPEN: "Open", IN_PROGRESS: "In progress", ESCALATED: "In progress (priority)", RESOLVED: "Resolved", CLOSED: "Closed" };
</script>

<template>
  <div :class="props.vendor ? '' : 'mx-auto max-w-5xl px-4 py-10 sm:px-6'">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p class="eyebrow">Help</p>
        <h1 class="display mt-1 text-3xl font-semibold">Support</h1>
        <p class="mt-1 text-sm text-ink-2">Questions, problems with an order, payments, disputes or reports. Only you and the IsokoHub support team see your cases.</p>
      </div>
      <button class="btn btn-primary" @click="creating = true; open = null">New case</button>
    </div>
    <p v-if="error" class="mt-6 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>
    <div class="mt-6 grid gap-6 lg:grid-cols-[18rem_1fr]">
      <ul class="space-y-2">
        <li v-if="cases && !cases.length" class="rounded-xl border border-dashed border-line-3 p-4 text-sm text-muted">No cases yet.</li>
        <li v-for="c in cases || []" :key="c.id">
          <button class="w-full rounded-xl border p-3 text-left text-sm" :class="open?.id === c.id ? 'border-forest bg-forest-soft' : 'border-line bg-card'" @click="show(c.id)">
            <p class="font-medium">{{ c.subject }}</p>
            <p class="text-xs text-muted">Reference ID {{ c.reference }} · {{ LABEL[c.status] }} · {{ when(c.updated_at) }}</p>
          </button>
        </li>
      </ul>

      <form v-if="creating" class="card space-y-4 p-5" @submit.prevent="create">
        <h2 class="text-lg font-semibold">New support case</h2>
        <div><label class="label" for="sc-cat">What is it about?</label>
          <select id="sc-cat" v-model="form.category" class="field" required><option value="" disabled>Choose…</option><option v-for="(l, k) in categories" :key="k" :value="k">{{ l }}</option></select></div>
        <div><label class="label" for="sc-subj">Subject</label><input id="sc-subj" v-model="form.subject" class="field" maxlength="140" required /></div>
        <div><label class="label" for="sc-order">Order number (optional)</label><input id="sc-order" v-model="form.orderId" class="field" inputmode="numeric" placeholder="e.g. 1024" /></div>
        <div><label class="label" for="sc-msg">Describe the problem</label><textarea id="sc-msg" v-model="form.message" class="field min-h-32" maxlength="5000" required /></div>
        <div class="flex gap-2"><button class="btn btn-primary" :disabled="busy">{{ busy ? "Sending…" : "Open case" }}</button><button type="button" class="btn btn-ghost" @click="creating = false">Cancel</button></div>
      </form>

      <section v-else-if="open" class="card p-5">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div><h2 class="text-lg font-semibold">{{ open.subject }}</h2><p class="text-xs text-muted">Reference ID <span class="font-mono font-semibold text-ink">{{ open.reference }}</span> · {{ categories[open.category] }}<template v-if="open.order"> · order {{ open.order.code }}</template></p></div>
          <span class="tag bg-forest-soft text-forest">{{ LABEL[open.status] }}</span>
        </div>
        <p v-if="open.resolution" class="mt-3 rounded-lg bg-forest-soft p-3 text-sm"><strong>Resolution:</strong> {{ open.resolution }}</p>
        <ul class="mt-4 space-y-3">
          <li v-for="m in open.messages" :key="m.id" class="rounded-lg p-3 text-sm" :class="m.from === 'you' ? 'bg-paper-2' : 'bg-forest-soft'">
            <p class="whitespace-pre-line">{{ m.body }}</p>
            <p class="mt-1 text-xs text-muted">{{ m.from === "you" ? "You" : "IsokoHub support" }} · {{ when(m.at) }}</p>
          </li>
        </ul>
        <form v-if="open.status !== 'CLOSED'" class="mt-4" @submit.prevent="send">
          <label class="label" for="sc-reply">Reply</label>
          <textarea id="sc-reply" v-model="reply" class="field min-h-20" />
          <button class="btn btn-primary btn-sm mt-2" :disabled="busy || reply.trim().length < 2">Send</button>
          <p v-if="open.status === 'RESOLVED'" class="hint">Replying reopens the case.</p>
        </form>
        <p v-else class="mt-4 text-sm text-muted">This case is closed. Open a new case if you need more help.</p>
      </section>
      <p v-else class="text-sm text-muted">Choose a case, or open a new one.</p>
    </div>
  </div>
</template>
