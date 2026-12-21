<script setup>
// Overview: real figures from /platform/overview. The server includes only the sections this
// account may see (owner: all, including administrators). Nothing here is sample data.
import { computed, ref, onMounted } from "vue";
import { useRoute } from "vue-router";
import platformApi from "../../lib/platformApi.js";
import { platformError } from "../../lib/platformActions.js";
import { usePlatformStore } from "../../stores/platform.js";
import { PERMISSION_LABELS } from "../../lib/platformPermissions.js";
import { num, stamp } from "../../lib/format.js";
import RecoveryCodesPanel from "../../components/platform/RecoveryCodesPanel.vue";
import DemoScopeNote from "../../components/platform/DemoScopeNote.vue";
import { useDemoScope } from "../../composables/useDemoScope.js";

const platform = usePlatformStore();
const route = useRoute();
const me = computed(() => platform.me);
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const fmt = (d) => (d ? stamp(d) : "—");
const usedRecovery = computed(() => (route.query.recovery != null ? Number(route.query.recovery) : null));
const data = ref(null);
const error = ref("");
const { demoParams } = useDemoScope();
async function load() {
  error.value = "";
  try {
    data.value = (await platformApi.get("/overview", { params: demoParams() })).data;
  } catch (e) {
    error.value = platformError(e);
  }
}
onMounted(load);
const tiles = computed(() => {
  const d = data.value;
  if (!d) return [];
  const t = [];
  if (d.customers) t.push({ label: "Customers", value: d.customers.total, sub: `${num(d.customers.new30d)} new in 30 days · ${num(d.customers.suspended)} suspended`, to: "people?tab=customers" });
  if (d.businesses) t.push({ label: "Businesses in the marketplace", value: d.businesses.visible, sub: `${num(d.businesses.pending)} waiting for review · ${num(d.businesses.legacyUnverified)} legacy, not verified`, to: "businesses", alert: d.businesses.pending > 0 });
  if (d.orders) t.push({ label: "Orders in progress", value: d.orders.inProgress, sub: `${num(d.orders.today)} today · ${num(d.orders.last30d)} in 30 days`, to: "orders" });
  if (d.payments) t.push({ label: "Recorded order value", value: `${num(d.payments.recordedOrderValue.value)} RWF`, sub: "As recorded on orders, not confirmed revenue", to: "orders" });
  if (d.support) t.push({ label: "Open support cases", value: d.support.open, sub: `${num(d.support.escalated)} escalated · ${num(d.support.disputes)} open disputes`, to: "support", alert: d.support.escalated > 0 });
  if (d.recruitment) t.push({ label: "Applications in progress", value: d.recruitment.applicationsInProgress, sub: `${num(d.recruitment.published)} published vacancies`, to: "recruitment" });
  if (d.admins) t.push({ label: "Administrators", value: d.admins.ACTIVE || 0, sub: `${num(d.admins.PENDING_ONBOARDING || 0)} onboarding · ${num(d.admins.SUSPENDED || 0)} suspended`, to: "people?tab=administrators", alert: (d.admins.PENDING_ONBOARDING || 0) > 0 });
  return t;
});
</script>

