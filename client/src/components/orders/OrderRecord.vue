<script setup>
// Order documents, Stage 1: the SAVED record of an order, read-only. Shows what the documents will
// be built from: the shop details and product names frozen at checkout (or recorded later for
// older orders), the money, and the payment history with its evidence. One component for the
// customer and the vendor; the server decides what each may see (GET …/orders/:id/document).
// The printable documents (Order Summary, Payment Receipt, …) are Stage 2.
import { ref, watch, computed } from "vue";
import api, { errMsg } from "../../composables/useApi.js";
import { rwf, when } from "../../lib/format.js";
import { documentPath } from "../../lib/documents.js";

const props = defineProps({
  orderId: { type: [Number, String], required: true },
  audience: { type: String, default: "customer" }, // customer | vendor
  refreshKey: { type: [Number, String], default: 0 }, // change it to reload (e.g. after a status change)
});

const doc = ref(null);
const error = ref("");
const loading = ref(false);
async function load() {
  loading.value = true;
  try {
    const path = props.audience === "vendor" ? `/vendor/orders/${props.orderId}/document` : `/orders/${props.orderId}/document`;
    doc.value = (await api.get(path)).data;
    error.value = "";
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    loading.value = false;
  }
}
watch(() => [props.orderId, props.refreshKey], load, { immediate: true });

const EVIDENCE = {
  SIMULATED: { label: "Simulated", cls: "bg-[#F4A340]/15 text-[#8a4d06] border-[#F4A340]/50", note: "No money moved" },
  RECORDED_BY_SHOP: { label: "Recorded by the shop", cls: "bg-[#159B83]/10 text-[#0B5D4F] border-[#159B83]/40", note: "Cash received" },
  PROVIDER_CONFIRMED: { label: "Provider confirmed", cls: "bg-forest-soft text-forest border-forest/30", note: "" },
};
const METHOD = { MOMO: "MTN MoMo", AIRTEL: "Airtel Money", CASH: "Cash" };
const BY = { CUSTOMER: "the customer", VENDOR: "the shop" };
const saved = computed(() => doc.value?.record?.source !== "LIVE");
const source = computed(() => {
  const r = doc.value?.record;
  if (!r) return null;
  if (r.source === "CHECKOUT") return { label: "Saved at checkout", cls: "bg-[#159B83]/10 text-[#0B5D4F]", note: `Shop details and product names were saved when the order was placed (${when(r.capturedAt)}).` };
  if (r.source === "BACKFILL") return { label: "Recorded later", cls: "bg-[#F4A340]/15 text-[#8a4d06]", note: `This order was placed before records were kept. Its shop details and product names were recorded on ${when(r.capturedAt)}, after it was placed.` };
  return { label: "Live details (not saved)", cls: "bg-paper-2 text-ink-2", note: "Order records aren't available in this environment yet, so the current shop details and product names are shown." };
});
</script>

