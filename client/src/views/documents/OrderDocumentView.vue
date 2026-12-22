<script setup>
// One order document (Stage 2): Order Summary, Payment Receipt, Cancellation Notice, Refund
// Confirmation (customer) or Vendor Order Slip (+ the customer documents, read-only) for the shop.
// Everything comes from GET …/orders/:id/document (Stage 1 data, server access rules): saved shop
// details and item names, the order's own money figures, the payment history and its evidence.
import { ref, computed, watch } from "vue";
import { useRoute } from "vue-router";
import api, { errMsg } from "../../composables/useApi.js";
import { rwf, STATUS, FULFILMENT, PAYMENT } from "../../lib/format.js";
import { kigali, EVIDENCE, BY, CANCELLED_BY, pdfName, documentPath } from "../../lib/documents.js";
import DocumentSheet from "../../components/documents/DocumentSheet.vue";

const props = defineProps({ audience: { type: String, default: "customer" } });
const route = useRoute();
const doc = ref(null);
const error = ref("");

async function load() {
  doc.value = null;
  error.value = "";
  try {
    const path = props.audience === "vendor" ? `/vendor/orders/${route.params.id}/document` : `/orders/${route.params.id}/document`;
    doc.value = (await api.get(path)).data;
  } catch (e) {
    error.value = errMsg(e);
  }
}
watch(() => route.params.id, load, { immediate: true });

const type = computed(() => route.params.type);
const available = computed(() => doc.value?.documents || []);
const meta = computed(() => available.value.find((d) => d.type === type.value) || null);
const backTo = computed(() => (props.audience === "vendor" ? `/vendor/orders/${route.params.id}/record` : `/orders/${route.params.id}`));

const paidEvent = computed(() => [...(doc.value?.paymentHistory || [])].reverse().find((e) => e.kind === "PAID") || null);
const refundEvent = computed(() => [...(doc.value?.paymentHistory || [])].reverse().find((e) => e.kind === "REFUNDED") || null);
const method = computed(() => PAYMENT[doc.value?.payment?.method] || doc.value?.payment?.method);

// Simulated money is marked on the document itself (approved 2026-12-22): never presented as received.
const simulated = computed(() => {
  const d = doc.value;
  if (!d) return false;
  if (type.value === "payment-receipt") return paidEvent.value ? paidEvent.value.evidence === "SIMULATED" : d.payment.simulated;
  if (type.value === "refund-confirmation") return refundEvent.value ? refundEvent.value.evidence === "SIMULATED" : d.payment.simulated;
  return false;
});
const band = computed(() => (simulated.value ? "Simulated — no money was moved" : ""));

const handover = computed(() => {
  const d = doc.value;
  if (!d) return [];
  const h = d.handover || {};
  const rows = [["How", FULFILMENT[d.fulfilment]?.label || d.fulfilment]];
  if (h.pickupTime) rows.push(["Pickup time", kigali(h.pickupTime)]);
  if (h.appointmentFor) rows.push(["Agreed time", kigali(h.appointmentFor)]);
  else if (h.requestedFor) rows.push(["Requested time", `${kigali(h.requestedFor)} (not yet agreed)`]);
  if (h.readyBy) rows.push(["Ready by", kigali(h.readyBy)]);
  if (d.deliveryAddress) rows.push(["Delivery address", d.deliveryAddress]);
  if (d.completedAt) rows.push(["Completed", kigali(d.completedAt)]);
  return rows;
});
// A missing time is never guessed. Say why it's missing: an older order, or no payment records here.
const noTime = (what) => (doc.value?.record?.tablesReady ? `Not recorded — ${what} before these times were kept` : "Not available in this environment");
const statusLabel = computed(() => (doc.value ? `${STATUS[doc.value.status]?.label || doc.value.status} · ${doc.value.payment.label}` : ""));
const recordNote = computed(() => {
  const r = doc.value?.record;
  if (!r) return "";
  if (r.source === "BACKFILL") return `Shop details and item names were recorded on ${kigali(r.capturedAt)}, after this order was placed (it predates saved records).`;
  if (r.source === "LIVE") return "Shop details and item names are the current ones: saved records are not available in this environment.";
  return "Shop details and item names as saved when the order was placed.";
});
</script>

