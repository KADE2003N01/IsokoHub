<script setup>
// Full-page customer record: profile, account and security state (yes/no only, never secrets),
// orders, support cases and the audit history, plus the actions this account's permissions
// allow. The server re-checks every action, which needs a reason and a fresh two-factor check.
import { ref, computed, watch } from "vue";
import { useRoute } from "vue-router";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { rwf, when, initials } from "../../../lib/format.js";
import { assetUrl } from "../../../lib/urls.js";
import Badge from "../../../components/platform/Badge.vue";
import Facts from "../../../components/platform/Facts.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Pager from "../../../components/platform/Pager.vue";

const route = useRoute();
const platform = usePlatformStore();
const toast = useToast();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));

const c = ref(null);
const loading = ref(true);
const error = ref("");
const tab = ref("overview");
const audit = ref(null);
const auditError = ref("");
const orders = usePlatformList(() => `/customers/${route.params.id}/orders`);

async function load() {
  loading.value = true;
  error.value = "";
  try {
    c.value = (await platformApi.get(`/customers/${route.params.id}`)).data.customer;
    document.title = `${c.value.name} · Customer #${c.value.id} · IsokoHub`;
  } catch (e) {
    error.value = platformError(e);
  } finally {
    loading.value = false;
  }
}
watch(() => route.params.id, () => ((audit.value = null), (orders.items = []), (tab.value = "overview"), load()), { immediate: true });
watch(tab, async (v) => {
  if (!c.value) return;
  if (v === "orders" && !orders.items.length) orders.load(1);
  if (v === "history" && !audit.value) {
    auditError.value = "";
    try {
      audit.value = (await platformApi.get(`/customers/${c.value.id}/audit`)).data;
    } catch (e) {
      auditError.value = platformError(e);
    }
  }
});

const tabs = computed(() => [
  { key: "overview", label: "Overview" },
  { key: "orders", label: "Orders", count: c.value?.orders },
  { key: "support", label: "Support cases", count: c.value?.supportCases },
  { key: "history", label: "History" },
]);

async function act(kind) {
  const v = c.value;
  const spec = {
    suspend: { title: `Suspend ${v.name}`, body: "They can't sign in or order until reinstated. Every session ends now. Their orders, payments and history are kept.", danger: true, confirmLabel: "Suspend", path: "suspend" },
    reinstate: { title: `Reinstate ${v.name}`, body: "They can sign in and order again.", confirmLabel: "Reinstate", path: "reinstate" },
    sessions: { title: `End ${v.name}'s sessions`, body: "Every signed-in device is signed out. The account stays active.", confirmLabel: "End sessions", path: "sessions/end" },
    reset: { title: `Send ${v.name} a password reset`, body: "A reset code goes to the customer's own email address. You never see it.", confirmLabel: "Send reset email", path: "password-reset" },
  }[kind];
  const res = await runAction({ ...spec, request: (vals) => platformApi.post(`/customers/${v.id}/${spec.path}`, vals) });
  if (!res) return;
  toast.success(res.message || "Done.");
  audit.value = null;
  await load();
}
</script>