<template>
  <section class="card p-5 sm:p-6" aria-labelledby="order-record-title">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 id="order-record-title" class="text-lg font-semibold">Order record</h2>
        <p class="text-xs text-muted">The saved details every document for this order is built from.</p>
      </div>
      <span v-if="source" class="rounded-full px-2.5 py-1 text-xs font-semibold" :class="source.cls" data-test="record-source">{{ source.label }}</span>
    </div>

    <p v-if="error" class="mt-4 rounded-md bg-danger-soft p-3 text-sm text-danger" role="alert">{{ error }} <button class="font-semibold underline" @click="load">Retry</button></p>
    <p v-else-if="loading && !doc" class="mt-4 text-sm text-ink-2">Loading…</p>

    <template v-else-if="doc">
      <p class="mt-3 text-xs text-ink-2">{{ source.note }}</p>

      <dl class="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div><dt class="text-xs text-muted">Order reference</dt><dd class="font-mono font-semibold">{{ doc.reference }}</dd></div>
        <div><dt class="text-xs text-muted">Placed</dt><dd>{{ when(doc.placedAt) }}</dd></div>
        <div class="sm:col-span-2">
          <dt class="text-xs text-muted">{{ saved ? "Shop (as saved)" : "Shop (current details)" }}</dt>
          <dd data-test="saved-shop">
            <span class="font-semibold">{{ doc.shop.name }}</span> · <span class="num">{{ doc.shop.businessCode }}</span><br />
            <span class="text-ink-2">{{ doc.shop.location }} · {{ doc.shop.phone }}</span>
          </dd>
          <dd v-if="doc.shopNow" class="mt-1 text-xs text-muted" data-test="shop-now">Now listed as {{ doc.shopNow.name }} · {{ doc.shopNow.location }}</dd>
        </div>
        <div v-if="audience === 'vendor' && doc.customer" class="sm:col-span-2">
          <dt class="text-xs text-muted">Customer</dt>
          <dd>{{ doc.customer.name }}<template v-if="doc.customer.phone"> · {{ doc.customer.phone }}</template></dd>
        </div>
      </dl>

      <div class="mt-5 overflow-x-auto">
        <table class="w-full min-w-[18rem] text-sm">
          <thead class="border-b border-line text-left text-xs text-muted">
            <tr><th class="py-2 pr-2 font-semibold">{{ saved ? "Item (as saved)" : "Item (current name)" }}</th><th class="py-2 px-2 text-right font-semibold">Qty</th><th class="py-2 px-2 text-right font-semibold">Price</th><th class="py-2 pl-2 text-right font-semibold">Total</th></tr>
          </thead>
          <tbody class="divide-y divide-line">
            <tr v-for="(l, i) in doc.lines" :key="i" data-test="saved-line">
              <td class="py-2 pr-2">
                <span class="font-medium">{{ l.name }}</span>
                <span v-if="l.currentName" class="block text-xs text-muted">Now listed as {{ l.currentName }}</span>
              </td>
              <td class="num py-2 px-2 text-right">{{ l.quantity }}</td>
              <td class="num py-2 px-2 text-right">{{ rwf(l.unitPrice) }}</td>
              <td class="num py-2 pl-2 text-right">{{ rwf(l.lineTotal) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <dl class="mt-3 space-y-1 border-t border-line pt-3 text-sm">
        <div class="flex justify-between"><dt class="text-ink-2">Subtotal</dt><dd class="num">{{ rwf(doc.money.subtotal) }}</dd></div>
        <div v-if="doc.money.discount" class="flex justify-between"><dt class="text-ink-2">Discount ({{ doc.money.promoCode }})</dt><dd class="num">−{{ rwf(doc.money.discount) }}</dd></div>
        <div class="flex justify-between font-semibold"><dt>Total</dt><dd class="num">{{ rwf(doc.money.total) }}</dd></div>
      </dl>

      <div class="mt-5 rounded-lg border border-line p-4" data-test="payment">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="font-semibold">{{ doc.payment.label }}</p>
          <span class="text-xs text-muted">{{ doc.payment.method }}</span>
        </div>
        <p class="mt-1 text-sm text-ink-2">{{ doc.payment.detail }}</p>
        <p v-if="doc.payment.status !== 'PENDING' && !doc.payment.moneyCollected" class="mt-2 text-xs font-semibold text-[#8a4d06]">Not evidence that money was collected.</p>
      </div>

      <h3 class="mt-5 text-sm font-semibold">Payment history</h3>
      <ol v-if="doc.paymentHistory.length" class="mt-2 space-y-2" data-test="payment-history">
        <li v-for="(e, i) in doc.paymentHistory" :key="i" class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-paper-2 px-3 py-2 text-sm">
          <span class="font-semibold">{{ e.kind === "PAID" ? "Paid" : "Refunded" }}</span>
          <span class="num">{{ rwf(e.amount) }}</span>
          <span class="text-ink-2">{{ METHOD[e.method] }}<template v-if="BY[e.by]"> · by {{ BY[e.by] }}</template></span>
          <span class="rounded-full border px-2 py-0.5 text-xs font-semibold" :class="EVIDENCE[e.evidence]?.cls">{{ EVIDENCE[e.evidence]?.label }}<template v-if="EVIDENCE[e.evidence]?.note"> · {{ EVIDENCE[e.evidence].note }}</template></span>
          <span class="ml-auto text-xs text-muted">{{ when(e.at) }}</span>
        </li>
      </ol>
      <p v-else class="mt-2 text-sm text-ink-2" data-test="payment-history-empty">
        {{ doc.payment.status === "PENDING" ? "No payment yet." : saved ? "No payment time recorded for this order. Dates are never guessed." : "Payment history isn't available in this environment. Dates are never guessed." }}
      </p>

      <div v-if="doc.documents?.length" class="mt-5 border-t border-line pt-4" data-test="documents">
        <h3 class="text-sm font-semibold">Documents</h3>
        <p class="text-xs text-muted">Open, print or download as PDF at any time.</p>
        <div class="mt-2 flex flex-wrap gap-2">
          <RouterLink v-for="d in doc.documents" :key="d.type" :to="documentPath(audience, doc.orderId, d.type)" class="btn btn-outline btn-sm">{{ d.title }}</RouterLink>
        </div>
      </div>

      <p class="mt-5 border-t border-line pt-3 text-xs text-muted">
        Status: {{ doc.status.toLowerCase() }}<template v-if="doc.cancelReason"> ({{ doc.cancelReason }})</template> · Generated {{ when(doc.generatedAt) }}
      </p>
    </template>
  </section>
</template>
