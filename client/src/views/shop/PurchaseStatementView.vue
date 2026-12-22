<script setup>
// Customer Purchase Statement (Stage 2): every order in a period, with totals, as screen / A4 / PDF.
// Own orders only (GET /orders/statement). Shop names as saved when each order was placed.
import { ref, watch, computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import api, { errMsg } from "../../composables/useApi.js";
import { rwf, num, STATUS } from "../../lib/format.js";
import { kigali, kigaliDate, periodPresets } from "../../lib/documents.js";
import DocumentSheet from "../../components/documents/DocumentSheet.vue";
import PeriodPicker from "../../components/documents/PeriodPicker.vue";

const route = useRoute();
const router = useRouter();
const def = periodPresets()[3]; // this year
const period = ref({ from: route.query.from || def.from, to: route.query.to || def.to });
const st = ref(null);
const error = ref("");
async function load() {
  error.value = "";
  try {
    st.value = (await api.get("/orders/statement", { params: period.value })).data;
  } catch (e) {
    error.value = errMsg(e);
    st.value = null;
  }
}
watch(period, (p) => { router.replace({ query: { from: p.from, to: p.to } }); load(); }, { immediate: true });
const periodText = computed(() => (st.value ? `${kigaliDate(st.value.period.from)} – ${kigaliDate(st.value.period.to)}` : ""));
</script>

<template>
  <div>
    <div class="no-print mx-auto max-w-4xl px-4 pt-6 sm:px-6">
      <RouterLink to="/orders" class="text-sm text-muted hover:text-ink">← Your orders</RouterLink>
      <h1 class="mt-2 text-2xl font-semibold">Purchase statement</h1>
      <p class="mt-1 text-sm text-ink-2">All your orders in a period, ready to download as a PDF.</p>
      <div class="mt-4"><PeriodPicker v-model="period" /></div>
    </div>
    <p v-if="error" class="mx-auto mt-4 max-w-4xl rounded-md bg-danger-soft p-3 text-sm text-danger" role="alert">{{ error }}</p>
    <div v-else-if="!st" class="mx-auto max-w-4xl px-6 py-10 text-ink-2">Loading…</div>
    <DocumentSheet v-else :title="st.title" :reference="periodText" :generated-at="st.generatedAt" :filename="`Purchase-Statement-${st.period.from}-to-${st.period.to}`">
      <section class="doc-keep grid gap-4 sm:grid-cols-2">
        <div>
          <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Issued to</h2>
          <p class="mt-1 font-semibold">{{ st.customer.name }}</p>
        </div>
        <div>
          <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Period</h2>
          <p class="mt-1 font-semibold">{{ periodText }}</p>
          <p class="text-ink-2">{{ st.period.days }} days · by order date (Kigali time)</p>
        </div>
      </section>
      <section class="doc-keep">
        <dl class="grid grid-cols-2 gap-3 sm:grid-cols-4" data-test="summary">
          <div class="rounded-lg border border-line p-3"><dt class="text-xs text-muted">Orders</dt><dd class="num text-xl font-bold">{{ num(st.summary.placed) }}</dd></div>
          <div class="rounded-lg border border-line p-3"><dt class="text-xs text-muted">Completed</dt><dd class="num text-xl font-bold">{{ num(st.summary.completed) }}</dd></div>
          <div class="rounded-lg border border-line p-3"><dt class="text-xs text-muted">Cancelled</dt><dd class="num text-xl font-bold">{{ num(st.summary.cancelled) }}</dd></div>
          <div class="rounded-lg border border-line p-3"><dt class="text-xs text-muted">Spent (completed)</dt><dd class="num text-xl font-bold" data-test="spent">{{ rwf(st.summary.spent) }}</dd></div>
        </dl>
        <ul v-if="st.paymentSplit.length" class="mt-3 space-y-1">
          <li v-for="p in st.paymentSplit" :key="p.key" class="flex justify-between gap-4" :class="p.key === 'SIMULATED' && 'rounded bg-honey-soft px-2'"><span>{{ p.label }}</span><span class="num">{{ rwf(p.amount) }}</span></li>
        </ul>
        <p v-if="st.summary.refunded" class="mt-2">Refunded: <span class="num font-semibold">{{ rwf(st.summary.refunded) }}</span></p>
      </section>
      <section>
        <div class="overflow-x-auto">
          <table class="w-full min-w-[34rem] text-xs">
            <thead class="border-b-2 border-ink text-left uppercase tracking-wide text-muted"><tr><th class="py-2 pr-2">Reference</th><th class="py-2 px-2">Date</th><th class="py-2 px-2">Shop</th><th class="py-2 px-2">Status</th><th class="py-2 px-2">Payment</th><th class="py-2 pl-2 text-right">Total</th></tr></thead>
            <tbody class="divide-y divide-line">
              <tr v-for="o in st.orders" :key="o.reference" class="align-top">
                <td class="py-1.5 pr-2 font-mono font-semibold">{{ o.reference }}</td>
                <td class="whitespace-nowrap py-1.5 px-2">{{ kigali(o.placedAt) }}</td>
                <td class="py-1.5 px-2">{{ o.shop }}<span class="block text-muted">{{ o.items }}</span></td>
                <td class="py-1.5 px-2">{{ STATUS[o.status]?.label || o.status }}</td>
                <td class="py-1.5 px-2">{{ o.payment }}</td>
                <td class="num whitespace-nowrap py-1.5 pl-2 text-right" :class="o.status === 'CANCELLED' && 'text-muted line-through'">{{ rwf(o.total) }}</td>
              </tr>
              <tr v-if="!st.orders.length"><td colspan="6" class="py-3 text-ink-2">No orders in this period.</td></tr>
            </tbody>
          </table>
        </div>
        <p class="mt-2 text-xs text-muted">Shop names are as they were when each order was placed. Payments marked simulated moved no money.</p>
      </section>
    </DocumentSheet>
  </div>
</template>
