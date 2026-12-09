<script setup>
// Customers: search, status filter, profile, orders, audit history and the actions this
// account's permissions allow (the server checks each one again).
import { ref, onMounted, watch } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { rwf, when } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Pager from "../../../components/platform/Pager.vue";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Drawer from "../../../components/platform/Drawer.vue";
import Facts from "../../../components/platform/Facts.vue";
import Tabs from "../../../components/platform/Tabs.vue";

const platform = usePlatformStore();
const toast = useToast();
const q = ref("");
const status = ref("");
const list = usePlatformList("/customers", () => ({ q: q.value.trim(), status: status.value }));
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => list.load(1), 300))));
watch(status, () => list.load(1));
onMounted(() => list.load(1));

const open = ref(null); // customer detail
const tab = ref("profile");
const orders = ref(null);
const audit = ref(null);
const detailError = ref("");
async function show(id) {
  detailError.value = "";
  tab.value = "profile";
  orders.value = audit.value = null;
  try {
    open.value = (await platformApi.get(`/customers/${id}`)).data.customer;
  } catch (e) {
    toast.error(platformError(e));
  }
}
watch(tab, async (v) => {
  if (!open.value) return;
  try {
    if (v === "orders" && !orders.value) orders.value = (await platformApi.get(`/customers/${open.value.id}/orders`)).data;
    if (v === "audit" && !audit.value) audit.value = (await platformApi.get(`/customers/${open.value.id}/audit`)).data;
  } catch (e) {
    detailError.value = platformError(e);
  }
});

async function act(kind) {
  const c = open.value;
  const spec = {
    suspend: { title: `Suspend ${c.name}`, body: "They can't sign in or order until reinstated. Every session ends now.", danger: true, confirmLabel: "Suspend", path: "suspend" },
    reinstate: { title: `Reinstate ${c.name}`, body: "They can sign in and order again.", confirmLabel: "Reinstate", path: "reinstate" },
    sessions: { title: `End ${c.name}'s sessions`, body: "Every signed-in device is signed out. The account stays active.", confirmLabel: "End sessions", path: "sessions/end" },
    reset: { title: `Send ${c.name} a password reset`, body: "A reset code goes to the customer's own email address. You never see it.", confirmLabel: "Send reset email", path: "password-reset" },
  }[kind];
  const res = await runAction({ ...spec, request: (v) => platformApi.post(`/customers/${c.id}/${spec.path}`, v) });
  if (!res) return;
  toast.success(res.message || "Done.");
  await show(c.id);
  list.load();
}
</script>