<template>
  <div>
    <RouterLink :to="`${base}/customers`" class="link text-sm">← Customers</RouterLink>

    <LoadState :loading="loading" :error="error" :empty="!c" empty-text="Customer not found." @retry="load">
      <template v-if="c">
        <header class="mt-4 rounded-2xl border border-line bg-card p-5 sm:p-6">
          <div class="flex flex-wrap items-center gap-4">
            <div class="h-16 w-16 shrink-0 overflow-hidden rounded-full bg-[#193B50] text-white">
              <img v-if="c.avatarUrl" :src="assetUrl(c.avatarUrl)" alt="" class="h-full w-full object-cover" />
              <span v-else class="flex h-full w-full items-center justify-center text-lg font-semibold">{{ initials(c.name) }}</span>
            </div>
            <div class="min-w-0 flex-1">
              <p class="font-mono text-xs font-semibold text-[#159B83]">Customer #{{ c.id }}<template v-if="c.userRef"> · User Reference: {{ c.userRef }}</template></p>
              <h1 class="display text-2xl font-semibold">{{ c.name }}</h1>
              <p class="text-sm text-ink-2">{{ c.email }} · joined {{ new Date(c.createdAt).toLocaleDateString() }}</p>
              <div class="mt-2 flex flex-wrap gap-1.5"><Badge :value="c.status" /><Badge v-if="c.candidate" tone="info">Also a job candidate</Badge></div>
            </div>
          </div>
          <div class="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
            <button v-if="platform.can('customers.suspend') && !c.suspended" class="btn btn-sm btn-danger" @click="act('suspend')">Suspend account</button>
            <button v-if="platform.can('customers.suspend') && c.suspended" class="btn btn-sm btn-outline" @click="act('reinstate')">Reinstate account</button>
            <button v-if="platform.can('customers.sessions')" class="btn btn-sm btn-outline" @click="act('sessions')">End sessions</button>
            <button v-if="platform.can('customers.password_reset') && !c.suspended && c.emailVerified" class="btn btn-sm btn-outline" @click="act('reset')">Send password reset</button>
          </div>
        </header>

        <div class="mt-6"><Tabs v-model="tab" :tabs="tabs" /></div>

        <section v-if="tab === 'overview'" class="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <div class="rounded-xl border border-line bg-card p-5">
            <Facts
              :rows="[
                ['Customer ID', `#${c.id}`], ['User Reference', c.userRef], ['Name', c.name], ['Email', c.email], ['Phone', c.phone], ['Address', c.address],
                ['Registered', when(c.createdAt)], ['Status', c.status.toLowerCase()], ['Suspension reason', c.suspendedReason],
                ['Completed order value', rwf(c.completedOrderValue)], ['Reviews written', c.reviews], ['Saved shops', c.favorites],
                ['Job applications', c.candidate ? c.candidate.applications : 'None'],
              ]"
            />
          </div>
          <div class="space-y-4">
            <div class="rounded-xl border border-line bg-card p-5 text-sm">
              <p class="text-xs font-semibold uppercase tracking-wide text-muted">Sign-in &amp; security</p>
              <ul class="mt-3 space-y-2">
                <li class="flex justify-between gap-3"><span>Email confirmed</span><Badge :value="String(c.emailVerified)">{{ c.emailVerified ? "Yes" : "No" }}</Badge></li>
                <li class="flex justify-between gap-3"><span>Password set</span><Badge :value="String(c.security.hasPassword)">{{ c.security.hasPassword ? "Yes" : "No" }}</Badge></li>
                <li class="flex justify-between gap-3"><span>Google sign-in linked</span><Badge :value="String(c.googleLinked)">{{ c.googleLinked ? "Yes" : "No" }}</Badge></li>
                <li class="flex justify-between gap-3"><span>Two-factor</span><Badge :value="String(c.security.twoFactor)">{{ c.security.twoFactor ? "On" : "Off" }}</Badge></li>
                <li class="flex justify-between gap-3"><span>Email change waiting for confirmation</span><Badge :tone="c.security.emailChangePending ? 'warn' : 'muted'">{{ c.security.emailChangePending ? "Yes" : "No" }}</Badge></li>
              </ul>
              <p class="mt-3 text-xs text-muted">Passwords, codes and tokens are never shown here.</p>
            </div>
            <div class="rounded-xl border border-line bg-card p-5 text-sm">
              <p class="text-xs font-semibold uppercase tracking-wide text-muted">Orders by status</p>
              <div class="mt-3 flex flex-wrap gap-2">
                <span v-for="(n, s) in c.ordersByStatus" :key="s" class="rounded-full bg-paper-2 px-3 py-1"><Badge :value="s" /> {{ n }}</span>
                <span v-if="!Object.keys(c.ordersByStatus).length" class="text-muted">No orders yet.</span>
              </div>
            </div>
          </div>
        </section>

        <section v-else-if="tab === 'orders'">
          <LoadState :loading="orders.loading" :error="orders.error" :empty="!orders.items.length" empty-text="This customer hasn't ordered anything." @retry="orders.load()">
            <div class="overflow-x-auto rounded-xl border border-line bg-card">
              <table class="w-full min-w-[720px] text-left text-sm">
                <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted"><tr><th class="px-4 py-2.5">Order</th><th class="px-4 py-2.5">Business</th><th class="px-4 py-2.5">Items</th><th class="px-4 py-2.5">Status</th><th class="px-4 py-2.5">Payment</th><th class="px-4 py-2.5">Total</th><th class="px-4 py-2.5">Placed</th></tr></thead>
                <tbody>
                  <tr v-for="o in orders.items" :key="o.id" class="border-b border-line last:border-0">
                    <td class="px-4 py-3 font-mono text-xs">{{ o.code }}</td>
                    <td class="px-4 py-3">
                      <RouterLink v-if="o.vendor && platform.can('businesses.view')" :to="`${base}/businesses/${o.vendor.id}`" class="link">{{ o.vendor.shop_name }}</RouterLink>
                      <span v-else>{{ o.vendor?.shop_name || "—" }}</span>
                    </td>
                    <td class="num px-4 py-3">{{ o._count.items }}</td>
                    <td class="px-4 py-3"><Badge :value="o.status" /><p v-if="o.cancel_reason" class="mt-1 text-xs text-muted">{{ o.cancel_reason }}</p></td>
                    <td class="px-4 py-3"><Badge :value="o.payment_status" /> <span class="text-xs text-muted">{{ o.payment_method }}</span></td>
                    <td class="num px-4 py-3">{{ rwf(o.total_amount) }}</td>
                    <td class="px-4 py-3 text-ink-2">{{ when(o.created_at) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <Pager :page="orders.page" :pages="orders.pages" :total="orders.total" @go="orders.load" />
          </LoadState>
        </section>

        <section v-else-if="tab === 'support'" class="rounded-xl border border-line bg-card p-5">
          <p v-if="c.supportCaseList === null" class="text-sm text-muted">This customer opened {{ c.supportCases }} support case(s). Your responsibilities don't include reading support cases.</p>
          <p v-else-if="!c.supportCaseList.length" class="text-sm text-muted">No support cases.</p>
          <ul v-else class="divide-y divide-line text-sm">
            <li v-for="s in c.supportCaseList" :key="s.id" class="flex items-start justify-between gap-3 py-2.5">
              <span class="min-w-0"><span class="font-mono text-xs">{{ s.reference }}</span> · <span class="font-medium">{{ s.subject }}</span><span class="block text-xs text-muted">{{ s.category.replace(/_/g, " ") }} · {{ when(s.created_at) }}<template v-if="s.resolved_at"> · resolved {{ when(s.resolved_at) }}</template></span></span>
              <Badge :value="s.status" />
            </li>
          </ul>
        </section>

        <section v-else>
          <p v-if="auditError" class="text-sm text-danger">{{ auditError }}</p>
          <p v-else-if="!audit" class="text-sm text-muted">Loading…</p>
          <ul v-else class="space-y-2 text-sm">
            <li v-for="a in audit.items" :key="a.id" class="rounded-lg border border-line bg-card px-3 py-2">
              <p class="font-medium">{{ a.action }}</p>
              <p class="text-xs text-muted">{{ when(a.at) }} · {{ a.actorLabel || a.actorRole }}<template v-if="a.reason"> · “{{ a.reason }}”</template></p>
            </li>
            <li v-if="!audit.items.length" class="text-muted">No recorded history.</li>
          </ul>
        </section>
      </template>
    </LoadState>
  </div>
</template>
