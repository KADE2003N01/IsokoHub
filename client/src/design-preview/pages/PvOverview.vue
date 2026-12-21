<script setup>
// DESIGN PREVIEW ONLY: Today (Overview), plan 4.2. Sample figures; definitions from plan 11.3.
import { ref, computed } from "vue";
import { RouterLink } from "vue-router";
import { ReceiptText, CalendarClock, MessageSquareReply, PackageOpen, ArrowRight, Sparkles, Camera, Store, CheckCircle2 } from "lucide-vue-next";
import { biz, can } from "../store.js";
import { rwf } from "../data.js";
import PvMoney from "../ui/PvMoney.vue";
import PvState from "../ui/PvState.vue";
import PvThumb from "../ui/PvThumb.vue";

const base = "/design-preview/vendor";
const k = computed(() => biz.value.kpi);
const o = computed(() => biz.value.orders);
const count = (s) => o.value.filter((x) => x.status === s).length;
const lowStock = computed(() => biz.value.items.filter((i) => i.stock != null && i.low != null && i.stock <= i.low && i.status !== "removed"));
const unreplied = computed(() => biz.value.reviews.filter((r) => !r.reply && !r.hidden).length);

const attention = computed(() =>
  [
    { n: count("NEW"), text: (n) => `${n} new ${biz.value.labels.unit}${n > 1 ? "s" : ""} to accept`, icon: ReceiptText, action: "Open board", to: `${base}/orders`, tone: "bg-[#FDEBD3] text-[#6B3F06]" },
    { n: count("ARRANGE"), text: (n) => `${n} ${biz.value.labels.unit}${n > 1 ? "s need" : " needs"} a time`, icon: CalendarClock, action: "Arrange", to: `${base}/orders`, tone: "bg-warn-soft text-warn" },
    { n: unreplied.value, text: (n) => `${n} review${n > 1 ? "s need" : " needs"} a reply`, icon: MessageSquareReply, action: "Reply", to: `${base}/reviews`, tone: "bg-[#E4EDF3] text-[#193B50]" },
    { n: lowStock.value.length, text: (n) => `${n} item${n > 1 ? "s" : ""} low on stock`, icon: PackageOpen, action: "Restock", to: `${base}/items`, tone: "bg-[#DDF3EE] text-[#0B5D4F]" },
  ].filter((a) => a.n > 0),
);

const queue = computed(() => [
  ["New", count("NEW"), "bg-[#F4A340]"],
  ["Accepted", count("ACCEPTED"), "bg-[#193B50]"],
  [biz.value.labels.prepTitle, count("PREPARING"), "bg-[#159B83]"],
  ["Ready", count("READY"), "bg-[#0E7A67]"],
]);

const days = ["8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18", "19", "20", "21"];
const max = computed(() => Math.max(...biz.value.trend));
const tip = ref(null);

const top = computed(() => [...biz.value.items].filter((i) => i.sold30).sort((a, b) => b.sold30 - a.sold30).slice(0, 4));
const hours = ["7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18"];
</script>