<template>
  <div>
    <PageHeader eyebrow="Accounts" title="Customers" description="Customer accounts on the marketplace. Emails and phone numbers are shown only to accounts allowed to see customers." />
    <div class="mb-4 flex flex-wrap gap-2">
      <input v-model="q" type="search" class="field max-w-sm" placeholder="Search name, email, phone or #id" aria-label="Search customers" />
      <select v-model="status" class="field w-auto" aria-label="Status filter">
        <option value="">All statuses</option>
        <option value="active">Active</option>
        <option value="suspended">Suspended</option>
        <option value="unverified">Email not confirmed</option>
      </select>
    </div>
    <LoadState :loading="list.loading" :error="list.error" :empty="!list.items.length" empty-text="No customers match." @retry="list.load()">
      <div class="overflow-x-auto rounded-xl border border-line bg-card">
        <table class="w-full min-w-[640px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr><th class="px-4 py-2.5">Customer</th><th class="px-4 py-2.5">Status</th><th class="px-4 py-2.5">Orders</th><th class="px-4 py-2.5">Joined</th><th /></tr>
          </thead>
          <tbody>
            <tr v-for="c in list.items" :key="c.id" class="border-b border-line last:border-0 hover:bg-paper-2/40">
              <td class="px-4 py-3"><p class="font-medium">{{ c.name }} <span class="text-xs text-muted">#{{ c.id }}</span></p><p class="text-xs text-muted">{{ c.email }}</p></td>
              <td class="px-4 py-3"><Badge :value="c.status" /></td>
              <td class="px-4 py-3 num">{{ c.orders }}</td>
              <td class="px-4 py-3 text-ink-2">{{ new Date(c.createdAt).toLocaleDateString() }}</td>
              <td class="px-4 py-3 text-right"><button class="btn btn-sm btn-outline" @click="show(c.id)">Open</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pager :page="list.page" :pages="list.pages" :total="list.total" @go="list.load" />
    </LoadState>

    <Drawer :open="!!open" :title="open?.name" @close="open = null">
      <template v-if="open">
        <div class="mb-4 flex flex-wrap items-center gap-2"><Badge :value="open.status" /><span class="text-sm text-muted">Customer #{{ open.id }}</span></div>
        <Tabs v-model="tab" :tabs="[{ key: 'profile', label: 'Profile' }, { key: 'orders', label: 'Orders', count: open.orders }, { key: 'audit', label: 'History' }]" />
        <p v-if="detailError" class="mb-3 text-sm text-danger">{{ detailError }}</p>
        <template v-if="tab === 'profile'">
          <Facts
            :rows="[
              ['Email', open.email], ['Phone', open.phone], ['Email confirmed', open.emailVerified ? 'Yes' : 'No'], ['Google linked', open.googleLinked ? 'Yes' : 'No'],
              ['Joined', when(open.createdAt)], ['Suspension reason', open.suspendedReason], ['Completed order value (as recorded)', rwf(open.completedOrderValue)],
              ['Reviews', open.reviews], ['Saved shops', open.favorites], ['Support cases', open.supportCases], ['Job applications', open.candidate ? open.candidate.applications : 0],
            ]"
          />
          <h3 class="mt-6 text-sm font-semibold">Orders by status</h3>
          <p class="mt-1 text-sm text-ink-2">
            <span v-for="(n, s) in open.ordersByStatus" :key="s" class="mr-3">{{ s.toLowerCase() }}: <strong class="num">{{ n }}</strong></span>
            <span v-if="!Object.keys(open.ordersByStatus).length">No orders.</span>
          </p>
        </template>
        <template v-else-if="tab === 'orders'">
          <p v-if="!orders" class="text-sm text-muted">Loading…</p>
          <ul v-else class="divide-y divide-line text-sm">
            <li v-for="o in orders.items" :key="o.id" class="flex flex-wrap justify-between gap-2 py-2.5">
              <span><strong class="num">{{ o.code }}</strong> · {{ o.vendor?.shop_name }}</span>
              <span class="flex items-center gap-2"><Badge :value="o.status" /> <span class="num">{{ rwf(o.total_amount) }}</span> <span class="text-muted">{{ when(o.created_at) }}</span></span>
            </li>
            <li v-if="!orders.items.length" class="py-4 text-muted">No orders.</li>
          </ul>
        </template>
        <template v-else>
          <p v-if="!audit" class="text-sm text-muted">Loading…</p>
          <ul v-else class="space-y-2 text-sm">
            <li v-for="a in audit.items" :key="a.id" class="rounded-lg border border-line px-3 py-2">
              <p class="font-medium">{{ a.action }}</p>
              <p class="text-xs text-muted">{{ when(a.at) }} · {{ a.actorLabel || a.actorRole }}<template v-if="a.reason"> · “{{ a.reason }}”</template></p>
            </li>
            <li v-if="!audit.items.length" class="text-muted">No recorded history.</li>
          </ul>
        </template>
      </template>
      <template #actions>
        <template v-if="open">
          <button v-if="platform.can('customers.suspend') && !open.suspended" class="btn btn-sm btn-danger" @click="act('suspend')">Suspend</button>
          <button v-if="platform.can('customers.suspend') && open.suspended" class="btn btn-sm btn-outline" @click="act('reinstate')">Reinstate</button>
          <button v-if="platform.can('customers.sessions')" class="btn btn-sm btn-outline" @click="act('sessions')">End sessions</button>
          <button v-if="platform.can('customers.password_reset') && !open.suspended && open.emailVerified" class="btn btn-sm btn-outline" @click="act('reset')">Send password reset</button>
        </template>
      </template>
    </Drawer>
  </div>
</template>