<template>
  <div v-if="error" class="mx-auto max-w-3xl px-4 py-10">
    <p class="rounded-md bg-danger-soft p-4 text-danger" role="alert">{{ error }}</p>
  </div>
  <div v-else-if="!doc" class="mx-auto max-w-3xl px-4 py-10 text-ink-2">Loading the document…</div>
  <div v-else-if="!meta" class="mx-auto max-w-3xl px-4 py-10">
    <p class="rounded-md bg-paper-2 p-4">This document isn't available for order {{ doc.reference }} (for example, a receipt exists only once the order is paid).</p>
    <RouterLink :to="backTo" class="mt-4 inline-block text-sm font-semibold underline">← Back to the order</RouterLink>
  </div>

  <DocumentSheet
    v-else
    :title="meta.title"
    :reference="`Order ${doc.reference}`"
    :generated-at="doc.generatedAt"
    :status="statusLabel"
    :band="band"
    :watermark="simulated ? 'SIMULATED' : ''"
    :filename="pdfName(meta.title, doc.reference)"
  >
    <template #back>
      <RouterLink :to="backTo" class="text-muted hover:text-ink">← Back to the order</RouterLink>
    </template>
    <template #above>
      <nav v-if="available.length > 1" class="no-print mb-4 flex flex-wrap gap-2" aria-label="Documents for this order">
        <RouterLink v-for="d in available" :key="d.type" :to="documentPath(audience, doc.orderId, d.type)" class="rounded-full border px-3 py-1 text-xs font-semibold" :class="d.type === type ? 'border-ink bg-ink text-paper' : 'border-line hover:border-ink'">{{ d.title }}</RouterLink>
      </nav>
    </template>

    <!-- Parties -->
    <section class="doc-keep grid gap-4 sm:grid-cols-2">
      <div>
        <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">{{ type === "order-slip" ? "Shop" : "From" }}</h2>
        <p class="mt-1 font-semibold" data-test="doc-shop">{{ doc.shop.name }}</p>
        <p>Business code {{ doc.shop.businessCode }}</p>
        <p class="text-ink-2">{{ doc.shop.location }} · {{ doc.shop.phone }}</p>
      </div>
      <div>
        <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">{{ type === "order-slip" ? "Customer" : "Issued to" }}</h2>
        <p class="mt-1 font-semibold">{{ doc.customer?.name || "—" }}</p>
        <p v-if="audience === 'vendor' && doc.customer?.phone">{{ doc.customer.phone }}</p>
        <p class="text-ink-2">Order placed {{ kigali(doc.placedAt) }}</p>
      </div>
    </section>

    <!-- Payment Receipt -->
    <section v-if="type === 'payment-receipt'" class="doc-keep rounded-lg border-2 border-line p-4" data-test="receipt-box">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <p class="text-ink-2">{{ simulated ? "Amount (simulated payment)" : "Amount paid" }}</p>
        <p class="num text-2xl font-bold">{{ rwf(paidEvent?.amount ?? doc.money.total) }}</p>
      </div>
      <dl class="mt-3 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        <div><dt class="text-xs text-muted">Method</dt><dd>{{ method }}<template v-if="doc.paymentPhone"> · {{ doc.paymentPhone }}</template></dd></div>
        <div><dt class="text-xs text-muted">Payment time</dt><dd>{{ paidEvent ? kigali(paidEvent.at) : noTime("paid") }}</dd></div>
        <div class="sm:col-span-2"><dt class="text-xs text-muted">What backs this payment</dt><dd class="font-semibold">{{ paidEvent ? EVIDENCE[paidEvent.evidence] : doc.payment.detail }}</dd></div>
        <div v-if="paidEvent?.by"><dt class="text-xs text-muted">Recorded by</dt><dd>{{ BY[paidEvent.by] || paidEvent.by }}</dd></div>
      </dl>
      <p v-if="simulated" class="mt-3 font-semibold text-[#8a4d06]">This is not proof that money was collected. No mobile-money provider is connected yet.</p>
      <p v-if="doc.payment.status === 'REFUNDED'" class="mt-3 font-semibold">This payment was later refunded<template v-if="refundEvent"> on {{ kigali(refundEvent.at) }}</template>. See the Refund Confirmation.</p>
    </section>

    <!-- Refund Confirmation -->
    <section v-if="type === 'refund-confirmation'" class="doc-keep rounded-lg border-2 border-line p-4" data-test="refund-box">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <p class="text-ink-2">{{ simulated ? "Amount (simulated refund)" : "Amount refunded" }}</p>
        <p class="num text-2xl font-bold">{{ rwf(refundEvent?.amount ?? doc.money.total) }}</p>
      </div>
      <dl class="mt-3 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        <div><dt class="text-xs text-muted">Refunded to</dt><dd>{{ method }}<template v-if="doc.paymentPhone"> · {{ doc.paymentPhone }}</template></dd></div>
        <div><dt class="text-xs text-muted">Refund time</dt><dd>{{ refundEvent ? kigali(refundEvent.at) : noTime("refunded") }}</dd></div>
        <div><dt class="text-xs text-muted">Original payment time</dt><dd>{{ paidEvent ? kigali(paidEvent.at) : noTime("paid") }}</dd></div>
        <div><dt class="text-xs text-muted">What backs this refund</dt><dd class="font-semibold">{{ refundEvent ? EVIDENCE[refundEvent.evidence] : doc.payment.detail }}</dd></div>
        <div v-if="doc.cancelReason" class="sm:col-span-2"><dt class="text-xs text-muted">Reason</dt><dd>{{ doc.cancelReason }}</dd></div>
      </dl>
      <p v-if="simulated" class="mt-3 font-semibold text-[#8a4d06]">No money was moved: this refund was recorded in the app only.</p>
    </section>

    <!-- Cancellation Notice -->
    <section v-if="type === 'cancellation-notice'" class="doc-keep rounded-lg border-2 border-line p-4" data-test="cancel-box">
      <dl class="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        <div><dt class="text-xs text-muted">Cancelled by</dt><dd class="font-semibold">{{ CANCELLED_BY[doc.cancelledBy] || "Not recorded" }}</dd></div>
        <div><dt class="text-xs text-muted">Reason</dt><dd>{{ doc.cancelReason || "No reason given" }}</dd></div>
        <div class="sm:col-span-2"><dt class="text-xs text-muted">Payment</dt>
          <dd v-if="doc.payment.status === 'REFUNDED'">{{ doc.payment.label }} — see the Refund Confirmation.</dd>
          <dd v-else-if="doc.payment.status === 'PENDING'">Nothing was paid for this order, so there is nothing to refund.</dd>
          <dd v-else>{{ doc.payment.label }}: {{ doc.payment.detail }}</dd>
        </div>
      </dl>
      <p class="mt-3 text-xs text-muted">The time of the cancellation itself isn't recorded by IsokoHub, so it isn't shown.</p>
    </section>

    <!-- Order Slip: what to prepare, big and plain -->
    <section v-if="type === 'order-slip'" class="doc-keep rounded-lg border-2 border-ink p-4 text-center">
      <p class="text-xs uppercase tracking-wide text-muted">Order</p>
      <p class="font-mono text-3xl font-bold tracking-widest">{{ doc.reference }}</p>
      <p v-if="doc.payment.status === 'PENDING' && doc.payment.method === 'CASH'" class="mt-1 font-semibold">Collect {{ rwf(doc.money.total) }} in cash</p>
      <p v-else class="mt-1 font-semibold">{{ doc.payment.label }}</p>
    </section>

    <!-- Handover -->
    <section class="doc-keep">
      <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Order</h2>
      <dl class="mt-1 grid gap-x-6 gap-y-1 sm:grid-cols-2">
        <div v-for="[k, v] in handover" :key="k"><dt class="inline text-ink-2">{{ k }}: </dt><dd class="inline">{{ v }}</dd></div>
      </dl>
    </section>

    <!-- Items -->
    <section>
      <table class="w-full text-sm">
        <thead class="border-b-2 border-ink text-left text-xs uppercase tracking-wide text-muted">
          <tr>
            <th v-if="type === 'order-slip'" class="w-8 py-2"><span class="sr-only">Done</span></th>
            <th class="py-2 pr-2">Item</th>
            <th class="py-2 px-2 text-right">Qty</th>
            <th class="py-2 px-2 text-right">Unit price</th>
            <th class="py-2 pl-2 text-right">Amount</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-line">
          <tr v-for="(l, i) in doc.lines" :key="i" data-test="doc-line">
            <td v-if="type === 'order-slip'" class="py-2"><span class="inline-block h-4 w-4 rounded-sm border-2 border-ink align-middle" /></td>
            <td class="py-2 pr-2"><span class="font-medium">{{ l.name }}</span><span v-if="l.category" class="block text-xs text-muted">{{ l.category }}</span></td>
            <td class="num py-2 px-2 text-right" :class="type === 'order-slip' && 'text-lg font-bold'">{{ l.quantity }}</td>
            <td class="num py-2 px-2 text-right">{{ rwf(l.unitPrice) }}</td>
            <td class="num py-2 pl-2 text-right">{{ rwf(l.lineTotal) }}</td>
          </tr>
        </tbody>
      </table>
      <dl class="doc-keep ml-auto mt-3 max-w-xs space-y-1">
        <div class="flex justify-between"><dt class="text-ink-2">Subtotal</dt><dd class="num">{{ rwf(doc.money.subtotal) }}</dd></div>
        <div v-if="doc.money.discount" class="flex justify-between"><dt class="text-ink-2">Discount<template v-if="doc.money.promoCode"> ({{ doc.money.promoCode }})</template></dt><dd class="num">−{{ rwf(doc.money.discount) }}</dd></div>
        <div class="flex justify-between border-t-2 border-ink pt-1 text-base font-bold"><dt>Total</dt><dd class="num" data-test="doc-total">{{ rwf(doc.money.total) }}</dd></div>
      </dl>
    </section>

    <!-- Payment (summary / slip) -->
    <section v-if="type === 'order-summary' || type === 'order-slip'" class="doc-keep">
      <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Payment</h2>
      <p class="mt-1"><span class="font-semibold">{{ doc.payment.label }}</span> · {{ method }}</p>
      <p class="text-ink-2">{{ doc.payment.detail }}</p>
    </section>

    <section v-if="doc.note" class="doc-keep">
      <h2 class="text-xs font-semibold uppercase tracking-wide text-muted">Note from the customer</h2>
      <p class="mt-1 whitespace-pre-line">{{ doc.note }}</p>
    </section>

    <p class="text-xs text-muted">{{ recordNote }}</p>
  </DocumentSheet>
</template>
