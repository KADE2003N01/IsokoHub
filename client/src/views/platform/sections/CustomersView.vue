<script setup>
// Customers: search, status filter, profile, orders, audit history and the actions this
// account's permissions allow (the server checks each one again).
import BulkBar from "../../../components/platform/BulkBar.vue";
import BulkButton from "../../../components/platform/BulkButton.vue";
import SelectBox from "../../../components/platform/SelectBox.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import { runBulk, reportBulk, useSelection } from "../../../lib/bulkActions.js";
import { stamp } from "../../../lib/format.js";
import { ref, onMounted, watch, computed } from "vue";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { HINT, isSelf, guard } from "../../../lib/rowGuard.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Badge from "../../../components/platform/Badge.vue";
import DataTable from "../../../components/platform/DataTable.vue";
import PersonCell from "../../../components/platform/PersonCell.vue";
import { usePresence } from "../../../composables/usePresence.js";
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
const live = usePresence(() => list.items);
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

// Ticked rows: the same action for many customers (each still checked and audited separately).
const blockOf = (c) => (isSelf(platform, c.id) ? HINT.self : c.status === "DELETED" ? HINT.deleted : "");
const selectable = (c) => !blockOf(c);
const sel = useSelection(() => list.items, { selectable });
const bulkOn = computed(() => platform.isOwner || platform.can("customers.suspend"));
const toSuspend = computed(() => sel.items.filter((c) => !c.suspended));
const toReinstate = computed(() => sel.items.filter((c) => c.suspended));
async function bulk(kind) {
  const spec = {
    suspend: { items: toSuspend.value, title: `Suspend ${toSuspend.value.length} customers`, body: "They can't sign in or order until reinstated. Every session ends now. Their orders and history are kept.", danger: true, confirmLabel: "Suspend all", run: (c, vals) => platformApi.post(`/customers/${c.id}/suspend`, vals), verb: "Suspended" },
    reinstate: { items: toReinstate.value, title: `Reinstate ${toReinstate.value.length} customers`, body: "They can sign in and order again.", confirmLabel: "Reinstate all", run: (c, vals) => platformApi.post(`/customers/${c.id}/reinstate`, vals), verb: "Reinstated" },
    delete: { items: sel.items, title: `Delete ${sel.count} customer accounts`, body: "Deleting removes the account and everything that belongs to it: orders (as a customer and at their shop), reviews, support cases, their shop and listings, job applications and uploaded files. Other businesses' records of those orders go too. This can't be undone.", danger: true, confirmLabel: "Delete all", run: (c, vals) => platformApi.post(`/people/${c.id}/delete`, vals), verb: "Deleted" },
  }[kind];
  const res = await runBulk(spec);
  if (!res) return;
  reportBulk(toast, res, spec.verb);
  sel.clear();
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
    <BulkBar :count="sel.count" @clear="sel.clear()">
      <template v-if="platform.can('customers.suspend')">
        <BulkButton kind="suspend" :count="toSuspend.length" @click="bulk('suspend')" />
        <BulkButton kind="restore" label="Reinstate" :count="toReinstate.length" @click="bulk('reinstate')" />
      </template>
      <BulkButton v-if="platform.isOwner" kind="delete" :count="sel.count" @click="bulk('delete')" />
    </BulkBar>
    <DataTable :state="list" title="Customers" empty-text="No customers match.">
      <template #filters>
        <select v-model="status" class="field w-auto" aria-label="Status filter">
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="unverified">Email not confirmed</option>
          <option value="deleted">Deleted accounts</option>
        </select>
      </template>
        <table class="w-full min-w-[1040px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr><th v-if="bulkOn" class="dt-sel px-1 py-1"><SelectBox :checked="sel.allOnPage" :indeterminate="sel.someOnPage" label="Select everyone on this page" @toggle="sel.togglePage()" /></th><th class="whitespace-nowrap px-4 py-2.5">Name</th><th class="whitespace-nowrap px-4 py-2.5">Account ID</th><th class="whitespace-nowrap px-4 py-2.5">Email</th><th class="whitespace-nowrap px-4 py-2.5">Phone</th><th class="whitespace-nowrap px-4 py-2.5">Status</th><th class="whitespace-nowrap px-4 py-2.5">Orders</th><th class="whitespace-nowrap px-4 py-2.5">Joined</th><th class="whitespace-nowrap px-4 py-2.5 text-right">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="c in list.items" :key="c.id" class="border-b border-line last:border-0 hover:bg-paper-2/40" :class="sel.has(c) && 'bg-[#159B83]/5'">
              <td v-if="bulkOn" class="dt-sel px-1 py-1"><SelectBox :disabled="!selectable(c)" :hint="blockOf(c)" :checked="sel.has(c)" :label="`Select ${c.name}`" @toggle="sel.toggle(c)" /></td>
              <td class="px-4 py-3"><PersonCell :name="c.name" :avatar-url="c.avatarUrl" :status="live.status(c.id)" :now="live.now.value" /></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold">{{ c.userRef }}</td>
              <td class="px-4 py-3 text-ink-2"><span class="whitespace-nowrap">{{ c.email }}</span></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ c.phone || "—" }}</td>
              <td class="px-4 py-3"><Badge :value="c.status" /></td>
              <td class="px-4 py-3 num">{{ c.orders }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ stamp(c.createdAt) }}</td>
              <td class="px-4 py-3">
                <RowActions :label="c.name" :actions="[
                  { kind: 'details', primary: true, to: `${base}/customers/${c.id}` },
                  { kind: 'suspend', primary: true, show: !c.suspended, ...guard(platform, blockOf(c), 'customers.suspend'), run: () => act(c, 'suspend') },
                  { kind: 'restore', label: 'Reinstate', primary: true, show: !!c.suspended, ...guard(platform, blockOf(c), 'customers.suspend'), run: () => act(c, 'reinstate') },
                  { kind: 'delete', ...guard(platform, isSelf(platform, c.id) ? HINT.self : '', 'owner'), run: () => remove(c) },
                ]" />
              </td>
            </tr>
          </tbody>
        </table>
    </DataTable>

  </div>
</template>
