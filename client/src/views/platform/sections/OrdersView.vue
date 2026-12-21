<script setup>
// Orders & payments. Money is shown "as recorded" on orders: mobile-money confirmations are
// simulated in this version and no payment provider is connected, so nothing here is
// confirmed received money, and no commission figures exist.
import { ref, onMounted, watch, computed } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { platformError } from "../../../lib/platformActions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { rwf, num, when, appt, apptDay, FULFILMENT, scheduleState, SCHEDULE_EVENT } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Pager from "../../../components/platform/Pager.vue";
import Badge from "../../../components/platform/Badge.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Drawer from "../../../components/platform/Drawer.vue";
import Facts from "../../../components/platform/Facts.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import DemoScopeNote from "../../../components/platform/DemoScopeNote.vue";
import { useDemoScope } from "../../../composables/useDemoScope.js";

const { demoParams } = useDemoScope();

const platform = usePlatformStore();
const toast = useToast();
const tabs = computed(() => [...(platform.can("orders.view") ? [{ key: "orders", label: "Orders" }] : []), ...(platform.can("payments.view") ? [{ key: "payments", label: "Payments (as recorded)" }] : [])]);
const tab = ref(tabs.value[0]?.key);
const q = ref("");
const status = ref("");
const payment = ref("");
const orders = usePlatformList("/orders", () => ({ q: q.value.trim(), status: status.value, payment: payment.value, ...demoParams() }));
const tx = usePlatformList("/payments/transactions", () => ({ payment: payment.value, ...demoParams() }));
const summary = ref(null);
const sumError = ref("");
async function loadPayments() {
  tx.load(1);
  try {
    summary.value = (await platformApi.get("/payments/summary", { params: demoParams() })).data;
  } catch (e) {
    sumError.value = platformError(e);
  }
}
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => orders.load(1), 300))));
watch([status, payment], () => (tab.value === "orders" ? orders.load(1) : tx.load(1)));
watch(tab, (v) => (v === "orders" ? orders.load(1) : loadPayments()));
onMounted(() => (tab.value === "orders" ? orders.load(1) : tab.value && loadPayments()));

const open = ref(null);
async function show(id) {
  try {
    open.value = (await platformApi.get(`/orders/${id}`)).data.order;
  } catch (e) {
    toast.error(platformError(e));
  }
}
</script>

