<script setup>
// Customers: search, status filter, profile, orders, audit history and the actions this
// account's permissions allow (the server checks each one again).
import { stamp } from "../../../lib/format.js";
import { ref, onMounted, watch, computed } from "vue";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Badge from "../../../components/platform/Badge.vue";
import DataTable from "../../../components/platform/DataTable.vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";
import { deleteAccount } from "../../../lib/deleteAccount.js";
import { Search, X } from "lucide-vue-next";

/** `embedded`: shown as a tab inside People (no page header of its own). */
defineProps({ embedded: { type: Boolean, default: false } });
const toast = useToast();

const platform = usePlatformStore();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const q = ref("");
const status = ref("");
const list = usePlatformList("/customers", () => ({ q: q.value.trim(), status: status.value }));
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => list.load(1), 300))));
watch(status, () => list.load(1));
onMounted(() => list.load(1));

async function remove(c) {
  const res = await deleteAccount(c);
  if (!res) return;
  toast.success(res.message || "Deleted.");
  await list.load(list.page);
}

async function act(c, kind) {
  const spec = {
    suspend: { title: `Suspend ${c.name}`, body: "They can't sign in or order until reinstated. Every session ends now. Their orders and history are kept.", danger: true, confirmLabel: "Suspend", path: "suspend" },
    reinstate: { title: `Reinstate ${c.name}`, body: "They can sign in and order again.", confirmLabel: "Reinstate", path: "reinstate" },
  }[kind];
  const res = await runAction({ ...spec, request: (vals) => platformApi.post(`/customers/${c.id}/${spec.path}`, vals) });
  if (!res) return;
  toast.success(res.message || "Done.");
  await list.load(list.page);
}

</script>

<template>
  <div>
    <PageHeader v-if="!embedded" eyebrow="Accounts" title="Customers" description="Customer accounts on the marketplace. Emails and phone numbers are shown only to accounts allowed to see customers." />
    <div class="mb-4">
      <label class="relative block w-full max-w-xl">
        <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" />
        <input v-model="q" type="search" class="field h-11 w-full pl-10 pr-10" placeholder="Search customers by name, email, phone or Account ID" aria-label="Search customers" />
        <button v-if="q" type="button" class="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-muted hover:bg-paper-2 hover:text-ink" aria-label="Clear customer search" @click="q = ''">
          <X class="h-4 w-4" aria-hidden="true" />
        </button>
      </label>
    </div>
    <DataTable :state="list" title="Customers" empty-text="No customers match.">
      <template #filters>
        <select v-model="status" class="field w-auto" aria-label="Status filter">
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="unverified">Email not confirmed</option>
        </select>
      </template>
        <table class="w-full min-w-[1040px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr><th class="whitespace-nowrap px-4 py-2.5">Name</th><th class="whitespace-nowrap px-4 py-2.5">Account ID</th><th class="whitespace-nowrap px-4 py-2.5">Email</th><th class="whitespace-nowrap px-4 py-2.5">Phone</th><th class="whitespace-nowrap px-4 py-2.5">Status</th><th class="whitespace-nowrap px-4 py-2.5">Orders</th><th class="whitespace-nowrap px-4 py-2.5">Joined</th><th class="whitespace-nowrap px-4 py-2.5 text-right">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="c in list.items" :key="c.id" class="border-b border-line last:border-0 hover:bg-paper-2/40">
              <td class="px-4 py-3"><p class="min-w-[9rem] font-medium">{{ c.name }}</p></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold">{{ c.userRef }}</td>
              <td class="px-4 py-3 text-ink-2"><span class="whitespace-nowrap">{{ c.email }}</span></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ c.phone || "—" }}</td>
              <td class="px-4 py-3"><Badge :value="c.status" /></td>
              <td class="px-4 py-3 num">{{ c.orders }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ stamp(c.createdAt) }}</td>
              <td class="px-4 py-3">
                <div class="acts">
                  <RouterLink :to="`${base}/customers/${c.id}`" class="act">Details</RouterLink>
                  <template v-if="platform.can('customers.suspend') && c.status !== 'DELETED'">
                    <button v-if="!c.suspended" class="act act-danger" @click="act(c, 'suspend')">Suspend</button>
                    <button v-else class="act act-muted" @click="act(c, 'reinstate')">Reinstate</button>
                  </template>
                  <button v-if="platform.isOwner && c.status !== 'DELETED'" class="act act-danger" @click="remove(c)">Delete</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
    </DataTable>

  </div>
</template>