<template>
  <div v-if="me">
    <p class="eyebrow">{{ me.isOwner ? "Owner Control Room" : "Admin workspace" }}</p>
    <h1 class="display mt-1 text-3xl font-semibold">Welcome, {{ me.user.name.split(" ")[0] }}</h1>
    <p class="mt-2 max-w-2xl text-ink-2">{{ me.isOwner ? "Full authority over the IsokoHub platform. Every figure below comes from the live database." : "The sections in your menu follow your responsibilities. Every figure below comes from the live database." }}</p>

    <div v-if="usedRecovery !== null" class="mt-6 rounded-lg border border-[#F4A340]/60 bg-[#F4A340]/10 px-4 py-3 text-sm" role="status">
      You signed in with a recovery code. <strong class="font-semibold">{{ usedRecovery }} {{ usedRecovery === 1 ? "code is" : "codes are" }} left.</strong>
      This sign-in was recorded in the audit log. Create new recovery codes below once you have your authenticator again.
    </div>
    <div v-else-if="me.recoveryCodesLeft <= 3" class="mt-6 rounded-lg border border-[#F4A340]/60 bg-[#F4A340]/10 px-4 py-3 text-sm" role="status">
      Only {{ me.recoveryCodesLeft }} recovery {{ me.recoveryCodesLeft === 1 ? "code is" : "codes are" }} left. Create new ones below.
    </div>

    <p v-if="error" class="mt-6 text-sm text-danger">{{ error }}</p>
    <DemoScopeNote v-if="data" :demo="data.demo" class="mt-6" @change="load" />
    <div class="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <template v-if="!data && !error"><div v-for="i in 3" :key="i" class="skeleton h-28 rounded-xl" /></template>
      <RouterLink v-for="t in tiles" :key="t.label" :to="`${base}/${t.to}`" class="rounded-xl border bg-card p-5 transition-colors hover:border-[#159B83]/60" :class="t.alert ? 'border-[#F4A340]/70' : 'border-line'">
        <p class="text-xs font-semibold uppercase tracking-wider text-muted">{{ t.label }}</p>
        <p class="num mt-2 text-2xl font-semibold text-[#193B50] dark:text-white">{{ typeof t.value === "number" ? num(t.value) : t.value }}</p>
        <p class="mt-1 text-sm text-ink-2">{{ t.sub }}</p>
      </RouterLink>
      <p v-if="data && !tiles.length" class="text-sm text-ink-2">Your responsibilities don't include any overview figures.</p>
    </div>

    <div class="mt-8 grid gap-4 md:grid-cols-3">
      <section class="rounded-xl border border-line bg-card p-5">
        <p class="text-xs font-semibold uppercase tracking-wider text-muted">Your role</p>
        <p class="mt-2 text-lg font-semibold" :class="me.isOwner ? 'text-[#c27716]' : 'text-[#159B83]'">{{ me.isOwner ? "Platform Owner" : "Platform Admin" }}</p>
        <p class="mt-1 text-sm text-ink-2">{{ me.user.email }}</p>
      </section>
      <section class="rounded-xl border border-line bg-card p-5">
        <p class="text-xs font-semibold uppercase tracking-wider text-muted">Two-factor</p>
        <p class="mt-2 text-lg font-semibold text-[#159B83]">On</p>
        <p class="mt-1 text-sm text-ink-2">Since {{ fmt(me.twoFactorEnabledAt) }}<template v-if="me.securityKeys"> · {{ me.securityKeys }} security {{ me.securityKeys === 1 ? "key" : "keys" }}</template></p>
      </section>
      <section class="rounded-xl border border-line bg-card p-5">
        <p class="text-xs font-semibold uppercase tracking-wider text-muted">This session</p>
        <p class="mt-2 text-lg font-semibold">Verified {{ fmt(me.verifiedAt) }}</p>
        <p class="mt-1 text-sm text-ink-2">{{ me.recoveryCodesLeft }} recovery codes left</p>
      </section>
    </div>

    <RecoveryCodesPanel class="mt-6" :left="me.recoveryCodesLeft" :account="me.user.email" />

    <section v-if="!me.isOwner" class="mt-6 rounded-xl border border-line bg-card p-5">
      <h2 class="font-semibold">Your responsibilities</h2>
      <p v-if="me.responsibilities?.length" class="mt-2 flex flex-wrap gap-1.5"><span v-for="r in me.responsibilities" :key="r" class="rounded-full bg-[#159B83]/12 px-2.5 py-0.5 text-xs font-semibold text-[#0f7a67]">{{ r }}</span></p>
      <p v-else class="mt-2 text-sm text-ink-2">None assigned. The platform owner decides your responsibilities.</p>
      <h3 class="mt-5 text-sm font-semibold">What they let you do</h3>
      <ul v-if="me.permissions.length" class="mt-3 grid gap-2 sm:grid-cols-2">
        <li v-for="p in me.permissions" :key="p" class="flex gap-2 text-sm"><span class="text-[#159B83]" aria-hidden="true">✓</span>{{ PERMISSION_LABELS[p] || p }}</li>
      </ul>
      <p v-else class="mt-2 text-sm text-ink-2">No permissions have been assigned to you yet. Ask the platform owner.</p>
    </section>
  </div>
</template>
