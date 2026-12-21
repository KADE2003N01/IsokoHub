<script setup>
// Analytics & reports: monthly growth and activity from the database, as tables. Order value
// is "as recorded" (not revenue); IsokoHub has no commission model, so there is no revenue figure.
import { ref, onMounted, computed } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { platformError } from "../../../lib/platformActions.js";
import { rwf, num } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import DemoScopeNote from "../../../components/platform/DemoScopeNote.vue";
import { useDemoScope } from "../../../composables/useDemoScope.js";

const { demoParams } = useDemoScope();

const data = ref(null);
const error = ref("");
const loading = ref(false);
async function load() {
  loading.value = true;
  error.value = "";
  try {
    data.value = (await platformApi.get("/analytics", { params: demoParams() })).data;
  } catch (e) {
    error.value = platformError(e);
  } finally {
    loading.value = false;
  }
}
onMounted(load);
const months = computed(() => {
  if (!data.value) return [];
  const all = new Set([...data.value.customerGrowth, ...data.value.vendorGrowth, ...data.value.ordersByMonth, ...data.value.recordedOrderValueByMonth].map((r) => r.month));
  const pick = (list, m, k = "n") => list.find((r) => r.month === m)?.[k] ?? 0;
  return [...all].sort().reverse().map((m) => ({ month: m, customers: pick(data.value.customerGrowth, m), vendors: pick(data.value.vendorGrowth, m), orders: pick(data.value.ordersByMonth, m), value: pick(data.value.recordedOrderValueByMonth, m, "value") }));
});
function exportCsv() {
  const rows = [["month", "new_customers", "new_businesses", "orders", "recorded_order_value_rwf"], ...months.value.map((r) => [r.month, r.customers, r.vendors, r.orders, r.value])];
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv" }));
  Object.assign(document.createElement("a"), { href: url, download: "isokohub-monthly.csv" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
</script>

<template>
  <div>
    <PageHeader eyebrow="Reports" title="Analytics & reports" description="The last 12 months, straight from the database.">
      <button v-if="months.length" class="btn btn-outline" @click="exportCsv">Export CSV</button>
    </PageHeader>
    <LoadState :loading="loading" :error="error" :empty="!data" @retry="load">
      <DemoScopeNote :demo="data.demo" class="mb-4" @change="load" />
      <div class="mb-4 rounded-lg border border-[#F4A340]/50 bg-[#F4A340]/10 p-3 text-sm text-ink-2">{{ data.notes.value }} {{ data.notes.revenue }}</div>
      <div class="overflow-x-auto rounded-xl border border-line bg-card">
        <table class="w-full min-w-[560px] text-left text-sm">
          <caption class="sr-only">Monthly activity</caption>
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted"><tr><th class="px-4 py-2.5">Month</th><th class="px-4 py-2.5 text-right">New customers</th><th class="px-4 py-2.5 text-right">New businesses</th><th class="px-4 py-2.5 text-right">Orders</th><th class="px-4 py-2.5 text-right">Recorded order value</th></tr></thead>
          <tbody>
            <tr v-for="r in months" :key="r.month" class="border-b border-line last:border-0"><td class="px-4 py-2.5 num">{{ r.month }}</td><td class="px-4 py-2.5 text-right num">{{ num(r.customers) }}</td><td class="px-4 py-2.5 text-right num">{{ num(r.vendors) }}</td><td class="px-4 py-2.5 text-right num">{{ num(r.orders) }}</td><td class="px-4 py-2.5 text-right num">{{ rwf(r.value) }}</td></tr>
            <tr v-if="!months.length"><td colspan="5" class="px-4 py-6 text-center text-muted">No activity in the last 12 months.</td></tr>
          </tbody>
        </table>
      </div>
      <div class="mt-6 grid gap-4 md:grid-cols-2">
        <section class="rounded-xl border border-line bg-card p-4">
          <h2 class="font-semibold">Busiest shops (30 days)</h2>
          <ol class="mt-2 space-y-1 text-sm"><li v-for="s in data.topShops30d" :key="s.id" class="flex justify-between"><span>{{ s.shop_name }}<span v-if="s.demo" class="tag ml-1.5 border border-warn bg-warn-soft text-warn">Demo</span></span><span class="num">{{ num(s.orders) }} orders</span></li></ol>
        </section>
        <section class="rounded-xl border border-line bg-card p-4">
          <h2 class="font-semibold">Units by category (30 days)</h2>
          <ol class="mt-2 space-y-1 text-sm"><li v-for="c in data.categoryUnits30d" :key="c.category" class="flex justify-between"><span>{{ c.category }}</span><span class="num">{{ num(c.units) }}</span></li><li v-if="!data.categoryUnits30d.length" class="text-muted">No orders.</li></ol>
        </section>
      </div>
    </LoadState>
  </div>
</template>