<template>
  <div>
    <PageHeader eyebrow="Operations" title="Orders & payments" description="Order monitoring. Amounts are as recorded on orders; mobile-money confirmations are simulated in this version, so none of this is confirmed received money." />
    <Tabs v-model="tab" :tabs="tabs" />
    <div class="mb-4 flex flex-wrap gap-2">
      <input v-if="tab === 'orders'" v-model="q" type="search" class="field max-w-xs" placeholder="Order code" aria-label="Search orders" />
      <select v-if="tab === 'orders'" v-model="status" class="field w-auto" aria-label="Order status">
        <option value="">All statuses</option>
        <option v-for="s in ['SUBMITTED', 'ACCEPTED', 'PREPARING', 'READY', 'COMPLETED', 'CANCELLED']" :key="s" :value="s">{{ s.toLowerCase() }}</option>
      </select>
      <select v-model="payment" class="field w-auto" aria-label="Payment status"><option value="">Any payment status</option><option value="PENDING">Pending</option><option value="PAID">Marked paid</option><option value="REFUNDED">Marked refunded</option></select>
    </div>

    <DemoScopeNote v-if="tab === 'orders'" :demo="orders.extra.demo" class="mb-4" @change="orders.load(1)" />
    <DemoScopeNote v-else-if="tab === 'payments'" :demo="summary?.demo" class="mb-4" @change="loadPayments" />
    <template v-if="tab === 'orders'">
      <LoadState :loading="orders.loading" :error="orders.error" :empty="!orders.items.length" empty-text="No orders match." @retry="orders.load()">
        <div class="overflow-x-auto rounded-xl border border-line bg-card">
          <table class="w-full min-w-[1150px] text-left text-sm">
            <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted"><tr><th class="whitespace-nowrap px-4 py-2.5">Order</th><th class="whitespace-nowrap px-4 py-2.5">Placed</th><th class="whitespace-nowrap px-4 py-2.5">Customer</th><th class="whitespace-nowrap px-4 py-2.5">Shop</th><th class="whitespace-nowrap px-4 py-2.5">Status</th><th class="whitespace-nowrap px-4 py-2.5">Payment status</th><th class="whitespace-nowrap px-4 py-2.5">Payment method</th><th class="whitespace-nowrap px-4 py-2.5">Total</th><th class="whitespace-nowrap px-4 py-2.5">Actions</th></tr></thead>
            <tbody>
              <tr v-for="o in orders.items" :key="o.id" class="border-b border-line last:border-0">
                <td class="whitespace-nowrap px-4 py-3 num font-medium">{{ o.code }}</td>
                <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ when(o.created_at) }}</td>
                <td class="whitespace-nowrap px-4 py-3">{{ o.customer?.name || "—" }}</td>
                <td class="whitespace-nowrap px-4 py-3">{{ o.vendor?.shop_name || "—" }}<span v-if="o.demo" class="tag ml-1.5 border border-warn bg-warn-soft text-warn">Demo</span></td>
                <td class="px-4 py-3"><Badge :value="o.status" /></td>
                <td class="px-4 py-3"><Badge :value="o.payment_status" /></td>
                <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ o.payment_method || "—" }}</td>
                <td class="whitespace-nowrap px-4 py-3 num">{{ rwf(o.total_amount) }}</td>
                <td class="px-4 py-3"><RowActions :label="`Order ${o.id}`" :actions="[{ kind: 'details', primary: true, run: () => show(o.id) }]" /></td>
              </tr>
            </tbody>
          </table>
        </div>
        <Pager :page="orders.page" :pages="orders.pages" :total="orders.total" @go="orders.load" />
      </LoadState>
    </template>

    <template v-else-if="tab === 'payments'">
      <p v-if="sumError" class="mb-4 text-sm text-danger">{{ sumError }}</p>
      <div v-if="summary" class="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <section class="rounded-xl border border-line bg-card p-4"><p class="text-xs font-semibold uppercase tracking-wide text-muted">Recorded order value</p><p class="num mt-1 text-xl font-semibold">{{ rwf(summary.recordedOrderValue.value) }}</p><p class="text-xs text-muted">{{ num(summary.recordedOrderValue.orders) }} orders, not cancelled</p></section>
        <section class="rounded-xl border border-line bg-card p-4"><p class="text-xs font-semibold uppercase tracking-wide text-muted">Marked paid</p><p class="num mt-1 text-xl font-semibold">{{ rwf(summary.paymentStatusAsRecorded.paid.value) }}</p><p class="text-xs text-muted">{{ num(summary.paymentStatusAsRecorded.paid.orders) }} orders</p></section>
        <section class="rounded-xl border border-line bg-card p-4"><p class="text-xs font-semibold uppercase tracking-wide text-muted">Payment pending</p><p class="num mt-1 text-xl font-semibold">{{ rwf(summary.paymentStatusAsRecorded.pending.value) }}</p><p class="text-xs text-muted">{{ num(summary.paymentStatusAsRecorded.pending.orders) }} orders</p></section>
        <section class="rounded-xl border border-line bg-card p-4"><p class="text-xs font-semibold uppercase tracking-wide text-muted">Marked refunded</p><p class="num mt-1 text-xl font-semibold">{{ rwf(summary.paymentStatusAsRecorded.refunded.value) }}</p><p class="text-xs text-muted">{{ num(summary.paymentStatusAsRecorded.refunded.orders) }} orders</p></section>
      </div>
      <div v-if="summary" class="mb-6 rounded-lg border border-[#F4A340]/50 bg-[#F4A340]/10 p-4 text-sm">
        <p class="font-semibold">About these figures</p>
        <ul class="mt-1 list-disc space-y-1 pl-5 text-ink-2">
          <li v-for="(n, k) in summary.notes" :key="k">{{ n }}</li>
        </ul>
        <p class="mt-2 text-ink-2">Confirmed received payments: <strong>not available</strong>. Commissions: <strong>not available</strong>.</p>
      </div>
      <LoadState :loading="tx.loading" :error="tx.error" :empty="!tx.items.length" empty-text="No payment records." @retry="tx.load()">
        <ul class="divide-y divide-line rounded-xl border border-line bg-card text-sm">
          <li v-for="o in tx.items" :key="o.id" class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span><strong class="num">{{ o.code }}</strong> · {{ o.vendor?.shop_name }} · <span class="text-muted">{{ when(o.updated_at) }}</span></span>
            <span class="flex items-center gap-2"><Badge :value="o.payment_status" /> {{ o.payment_method }} <span class="num">{{ rwf(o.total_amount) }}</span></span>
          </li>
        </ul>
        <Pager :page="tx.page" :pages="tx.pages" :total="tx.total" @go="tx.load" />
      </LoadState>
    </template>

    <Drawer :open="!!open" :title="open ? `Order ${open.code}` : ''" @close="open = null">
      <template v-if="open">
        <div class="mb-4 flex gap-2"><Badge :value="open.status" /><Badge :value="open.payment_status" /></div>
        <Facts
          :rows="[
            ['Customer', `${open.customer?.name} (#${open.customer?.id})`], ['Shop', open.vendor?.shop_name], ['Placed', when(open.created_at)],
            ...(open.fulfilment && open.fulfilment !== 'PICKUP_SLOT'
              ? [['Fulfilment', FULFILMENT[open.fulfilment].label], ['Arrangement', scheduleState(open, 'vendor')?.label], ['Requested (original)', appt(open.requested_for)], ['Agreed appointment', open.appointment_for ? appt(open.appointment_for) : 'Not agreed yet'], ['Expected ready (estimate)', open.ready_by && apptDay(open.ready_by)], ['Delivery address on file', open.fulfilment === 'DELIVERY_ARRANGED' ? (open.delivery_address_on_file ? 'Yes (not shown)' : 'No') : null], ['Arrangement history', open.schedule_events?.length ? open.schedule_events.map((e) => `${SCHEDULE_EVENT[e.kind]}${e.for_at ? ' ' + appt(e.for_at) : ''} (${e.actor_role?.toLowerCase() || 'system'}, ${when(e.created_at)})`).join(' → ') : null]]
              : [['Pickup', when(open.pickup_time)]]),
            ['Payment method', open.payment_method], ['Payment status (as recorded)', open.payment_status], ['Mobile-money number on file', open.payment_phone_on_file ? 'Yes (not shown)' : 'No'],
            ['Subtotal', rwf(open.subtotal)], ['Discount', rwf(open.discount)], ['Total', rwf(open.total_amount)], ['Promo', open.promo_code], ['Cancel reason', open.cancel_reason],
          ]"
        />
        <h3 class="mt-5 text-sm font-semibold">Items</h3>
        <ul class="mt-2 divide-y divide-line text-sm">
          <li v-for="i in open.items" :key="i.id" class="flex justify-between py-2"><span>{{ i.quantity }} × {{ i.menu_item?.name }}</span><span class="num">{{ rwf(i.unit_price * i.quantity) }}</span></li>
        </ul>
        <h3 class="mt-5 text-sm font-semibold">Support cases</h3>
        <p class="text-sm text-ink-2"><span v-for="c in open.support_cases" :key="c.id" class="mr-3">{{ c.reference }} <Badge :value="c.status" /></span><span v-if="!open.support_cases.length">None.</span></p>
      </template>
    </Drawer>
  </div>
</template>
