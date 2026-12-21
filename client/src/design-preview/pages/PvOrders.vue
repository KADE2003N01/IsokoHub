<script setup>
// DESIGN PREVIEW ONLY: Orders (plan 4.3): board, history, order drawer, cancel and cash dialogs.
// Moving an order only changes this tab's sample data.
import { ref, computed } from "vue";
import { Search, Phone, MessageSquare, Printer, Download, CalendarClock, Inbox, ChevronLeft, ChevronRight, Ticket, Eye } from "lucide-vue-next";
import { biz, can, done, notSaved } from "../store.js";
import { rwf } from "../data.js";
import { orderStatus, paymentStatus } from "../ui/status.js";
import PvTag from "../ui/PvTag.vue";
import PvTabs from "../ui/PvTabs.vue";
import PvDrawer from "../ui/PvDrawer.vue";
import PvState from "../ui/PvState.vue";
import Modal from "../../components/ui/Modal.vue";

const tab = ref("board");
const q = ref("");
const method = ref("All");
const payment = ref("All");
const manage = computed(() => can("orders.manage"));

const total = (o) => o.lines.reduce((s, l) => s + l.qty * l.price, 0) - o.discount;
const match = (o) => {
  const t = q.value.trim().toLowerCase();
  if (t && !`${o.code} ${o.customer}`.toLowerCase().includes(t)) return false;
  if (method.value !== "All" && o.method !== method.value) return false;
  if (payment.value === "Cash" && !o.payment.startsWith("cash")) return false;
  if (payment.value === "Mobile money" && !o.payment.startsWith("momo")) return false;
  return true;
};

const columns = computed(() => [
  { key: "NEW", label: "New", accent: "border-t-[#F4A340]" },
  { key: "ACCEPTED", label: "Accepted", accent: "border-t-[#193B50]" },
  { key: "PREPARING", label: biz.value.labels.prepTitle, accent: "border-t-[#159B83]" },
  { key: "READY", label: "Ready", accent: "border-t-[#0E7A67]" },
]);
const inCol = (k) => biz.value.orders.filter((o) => (k === "NEW" ? ["NEW", "ARRANGE"].includes(o.status) : o.status === k) && match(o));
const phoneCol = ref("NEW");

const NEXT = { NEW: ["ACCEPTED", "Accept"], ACCEPTED: ["PREPARING", "Start"], PREPARING: ["READY", "Mark ready"], READY: ["COMPLETED", "Complete"] };
const next = (o) => NEXT[o.status];

const drawerOrder = ref(null);
const cancelling = ref(null);
const cancelReason = ref("Item out of stock");
const completing = ref(null);

function advance(o) {
  const [to, label] = next(o);
  if (to === "COMPLETED") {
    completing.value = o;
    return;
  }
  o.status = to;
  o.timeline.push(`${label === "Start" ? biz.value.labels.prep : label} just now by you`);
  done(`${o.code}: ${orderStatus(to, biz.value.labels)[0]}`);
}
function complete() {
  const o = completing.value;
  o.status = "COMPLETED";
  if (o.payment === "cash") o.payment = "cash_done";
  o.timeline.push("Completed just now by you");
  completing.value = null;
  drawerOrder.value = null;
  done(`${o.code} completed`);
}
function cancel() {
  const o = cancelling.value;
  o.status = "CANCELLED";
  if (o.payment === "momo_sim") o.payment = "refunded_sim";
  o.timeline.push(`Cancelled just now by you: ${cancelReason.value}`);
  cancelling.value = null;
  drawerOrder.value = null;
  done(`${o.code} cancelled`);
}