<template>
  <PvState empty-title="Your first orders will appear here" empty-text="Finish these steps so customers can find and order from your shop." :empty-icon="Sparkles">
    <template #empty-actions>
      <ol class="mx-auto grid max-w-xl gap-2 text-left sm:grid-cols-3">
        <li class="rounded-xl border border-line bg-paper-2 p-3 text-sm"><CheckCircle2 class="mb-1 h-5 w-5 text-[#0E7A67]" /> <strong>Add your items</strong><br /><span class="text-muted">At least 3, with prices.</span></li>
        <li class="rounded-xl border border-line bg-paper-2 p-3 text-sm"><Camera class="mb-1 h-5 w-5 text-[#193B50]" /> <strong>Add photos</strong><br /><span class="text-muted">Cover, logo and item photos.</span></li>
        <li class="rounded-xl border border-line bg-paper-2 p-3 text-sm"><Store class="mb-1 h-5 w-5 text-[#193B50]" /> <strong>Open the shop</strong><br /><span class="text-muted">Switch to "Accepting orders".</span></li>
      </ol>
    </template>

    <!-- Needs attention -->
    <section aria-labelledby="att" class="rounded-2xl border border-line bg-card p-4 sm:p-5">
      <h2 id="att" class="text-sm font-bold uppercase tracking-[0.08em] text-[#193B50]">Needs attention</h2>
      <ul v-if="attention.length" class="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
        <li v-for="a in attention" :key="a.action" class="flex items-center gap-3 rounded-xl border border-line p-3">
          <span class="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full" :class="a.tone"><component :is="a.icon" class="h-5 w-5" aria-hidden="true" /></span>
          <p class="min-w-0 flex-1 text-sm font-semibold leading-snug">{{ a.text(a.n) }}</p>
          <RouterLink :to="a.to" class="btn btn-outline btn-sm shrink-0">{{ a.action }}</RouterLink>
        </li>
      </ul>
      <p v-else class="mt-2 text-sm text-muted">All caught up. Nothing is waiting for you.</p>
    </section>

    <!-- Money: four defined figures (A-3, 11.3) -->
    <section aria-label="Today's figures" class="mt-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
      <PvMoney tone="navy" label="Order value today" :value="rwf(k.orderValue)" :note="k.orderTrend" definition="All orders placed today that weren't cancelled. This is not money received." />
      <PvMoney label="Completed today" :value="rwf(k.completed)" note="Handed over to customers" definition="Orders handed over to customers today." />
      <PvMoney label="Cash received today" :value="rwf(k.cash)" :note="`Mobile money: ${rwf(k.momoSim)}`" simulated definition="Cash recorded at handover: the only confirmed money in this version. Mobile-money payments are simulated and are not counted here." />
      <PvMoney label="Rating" :value="`${k.rating} ★`" :note="`${k.reviews} public reviews`" definition="Average of public reviews. Reviews hidden by IsokoHub are not counted." />
    </section>

    <!-- Live queue -->
    <section v-if="can('orders.view', 'orders.manage')" class="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-line bg-card px-4 py-3" aria-label="Live queue">
      <span class="inline-flex items-center gap-2 text-sm font-bold text-[#193B50]"><span class="relative flex h-2.5 w-2.5"><span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#159B83] opacity-60" /><span class="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#159B83]" /></span> Live queue</span>
      <span v-for="[label, n, dot] in queue" :key="label" class="inline-flex items-center gap-1.5 text-sm"><span class="h-2.5 w-2.5 rounded-sm" :class="dot" aria-hidden="true" /> {{ label }} <strong class="num">{{ n }}</strong></span>
      <RouterLink :to="`${base}/orders`" class="ml-auto inline-flex min-h-11 items-center gap-1 text-sm font-bold text-[#0E7A67] hover:underline">Open board <ArrowRight class="h-4 w-4" /></RouterLink>
    </section>

    <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
      <!-- Chart: bars are buttons, so tap, hover and keyboard all show the value (B-20) -->
      <section class="min-w-0 rounded-2xl border border-line bg-card p-4 sm:p-5 lg:col-span-2" aria-labelledby="chart-h">
        <div class="flex items-baseline justify-between gap-2">
          <h2 id="chart-h" class="font-bold text-[#193B50]">Order value, last 14 days</h2>
          <p class="text-xs text-muted">thousand RWF</p>
        </div>
        <p class="mt-0.5 min-h-5 text-sm font-semibold text-ink-2" aria-live="polite">
          <template v-if="tip !== null">{{ days[tip] }} Dec: {{ rwf(biz.trend[tip] * 1000) }}</template>
          <template v-else>Tap or focus a bar to see its value.</template>
        </p>
        <div class="no-scrollbar mt-3 overflow-x-auto">
          <div class="flex h-44 min-w-[28rem] items-end gap-1.5">
            <button
              v-for="(v, i) in biz.trend"
              :key="i"
              class="group flex h-full flex-1 flex-col items-center justify-end gap-1 rounded-md focus-visible:outline-2"
              :aria-label="`${days[i]} December: ${rwf(v * 1000)}`"
              @mouseenter="tip = i"
              @focus="tip = i"
              @click="tip = i"
            >
              <span class="w-full rounded-t-md transition" :class="tip === i ? 'bg-[#F4A340]' : i === biz.trend.length - 1 ? 'bg-[#159B83]' : 'bg-[#193B50]/80 group-hover:bg-[#193B50]'" :style="{ height: `${(v / max) * 100}%` }" />
              <span class="num text-[0.65rem] text-muted">{{ days[i] }}</span>
            </button>
          </div>
        </div>
      </section>

      <section class="rounded-2xl border border-line bg-card p-4 sm:p-5" aria-labelledby="m30">
        <h2 id="m30" class="font-bold text-[#193B50]">Last 30 days</h2>
        <dl class="mt-3 divide-y divide-line text-sm">
          <div class="flex justify-between py-2"><dt>Order value</dt><dd class="num font-semibold">{{ rwf(k.orderValue * 21) }}</dd></div>
          <div class="flex justify-between py-2"><dt>Completed</dt><dd class="num font-semibold">{{ rwf(k.completed * 21) }}</dd></div>
          <div class="flex justify-between py-2"><dt>Cash received</dt><dd class="num font-semibold">{{ rwf(k.cash * 21) }}</dd></div>
          <div class="flex justify-between py-2"><dt>Mobile money <span class="text-warn">(simulated)</span></dt><dd class="num font-semibold">{{ rwf(k.momoSim * 21) }}</dd></div>
          <div class="flex justify-between py-2"><dt>Cancelled</dt><dd class="num font-semibold">{{ k.cancelled * 7 }} ({{ k.cancelRate }})</dd></div>
          <div class="flex justify-between py-2"><dt>Customers · repeat</dt><dd class="num font-semibold">{{ k.customers * 4 }} · {{ k.repeat }}</dd></div>
        </dl>
        <p class="mt-3 inline-flex items-center gap-1.5 rounded-full border border-dashed border-[#193B50]/40 px-2 py-0.5 text-xs font-semibold text-[#193B50]">Full report · Phase 2</p>
      </section>
    </div>

    <div class="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      <section class="rounded-2xl border border-line bg-card p-4 sm:p-5" aria-labelledby="top-h">
        <h2 id="top-h" class="font-bold text-[#193B50]">Top sellers · 30 days</h2>
        <ul class="mt-3 space-y-3">
          <li v-for="(it, i) in top" :key="it.id" class="flex items-center gap-3">
            <span class="num w-4 text-sm font-bold text-muted">{{ i + 1 }}</span>
            <PvThumb :name="it.name" :tone="it.tone" size="h-10 w-10" />
            <span class="min-w-0 flex-1"><span class="block truncate text-sm font-semibold">{{ it.name }}</span><span class="text-xs text-muted">{{ it.category }}</span></span>
            <span class="num text-sm font-bold">{{ it.sold30 }} sold</span>
          </li>
        </ul>
      </section>
      <section class="rounded-2xl border border-line bg-card p-4 sm:p-5" aria-labelledby="busy-h">
        <h2 id="busy-h" class="font-bold text-[#193B50]">Busy hours</h2>
        <p class="text-xs text-muted">Orders by the hour they were placed</p>
        <div class="mt-4 grid grid-cols-12 gap-1">
          <div v-for="(v, i) in biz.busy" :key="i" class="flex flex-col items-center gap-1">
            <span class="h-10 w-full rounded" :style="{ background: `rgba(21,155,131,${0.12 + v * 0.17})` }" :title="`${hours[i]}:00, level ${v} of 5`" />
            <span class="num text-[0.6rem] text-muted">{{ hours[i] }}</span>
          </div>
        </div>
        <p class="mt-3 text-sm">Busiest: <strong>{{ hours[biz.busy.indexOf(Math.max(...biz.busy))] }}:00</strong></p>
      </section>
      <section class="rounded-2xl border border-line bg-card p-4 sm:p-5 md:col-span-2 xl:col-span-1" aria-labelledby="rv-h">
        <div class="flex items-center justify-between"><h2 id="rv-h" class="font-bold text-[#193B50]">Latest reviews</h2><RouterLink :to="`${base}/reviews`" class="text-sm font-bold text-[#0E7A67] hover:underline">All reviews</RouterLink></div>
        <ul class="mt-3 space-y-3">
          <li v-for="r in biz.reviews.filter((x) => !x.hidden).slice(0, 3)" :key="r.id" class="rounded-xl bg-paper-2 p-3">
            <p class="text-sm"><span class="font-bold text-[#8A5A12]" :aria-label="`${r.stars} out of 5 stars`">{{ "★".repeat(r.stars) }}<span class="text-line-2">{{ "★".repeat(5 - r.stars) }}</span></span> · <strong>{{ r.name }}</strong> · <span class="text-muted">{{ r.when }}</span></p>
            <p class="mt-1 line-clamp-2 text-sm text-ink-2">{{ r.text }}</p>
          </li>
        </ul>
      </section>
    </div>
  </PvState>
</template>
