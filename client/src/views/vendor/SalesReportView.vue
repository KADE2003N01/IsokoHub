<script setup>
// Vendor Sales Report (Stage 2): any period, on screen, as A4/PDF and as two CSV files. Figures come
// from the server once (GET /vendor/reports/sales), so screen, PDF and CSV always agree.
// Simulated mobile money is shown on its own line and never counted as money collected.
import { ref, watch, computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { FileSpreadsheet } from "lucide-vue-next";
import api, { errMsg } from "../../composables/useApi.js";
import { useToast } from "../../composables/useToast.js";
import { rwf, num, STATUS, PAYMENT } from "../../lib/format.js";
import { kigali, kigaliDate, periodPresets } from "../../lib/documents.js";
import DocumentSheet from "../../components/documents/DocumentSheet.vue";
import PeriodPicker from "../../components/documents/PeriodPicker.vue";

const route = useRoute();
const router = useRouter();
const toast = useToast();
const def = periodPresets()[0];
const period = ref({ from: route.query.from || def.from, to: route.query.to || def.to });
const report = ref(null);
const error = ref("");
const loading = ref(false);

async function load() {
  loading.value = true;
  error.value = "";
  try {
    report.value = (await api.get("/vendor/reports/sales", { params: period.value })).data;
  } catch (e) {
    error.value = errMsg(e);
    report.value = null;
  } finally {
    loading.value = false;
  }
}
watch(period, (p) => { router.replace({ query: { from: p.from, to: p.to } }); load(); }, { immediate: true });

const periodText = computed(() => (report.value ? `${kigaliDate(report.value.period.from)} – ${kigaliDate(report.value.period.to)}` : ""));
async function downloadCsv(file) {
  try {
    const res = await api.get("/vendor/reports/sales", { params: { ...period.value, format: "csv", file }, responseType: "blob" });
    const name = /filename="([^"]+)"/.exec(res.headers["content-disposition"] || "")?.[1] || `sales-report-${file}.csv`;
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(res.data), download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (e) {
    toast.error(errMsg(e));
  }
}
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "—");
</script>