// History: 50 per page with Prev/Next; phones use "Load more" (PD-12).
const page = ref(1);
const phoneShown = ref(20);
const statusF = ref("All");
const range = ref("7 days");
const rows = computed(() => biz.value.history.filter((h) => (statusF.value === "All" || h.status === statusF.value.toUpperCase()) && match({ ...h, method: "All", payment: "" })));
const pageRows = computed(() => rows.value.slice((page.value - 1) * 50, page.value * 50));
const pages = computed(() => Math.max(1, Math.ceil(rows.value.length / 50)));
const sums = computed(() => {
  const r = rows.value;
  const ok = r.filter((h) => h.status === "COMPLETED");
  return {
    value: r.filter((h) => h.status !== "CANCELLED").reduce((s, h) => s + h.total, 0),
    completed: ok.reduce((s, h) => s + h.total, 0),
    cash: ok.filter((h) => h.payment === "cash_done").reduce((s, h) => s + h.total, 0),
    momo: ok.filter((h) => h.payment === "momo_sim").reduce((s, h) => s + h.total, 0),
    cancelled: r.filter((h) => h.status === "CANCELLED").length,
  };
});
const exportOpen = ref(false);
function openHistory(h) {
  drawerOrder.value = { ...h, phone: "Hidden once finished", method: "Pickup", lines: [{ name: h.items.replace(/^\d+× /, ""), qty: Number(h.items.split("×")[0]), price: h.total / Number(h.items.split("×")[0]) }], discount: 0, note: "", promo: null, timeline: ["Placed", h.status === "CANCELLED" ? "Cancelled" : "Completed"] };
}
</script>

