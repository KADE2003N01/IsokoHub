<script setup>
import { ref, computed, onMounted } from "vue";
import { useLive } from "../../composables/useLive.js";
import api, { errMsg } from "../../composables/useApi.js";
import { rwf, when, appt, PAYMENT, scheduleState } from "../../lib/format.js";
import StatusPill from "../../components/ui/StatusPill.vue";
import FoodImage from "../../components/ui/FoodImage.vue";
import { exampleItemPhoto, exampleShopPhoto } from "../../lib/marketplace.js";
import EmptyState from "../../components/ui/EmptyState.vue";

const orders = ref([]);
const loading = ref(true);
const error = ref("");
const tab = ref("active");

const ACTIVE = ["SUBMITTED", "ACCEPTED", "PREPARING", "READY"];
const active = computed(() => orders.value.filter((o) => ACTIVE.includes(o.status)));
const past = computed(() => orders.value.filter((o) => !ACTIVE.includes(o.status)));
const list = computed(() => (tab.value === "active" ? active.value : past.value));
const toReview = computed(() => past.value.filter((o) => o.status === "COMPLETED" && !o.review).length);
const spent = computed(() => past.value.filter((o) => o.status === "COMPLETED").reduce((s, o) => s + o.total_amount, 0));

useLive(["order.updated"], async () => {
  try {
    orders.value = (await api.get("/orders")).data;
  } catch {
    /* keep showing what we have */
  }
});

onMounted(async () => {
  try {
    orders.value = (await api.get("/orders")).data;
    if (!active.value.length) tab.value = "past";
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="mx-auto max-w-5xl px-4 py-10 sm:px-6">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <h1 class="display text-[2.2rem] font-semibold">Your orders</h1>
      <div class="flex flex-wrap items-center gap-3">
        <p v-if="past.length" class="num text-sm text-muted">{{ past.length }} past orders · {{ rwf(spent) }} spent</p>
        <RouterLink to="/orders/statement" class="btn btn-outline btn-sm" data-test="statement-link">Purchase statement</RouterLink>
      </div>
    </div>

    <div class="mt-6 flex gap-6 border-b border-line">
      <button v-for="t in [['active', 'In progress', active.length], ['past', 'Past', past.length]]" :key="t[0]" class="relative pb-3 text-sm font-semibold" :class="tab === t[0] ? 'text-ink' : 'text-muted hover:text-ink'" @click="tab = t[0]">
        {{ t[1] }} <span class="num font-normal text-muted">{{ t[2] }}</span>
        <span v-if="tab === t[0]" class="absolute inset-x-0 -bottom-px h-0.5 bg-ink" />
      </button>
    </div>

    <p v-if="toReview && tab === 'past'" class="mt-5 rounded-md bg-honey-soft px-4 py-3 text-sm text-ink">
      {{ toReview }} order{{ toReview > 1 ? "s" : "" }} waiting for your rating. Reviews with photos help other customers choose.
    </p>

    <div v-if="loading" class="mt-6 space-y-3"><div v-for="i in 4" :key="i" class="skeleton h-24" /></div>
    <p v-else-if="error" class="mt-6 rounded-md bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>

    <ul v-else-if="list.length" class="mt-6 space-y-3">
      <li v-for="o in list" :key="o.id">
        <RouterLink :to="`/orders/${o.id}`" class="card flex gap-4 p-4 transition hover:shadow-[var(--shadow-pop)]">
          <FoodImage :src="o.items[0]?.menu_item.image_url || o.vendor.cover_url" :example="o.items[0]?.menu_item ? exampleItemPhoto(o.items[0].menu_item, o.vendor) : exampleShopPhoto(o.vendor)" compact-tag :alt="o.vendor.shop_name" class="h-20 w-20 shrink-0 text-xl" rounded="rounded-md" />
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="font-semibold">{{ o.vendor.shop_name }}</p>
              <StatusPill :status="o.status" />
            </div>
            <p class="mt-0.5 truncate text-sm text-ink-2">{{ o.items.map((i) => `${i.quantity}× ${i.menu_item.name}`).join(", ") }}</p>
            <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
              <span class="font-mono">{{ o.code }}</span>
              <span v-if="!ACTIVE.includes(o.status)">{{ when(o.created_at) }}</span>
              <span v-else-if="o.pickup_time">Pickup {{ when(o.pickup_time) }}</span>
              <span v-else-if="o.appointment_for" class="num">Agreed: {{ appt(o.appointment_for) }}</span>
              <span v-else class="font-semibold text-ink-2">{{ scheduleState(o, "customer")?.label }}</span>
              <span>{{ PAYMENT[o.payment_method] }}</span>
              <span class="num font-semibold text-ink">{{ rwf(o.total_amount) }}</span>
              <span v-if="o.status === 'COMPLETED' && !o.review" class="font-semibold text-chili">Rate this order →</span>
              <span v-else-if="o.review" class="text-honey">{{ "★".repeat(o.review.rating) }}</span>
            </div>
          </div>
        </RouterLink>
      </li>
    </ul>

    <EmptyState v-else class="mt-8" :title="tab === 'active' ? 'No active orders' : 'No past orders yet'" body="When you order, you'll be able to follow it here until it's ready to collect.">
      <RouterLink to="/" class="btn btn-primary">Browse shops</RouterLink>
    </EmptyState>
  </div>
</template>