<template>
  <div>
    <div class="no-print mx-auto max-w-4xl px-4 pt-6 sm:px-6">
      <h1 class="text-2xl font-semibold">Sales report</h1>
      <p class="mt-1 text-sm text-ink-2">Choose a period, then download it as a PDF or as CSV files for Excel.</p>
      <div class="mt-4"><PeriodPicker v-model="period" /></div>
    </div>
    <p v-if="error" class="mx-auto mt-4 max-w-4xl rounded-md bg-danger-soft p-3 text-sm text-danger" role="alert">{{ error }}</p>
    <div v-else-if="!report" class="mx-auto max-w-4xl px-6 py-10 text-ink-2">Loading…</div>

    <DocumentSheet
      v-else
      :title="report.title"
      :reference="periodText"
      :generated-at="report.generatedAt"
      :filename="`Sales-Report-${report.shop.businessCode}-${report.period.from}-to-${report.period.to}`"
      :class="loading && 'opacity-60'"
    >
      <template #actions>
        <button class="btn btn-outline btn-sm" type="button" data-test="csv-orders" @click="downloadCsv('orders')"><FileSpreadsheet :size="16" /> Orders CSV</button>
        <button class="btn btn-outline btn-sm" type="button" data-test="csv-products" @click="downloadCsv('products')"><FileSpreadsheet :size="16" /> Products CSV</button>
      </template>

      <section class="doc-keep grid gap-4 sm:grid-cols-2">
        <div>
          <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Shop</h2>
          <p class="mt-1 font-semibold">{{ report.shop.name }}</p>
          <p>Business code {{ report.shop.businessCode }}</p>
          <p class="text-ink-2">{{ report.shop.location }}</p>
        </div>
        <div>
          <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Period</h2>
          <p class="mt-1 font-semibold">{{ periodText }}</p>
          <p class="text-ink-2">{{ report.period.days }} days · by the date each order was placed (Kigali time)</p>
        </div>
      </section>

      <section class="doc-keep">
        <h2 class="text-base font-semibold">Summary</h2>
        <dl class="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4" data-test="summary">
          <div class="rounded-lg border border-line p-3"><dt class="text-xs text-muted">Orders placed</dt><dd class="num text-xl font-bold">{{ num(report.summary.placed) }}</dd></div>
          <div class="rounded-lg border border-line p-3"><dt class="text-xs text-muted">Completed</dt><dd class="num text-xl font-bold">{{ num(report.summary.completed) }}</dd></div>
          <div class="rounded-lg border border-line p-3"><dt class="text-xs text-muted">Cancelled</dt><dd class="num text-xl font-bold">{{ num(report.summary.cancelled) }} <span class="text-sm font-normal text-muted">({{ report.summary.cancelRate }}%)</span></dd></div>
          <div class="rounded-lg border border-line p-3"><dt class="text-xs text-muted">Still open</dt><dd class="num text-xl font-bold">{{ num(report.summary.open) }}</dd></div>
        </dl>
        <dl class="ml-auto mt-4 max-w-sm space-y-1">
          <div class="flex justify-between"><dt class="text-ink-2">Gross sales (completed orders)</dt><dd class="num">{{ rwf(report.summary.gross) }}</dd></div>
          <div class="flex justify-between"><dt class="text-ink-2">Promo discounts</dt><dd class="num">{{ report.summary.discounts ? "−" : "" }}{{ rwf(report.summary.discounts) }}</dd></div>
          <div class="flex justify-between border-t-2 border-ink pt-1 text-base font-bold"><dt>Net sales</dt><dd class="num" data-test="net">{{ rwf(report.summary.net) }}</dd></div>
        </dl>
      </section>

      <section class="doc-keep">
        <h2 class="text-base font-semibold">How the completed orders were paid</h2>
        <table class="mt-2 w-full text-sm" data-test="payment-split">
          <thead class="border-b-2 border-ink text-left text-xs uppercase tracking-wide text-muted"><tr><th class="py-2 pr-2">Payment</th><th class="py-2 px-2 text-right">Orders</th><th class="py-2 pl-2 text-right">Amount</th></tr></thead>
          <tbody class="divide-y divide-line">
            <tr v-for="p in report.paymentSplit" :key="p.key" :class="p.key === 'SIMULATED' && 'bg-honey-soft'">
              <td class="py-2 pr-2">{{ p.label }}</td><td class="num py-2 px-2 text-right">{{ p.orders }}</td><td class="num py-2 pl-2 text-right">{{ rwf(p.amount) }}</td>
            </tr>
            <tr v-if="!report.paymentSplit.length"><td colspan="3" class="py-3 text-ink-2">No completed orders in this period.</td></tr>
          </tbody>
        </table>
        <p class="mt-2 font-semibold">Money recorded as received: <span class="num" data-test="collected">{{ rwf(report.moneyCollected) }}</span></p>
        <p class="text-xs text-muted">Only cash the shop recorded as received (and, later, payments confirmed by a provider) counts as received. Simulated mobile money is listed separately: no money was moved.</p>
        <p v-if="report.refunds.orders" class="mt-2">
          Refunds: <span class="num font-semibold">{{ rwf(report.refunds.amount) }}</span> on {{ report.refunds.orders }} order(s)
          <span class="text-ink-2">— simulated {{ rwf(report.refunds.simulated.amount) }}, recorded by the shop {{ rwf(report.refunds.recorded.amount) }}.</span>
        </p>
      </section>

      <section>
        <h2 class="text-base font-semibold">Sales per item (completed orders)</h2>
        <table class="mt-2 w-full text-sm" data-test="products">
          <thead class="border-b-2 border-ink text-left text-xs uppercase tracking-wide text-muted"><tr><th class="py-2 pr-2">Item (name as sold)</th><th class="py-2 px-2 text-right">Qty</th><th class="py-2 px-2 text-right">Share</th><th class="py-2 pl-2 text-right">Sales</th></tr></thead>
          <tbody class="divide-y divide-line">
            <tr v-for="p in report.products" :key="p.name + p.category">
              <td class="py-2 pr-2">{{ p.name }}<span v-if="p.currentName" class="block text-xs text-muted">Now listed as {{ p.currentName }}</span></td>
              <td class="num py-2 px-2 text-right">{{ p.quantity }}</td>
              <td class="num py-2 px-2 text-right">{{ pct(p.sales, report.summary.gross) }}</td>
              <td class="num py-2 pl-2 text-right">{{ rwf(p.sales) }}</td>
            </tr>
            <tr v-if="!report.products.length"><td colspan="4" class="py-3 text-ink-2">No items sold in this period.</td></tr>
          </tbody>
        </table>
      </section>

      <section>
        <h2 class="text-base font-semibold">Per day</h2>
        <table class="mt-2 w-full text-sm">
          <thead class="border-b-2 border-ink text-left text-xs uppercase tracking-wide text-muted"><tr><th class="py-2 pr-2">Day</th><th class="py-2 px-2 text-right">Placed</th><th class="py-2 px-2 text-right">Completed</th><th class="py-2 pl-2 text-right">Net sales</th></tr></thead>
          <tbody class="divide-y divide-line">
            <tr v-for="d in report.days" :key="d.day"><td class="py-2 pr-2">{{ kigaliDate(d.day) }}</td><td class="num py-2 px-2 text-right">{{ d.placed }}</td><td class="num py-2 px-2 text-right">{{ d.completed }}</td><td class="num py-2 pl-2 text-right">{{ rwf(d.net) }}</td></tr>
            <tr v-if="!report.days.length"><td colspan="4" class="py-3 text-ink-2">No orders in this period.</td></tr>
          </tbody>
        </table>
      </section>

      <section>
        <h2 class="text-base font-semibold">Orders</h2>
        <div class="overflow-x-auto">
          <table class="mt-2 w-full min-w-[36rem] text-xs" data-test="orders">
            <thead class="border-b-2 border-ink text-left uppercase tracking-wide text-muted"><tr><th class="py-2 pr-2">Reference</th><th class="py-2 px-2">Placed</th><th class="py-2 px-2">Customer</th><th class="py-2 px-2">Status</th><th class="py-2 px-2">Payment</th><th class="py-2 pl-2 text-right">Total</th></tr></thead>
            <tbody class="divide-y divide-line">
              <tr v-for="o in report.orders" :key="o.reference" class="align-top">
                <td class="py-1.5 pr-2 font-mono font-semibold">{{ o.reference }}</td>
                <td class="whitespace-nowrap py-1.5 px-2">{{ kigali(o.placedAt) }}</td>
                <td class="py-1.5 px-2">{{ o.customer || "—" }}</td>
                <td class="py-1.5 px-2">{{ STATUS[o.status]?.label || o.status }}</td>
                <td class="py-1.5 px-2">{{ o.payment }} · {{ PAYMENT[o.paymentMethod] }}</td>
                <td class="num whitespace-nowrap py-1.5 pl-2 text-right" :class="o.status === 'CANCELLED' && 'text-muted line-through'">{{ rwf(o.total) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="mt-2 text-xs text-muted">Cancelled orders are listed but not counted in sales. No customer phone numbers or email addresses are included in this report.</p>
      </section>
      <p v-if="!report.tablesReady" class="text-xs text-muted">Payment records aren't available in this environment, so payments can't be split by what backs them.</p>
    </DocumentSheet>
  </div>
</template>