<template>
  <Teleport to="#pv-actions" defer>
    <span class="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-[#159B83]/40 bg-[#DDF3EE] px-3 text-xs font-bold text-[#0B5D4F]" role="status">
      <span class="h-2 w-2 rounded-full bg-[#159B83]" aria-hidden="true" /> Live: new orders appear automatically
    </span>
  </Teleport>

  <PvTabs v-model="tab" label="Orders views" :tabs="[{ key: 'board', label: 'Board', count: biz.orders.filter((o) => !['COMPLETED', 'CANCELLED'].includes(o.status)).length }, { key: 'history', label: 'History' }]" />

  <PvState empty-title="No orders yet" empty-text="New orders appear here the moment customers place them, with a sound if you switch it on." :empty-icon="Inbox">
    <!-- Filters -->
    <div class="mt-4 flex flex-wrap items-center gap-2">
      <label class="relative min-w-[14rem] flex-1 sm:max-w-sm">
        <span class="sr-only">Search orders</span>
        <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" />
        <input v-model="q" class="field !pl-9" placeholder="Search code or customer name" />
      </label>
      <label v-if="tab === 'board'" class="text-sm"><span class="sr-only">Method</span>
        <select v-model="method" class="field !w-auto"><option>All</option><option>Pickup</option><option>Delivery</option></select>
      </label>
      <label v-if="tab === 'board'" class="text-sm"><span class="sr-only">Payment</span>
        <select v-model="payment" class="field !w-auto"><option>All</option><option>Cash</option><option>Mobile money</option></select>
      </label>
      <template v-if="tab === 'history'">
        <label><span class="sr-only">Status</span><select v-model="statusF" class="field !w-auto" @change="page = 1"><option>All</option><option>Completed</option><option>Cancelled</option></select></label>
        <label><span class="sr-only">Range</span><select v-model="range" class="field !w-auto"><option>Today</option><option>7 days</option><option>30 days</option><option>Custom…</option></select></label>
        <button v-if="can('stats.view')" class="btn btn-outline ml-auto" @click="exportOpen = true"><Download class="h-4 w-4" /> Export CSV</button>
      </template>
    </div>

    <p v-if="!manage" class="mt-3 flex items-center gap-2 rounded-xl border border-line bg-card px-4 py-2.5 text-sm"><Eye class="h-4 w-4 text-[#193B50]" aria-hidden="true" /> You can see orders. Changing them needs the "Handle orders" permission.</p>

    <!-- BOARD -->
    <template v-if="tab === 'board'">
      <!-- Phones: one column at a time, chosen with chips -->
      <div class="no-scrollbar mt-4 flex gap-2 overflow-x-auto md:hidden" role="tablist" aria-label="Order status">
        <button v-for="c in columns" :key="c.key" role="tab" :aria-selected="phoneCol === c.key" class="chip shrink-0 !min-h-11" :class="phoneCol === c.key && 'chip-on'" @click="phoneCol = c.key">
          {{ c.label }} <span class="num font-bold">{{ inCol(c.key).length }}</span>
        </button>
      </div>
      <!-- Tablet and desktop: the four columns keep a readable width and scroll sideways when the window is too narrow. -->
      <div class="pv-hscroll mt-4 grid gap-4 md:flex md:items-start md:overflow-x-auto md:pb-2" tabindex="0" aria-label="Order board, scrolls sideways">
        <section v-for="c in columns" :key="c.key" class="flex-col rounded-2xl border border-t-4 border-line bg-[#EEF1EE] p-2.5 md:min-w-[16.5rem] md:flex-1 md:shrink-0" :class="[c.accent, phoneCol === c.key ? 'flex' : 'hidden md:flex']" :aria-label="c.label">
          <h2 class="flex items-center justify-between px-1.5 pb-2 text-sm font-bold text-[#193B50]">{{ c.label }} <span class="num rounded-full bg-white px-2 text-xs">{{ inCol(c.key).length }}</span></h2>
          <p v-if="!inCol(c.key).length" class="rounded-xl border border-dashed border-line-2 px-3 py-6 text-center text-sm text-muted">Nothing here</p>
          <article v-for="o in inCol(c.key)" :key="o.id" class="mb-2.5 rounded-xl border border-line bg-card p-3 shadow-sm last:mb-0">
            <div class="flex items-start justify-between gap-2">
              <button class="num text-left font-mono text-sm font-bold text-[#193B50] hover:underline" @click="drawerOrder = o">{{ o.code }}</button>
              <PvTag :tone="orderStatus(o.status, biz.labels)[1]">{{ orderStatus(o.status, biz.labels)[0] }}</PvTag>
            </div>
            <p class="mt-1.5 text-sm font-semibold">{{ o.customer }} <span class="font-normal text-muted">· {{ o.method }}</span></p>
            <p class="text-xs text-ink-2"><CalendarClock class="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{{ o.when }}</p>
            <ul class="mt-2 text-sm"><li v-for="l in o.lines" :key="l.name" class="truncate">{{ l.qty }}× {{ l.name }}</li></ul>
            <p v-if="o.note" class="mt-1.5 rounded-lg bg-paper-2 px-2 py-1 text-xs italic text-ink-2">"{{ o.note }}"</p>
            <div class="mt-2 flex flex-wrap items-center justify-between gap-1.5">
              <PvTag :tone="paymentStatus(o.payment)[1]">{{ paymentStatus(o.payment)[0] }}</PvTag>
              <span class="num text-sm font-bold">{{ rwf(total(o)) }}</span>
            </div>
            <div class="wf-actions mt-3 grid grid-cols-2 gap-1.5">
              <template v-if="manage">
                <button v-if="o.status === 'ARRANGE'" class="btn btn-primary btn-sm col-span-2" @click="notSaved('The Arrange window keeps its four modes and adds a legend (B-29).')">Arrange time</button>
                <button v-else-if="next(o)" class="btn btn-primary btn-sm col-span-2" @click="advance(o)">{{ next(o)[1] }}</button>
              </template>
              <button class="btn btn-ghost btn-sm" :class="!manage && 'col-span-2'" @click="drawerOrder = o">Details</button>
              <button v-if="manage" class="btn btn-ghost btn-sm text-danger" @click="cancelling = o">Cancel</button>
            </div>
          </article>
        </section>
      </div>
    </template>

    <!-- HISTORY -->
    <template v-else>
      <dl class="mt-4 grid grid-cols-2 gap-2 rounded-2xl border border-line bg-card p-4 text-sm sm:grid-cols-3 lg:grid-cols-5">
        <div><dt class="text-muted">Order value</dt><dd class="num font-bold">{{ rwf(sums.value) }}</dd></div>
        <div><dt class="text-muted">Completed</dt><dd class="num font-bold">{{ rwf(sums.completed) }}</dd></div>
        <div><dt class="text-muted">Cash received</dt><dd class="num font-bold">{{ rwf(sums.cash) }}</dd></div>
        <div><dt class="text-muted">Mobile money <span class="text-warn">(simulated)</span></dt><dd class="num font-bold">{{ rwf(sums.momo) }}</dd></div>
        <div><dt class="text-muted">Cancelled</dt><dd class="num font-bold">{{ sums.cancelled }}</dd></div>
      </dl>

      <!-- Desktop and tablet table -->
      <div class="mt-3 hidden overflow-hidden rounded-2xl border border-line bg-card md:block">
        <div class="pv-hscroll overflow-x-auto" tabindex="0" aria-label="Order history, scrolls sideways">
        <table class="w-full min-w-[46rem] whitespace-nowrap text-left text-sm">
          <thead class="bg-[#F1F4F2] text-xs uppercase tracking-wide text-[#193B50]">
            <tr><th class="px-4 py-3">Order</th><th class="px-4 py-3">Customer</th><th class="px-4 py-3">Items</th><th class="px-4 py-3">When</th><th class="px-4 py-3">Payment</th><th class="px-4 py-3">Status</th><th class="px-4 py-3 text-right">Total</th></tr>
          </thead>
          <tbody>
            <tr v-for="h in pageRows" :key="h.id" class="cursor-pointer border-t border-line hover:bg-paper-2" tabindex="0" @click="openHistory(h)" @keydown.enter="openHistory(h)">
              <td class="num px-4 py-2.5 font-mono font-bold text-[#193B50]">{{ h.code }}</td>
              <td class="px-4 py-2.5">{{ h.customer }}</td>
              <td class="max-w-[14rem] truncate px-4 py-2.5">{{ h.items }}</td>
              <td class="whitespace-nowrap px-4 py-2.5 text-ink-2">{{ h.when }}</td>
              <td class="px-4 py-2.5"><PvTag :tone="paymentStatus(h.payment)[1]">{{ paymentStatus(h.payment)[0] }}</PvTag></td>
              <td class="px-4 py-2.5"><PvTag :tone="orderStatus(h.status)[1]">{{ orderStatus(h.status)[0] }}</PvTag></td>
              <td class="num px-4 py-2.5 text-right font-semibold">{{ rwf(h.total) }}</td>
            </tr>
          </tbody>
        </table>
        </div>
        <div class="flex items-center justify-between border-t border-line px-4 py-2.5 text-sm">
          <span class="num text-muted">{{ (page - 1) * 50 + 1 }}–{{ Math.min(page * 50, rows.length) }} of {{ rows.length }}</span>
          <div class="flex gap-2">
            <button class="btn btn-outline btn-sm" :disabled="page === 1" @click="page--"><ChevronLeft class="h-4 w-4" /> Prev</button>
            <button class="btn btn-outline btn-sm" :disabled="page === pages" @click="page++">Next <ChevronRight class="h-4 w-4" /></button>
          </div>
        </div>
      </div>
      <!-- Phone: cards + Load more -->
      <ul class="mt-3 space-y-2 md:hidden">
        <li v-for="h in rows.slice(0, phoneShown)" :key="h.id">
          <button class="w-full rounded-xl border border-line bg-card p-3 text-left" @click="openHistory(h)">
            <span class="flex items-center justify-between"><span class="num font-mono text-sm font-bold text-[#193B50]">{{ h.code }}</span><span class="num text-sm font-bold">{{ rwf(h.total) }}</span></span>
            <span class="mt-0.5 block text-sm">{{ h.customer }} · <span class="text-muted">{{ h.when }}</span></span>
            <span class="mt-0.5 block truncate text-xs text-ink-2">{{ h.items }}</span>
            <span class="mt-2 flex flex-wrap gap-1.5"><PvTag :tone="orderStatus(h.status)[1]">{{ orderStatus(h.status)[0] }}</PvTag><PvTag :tone="paymentStatus(h.payment)[1]">{{ paymentStatus(h.payment)[0] }}</PvTag></span>
          </button>
        </li>
        <li v-if="phoneShown < rows.length"><button class="btn btn-outline w-full" @click="phoneShown += 20">Load more ({{ rows.length - phoneShown }} left)</button></li>
      </ul>
    </template>
  </PvState>

  <!-- Order drawer -->
  <PvDrawer :open="!!drawerOrder" :title="drawerOrder?.code" :subtitle="drawerOrder && `${drawerOrder.customer} · ${drawerOrder.method}`" @close="drawerOrder = null">
    <template #head><button class="btn btn-ghost btn-sm hidden sm:inline-flex" @click="notSaved('The receipt prints with the shop name, business ID, items, totals and the simulated-payment marker. No customer phone.')"><Printer class="h-4 w-4" /> Print receipt</button></template>
    <template v-if="drawerOrder">
      <div class="flex flex-wrap gap-2">
        <PvTag :tone="orderStatus(drawerOrder.status, biz.labels)[1]">{{ orderStatus(drawerOrder.status, biz.labels)[0] }}</PvTag>
        <PvTag :tone="paymentStatus(drawerOrder.payment)[1]">{{ paymentStatus(drawerOrder.payment)[0] }}</PvTag>
      </div>
      <section class="mt-5">
        <h3 class="eyebrow">Customer</h3>
        <p class="mt-1 font-semibold">{{ drawerOrder.customer }}</p>
        <p class="flex items-center gap-2 text-sm text-ink-2"><Phone class="h-4 w-4" aria-hidden="true" /> {{ drawerOrder.phone }} <span class="text-xs text-muted">(hidden once the order is finished)</span></p>
        <p class="mt-1 text-sm"><CalendarClock class="mr-1 inline h-4 w-4" aria-hidden="true" />{{ drawerOrder.when }}</p>
      </section>
      <section class="mt-5">
        <h3 class="eyebrow">Items</h3>
        <table class="mt-1 w-full text-sm">
          <tbody>
            <tr v-for="l in drawerOrder.lines" :key="l.name" class="border-b border-line"><td class="py-2">{{ l.qty }}× {{ l.name }}</td><td class="num py-2 text-right">{{ rwf(l.qty * l.price) }}</td></tr>
            <tr v-if="drawerOrder.discount"><td class="py-2"><Ticket class="mr-1 inline h-4 w-4 text-[#0E7A67]" aria-hidden="true" />Code {{ drawerOrder.promo }}</td><td class="num py-2 text-right text-[#0B5D4F]">−{{ rwf(drawerOrder.discount) }}</td></tr>
            <tr class="font-bold"><td class="py-2">Total</td><td class="num py-2 text-right">{{ rwf(total(drawerOrder)) }}</td></tr>
          </tbody>
        </table>
        <p v-if="drawerOrder.payment === 'momo_sim'" class="mt-2 rounded-lg border border-dashed border-warn bg-warn-soft px-3 py-2 text-xs text-warn">Marked paid with <strong>simulated</strong> mobile money. No real money moved in this version.</p>
      </section>
      <section v-if="drawerOrder.note" class="mt-5">
        <h3 class="eyebrow">Customer note</h3>
        <p class="mt-1 rounded-lg bg-paper-2 px-3 py-2 text-sm italic"><MessageSquare class="mr-1 inline h-4 w-4" aria-hidden="true" />"{{ drawerOrder.note }}"</p>
      </section>
      <section class="mt-5">
        <h3 class="eyebrow">Timeline</h3>
        <ol class="mt-2 space-y-2 border-l-2 border-[#159B83]/40 pl-4 text-sm">
          <li v-for="(t, i) in drawerOrder.timeline" :key="i" class="relative"><span class="absolute -left-[1.3rem] top-1.5 h-2.5 w-2.5 rounded-full bg-[#159B83]" aria-hidden="true" />{{ t }}</li>
        </ol>
      </section>
      <section class="mt-5 rounded-xl border border-dashed border-[#193B50]/30 p-3 text-sm text-ink-2">
        <strong class="text-[#193B50]">Internal notes (team only)</strong> · Phase 4. Visual placeholder.
      </section>
    </template>
    <template v-if="drawerOrder && manage && next(drawerOrder)" #footer>
      <button class="btn btn-ghost text-danger" @click="cancelling = drawerOrder">Cancel order</button>
      <button class="btn btn-primary" @click="advance(drawerOrder)">{{ next(drawerOrder)[1] }}</button>
    </template>
  </PvDrawer>

  <!-- Cancel dialog (B-01 wording, B-04 code release) -->
  <Modal :open="!!cancelling" :title="`Cancel ${cancelling?.code}?`" @close="cancelling = null">
    <label class="label" for="pv-reason">Reason (the customer sees it)</label>
    <select id="pv-reason" v-model="cancelReason" class="field">
      <option>Item out of stock</option><option>Shop closing early</option><option>Customer asked to cancel</option><option>Other</option>
    </select>
    <ul class="mt-4 space-y-2 text-sm">
      <li v-if="cancelling?.payment === 'momo_sim'" class="rounded-lg border border-dashed border-warn bg-warn-soft px-3 py-2 text-warn">This order was marked paid with <strong>simulated</strong> mobile money. Cancelling marks it <strong>refunded</strong>; no real money moves in this version.</li>
      <li v-else class="text-ink-2">The customer will see the reason you choose.</li>
      <li v-if="cancelling?.promo" class="text-ink-2">The customer's use of code <strong>{{ cancelling.promo }}</strong> is given back.</li>
    </ul>
    <template #footer>
      <button class="btn btn-ghost" @click="cancelling = null">Keep order</button>
      <button class="btn btn-danger" @click="cancel">Cancel order</button>
    </template>
  </Modal>

  <!-- Cash completion (B-13) -->
  <Modal :open="!!completing" :title="completing?.payment === 'cash' ? 'Record cash and complete?' : 'Complete this order?'" @close="completing = null">
    <p v-if="completing?.payment === 'cash'" class="text-sm">Hand over <strong>{{ completing.code }}</strong> and record <strong class="num">{{ rwf(total(completing)) }} cash received</strong>?</p>
    <p v-else-if="completing" class="text-sm">Hand over <strong>{{ completing.code }}</strong> to {{ completing.customer }}.</p>
    <template #footer>
      <button class="btn btn-ghost" @click="completing = null">Back</button>
      <button class="btn btn-primary" @click="complete">{{ completing?.payment === "cash" ? "Record cash and complete" : "Complete order" }}</button>
    </template>
  </Modal>

  <!-- Export preview (O-6 with R-1..R-3) -->
  <Modal :open="exportOpen" title="Export orders (CSV)" width="max-w-xl" @close="exportOpen = false">
    <p class="text-sm text-ink-2">Visual preview of the Phase 2 export. The file will have these columns:</p>
    <ol class="mt-3 grid grid-cols-1 gap-1 text-sm sm:grid-cols-2">
      <li v-for="c in ['Order reference', 'Order date', 'Order status', 'Fulfilment method', 'Item subtotal', 'Discount', 'Order total', 'Customer name', 'Payment basis']" :key="c" class="rounded bg-paper-2 px-2 py-1">{{ c }}</li>
    </ol>
    <p class="mt-3 rounded-lg border border-dashed border-warn bg-warn-soft px-3 py-2 text-xs text-warn">Every row's <strong>Payment basis</strong> is "Simulated — no funds collected". No phone numbers or emails are included.</p>
    <template #footer>
      <button class="btn btn-ghost" @click="exportOpen = false">Close</button>
      <button class="btn btn-primary" @click="exportOpen = false; notSaved('Export arrives in Phase 2. No file was created.')"><Download class="h-4 w-4" /> Export</button>
    </template>
  </Modal>
</template>
