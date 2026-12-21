<script setup>
// Businesses & vendors: all businesses, the application queue (pending / rejected), a
// business profile with owner, staff, approval and verification state, and actions.
// Legacy shops (approved before the approval workflow) are labelled "Legacy, not verified".
import { stamp } from "../../../lib/format.js";
import { ref, onMounted, watch, computed } from "vue";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { HINT, isSelf, guard } from "../../../lib/rowGuard.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Badge from "../../../components/platform/Badge.vue";
import DataTable from "../../../components/platform/DataTable.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";
import RowActions from "../../../components/platform/RowActions.vue";
import BulkBar from "../../../components/platform/BulkBar.vue";
import BulkButton from "../../../components/platform/BulkButton.vue";
import SelectBox from "../../../components/platform/SelectBox.vue";
import { runBulk, reportBulk, useSelection } from "../../../lib/bulkActions.js";

const platform = usePlatformStore();
const toast = useToast();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const view = ref("all");
const q = ref("");
const filter = ref("");
const path = () => (view.value === "all" || view.value === "accepted" ? "/businesses" : "/businesses/applications");
const list = usePlatformList(path, () => {
  if (view.value === "accepted") return { q: q.value.trim(), approval: "APPROVED" };
  if (view.value === "all") return { q: q.value.trim(), approval: ["PENDING", "APPROVED", "REJECTED"].includes(filter.value) ? filter.value : "", status: ["suspended", "legacy"].includes(filter.value) ? filter.value : "", demo: { genuine: "exclude", demo: "only" }[filter.value] || "" };
  return { q: q.value.trim(), status: view.value === "rejected" ? "REJECTED" : "" };
});
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => list.load(1), 300))));
watch([view, filter], () => list.load(1));
onMounted(() => list.load(1));

async function rowAction(kind, v) {
  const specs = {
    delete: {
      title: `Delete ${v.owner.name}'s account`, confirmLabel: "Delete account", danger: true,
      body: `Deleting ${v.owner.name}'s account removes the account and everything that belongs to it: orders (as a customer and at their shop), reviews, support cases, their shop and listings, job applications and uploaded files. Other businesses' records of those orders go too. This can't be undone.`,
      request: (values) => platformApi.post(`/people/${v.owner.id}/delete`, values),
    },
    suspend: {
      title: `Suspend ${v.owner.name}'s account`, confirmLabel: "Suspend account", danger: true,
      body: "The vendor loses account access and the shop is hidden while the account is suspended. The shop and its records are retained.",
      request: (values) => platformApi.post(`/businesses/${v.id}/account/suspend`, values),
    },
    reinstateAccount: {
      title: `Reinstate ${v.owner.name}'s account`, confirmLabel: "Reinstate account",
      body: "The vendor can sign in again. The shop's own approval and suspension state still apply.",
      request: (values) => platformApi.post(`/businesses/${v.id}/account/reinstate`, values),
    },
    remove: {
      title: `Remove ${v.shopName} from the marketplace`, confirmLabel: "Remove shop", danger: true,
      body: "The shop will no longer appear to customers or accept new orders. The vendor account and business history remain; the owner can still sign in.",
      request: (values) => platformApi.post(`/businesses/${v.id}/suspend`, values),
    },
    restoreShop: {
      title: `Restore ${v.shopName} to the marketplace`, confirmLabel: "Restore shop",
      body: "The shop can appear in the marketplace again if it remains approved and its owner account is active.",
      request: (values) => platformApi.post(`/businesses/${v.id}/reinstate`, values),
    },
  };
  const result = await runAction(specs[kind]);
  if (!result) return;
  toast.success(result.message || "Done.");
  await list.load();
}

// Ticked rows: suspend or reinstate many owners' accounts at once (each checked and audited
// separately by the server). Approval decisions stay one business at a time.
const blockOf = (v) => (isSelf(platform, v.owner.id) ? HINT.self : v.owner.deleted ? HINT.deleted : "");
const selectable = (v) => !blockOf(v);
const sel = useSelection(() => list.items, { selectable });
const bulkOn = computed(() => platform.can("businesses.suspend"));
watch(view, () => sel.clear());
const toSuspend = computed(() => sel.items.filter((v) => !v.owner.accountSuspended));
const toReinstate = computed(() => sel.items.filter((v) => v.owner.accountSuspended));
const ownerName = (v) => `${v.owner.name} (${v.shopName})`;
async function bulk(kind) {
  const spec = {
    suspend: { items: toSuspend.value, title: `Suspend ${toSuspend.value.length} vendor accounts`, confirmLabel: "Suspend all", danger: true, body: "Each vendor loses account access and their shop is hidden while the account is suspended. Shops and records are retained.", run: (v, values) => platformApi.post(`/businesses/${v.id}/account/suspend`, values), verb: "Suspended" },
    reinstate: { items: toReinstate.value, title: `Reinstate ${toReinstate.value.length} vendor accounts`, confirmLabel: "Reinstate all", body: "Each vendor can sign in again. Each shop's own approval and suspension state still apply.", run: (v, values) => platformApi.post(`/businesses/${v.id}/account/reinstate`, values), verb: "Reinstated" },
  }[kind];
  const res = await runBulk({ ...spec, name: ownerName });
  if (!res) return;
  reportBulk(toast, res, spec.verb, ownerName);
  sel.clear();
  await list.load();
}
</script>

<template>
  <div>
    <PageHeader eyebrow="Marketplace partners" title="Businesses & vendors" description="Applications wait here for review. Approved businesses appear in the marketplace; suspended, pending or rejected ones never do." />
    <Tabs v-model="view" :tabs="[{ key: 'all', label: 'All businesses' }, { key: 'accepted', label: 'Accepted' }, { key: 'applications', label: 'Applications' }, { key: 'rejected', label: 'Rejected' }]" />
    <BulkBar :count="sel.count" @clear="sel.clear()">
      <BulkButton kind="suspend" label="Suspend account" :count="toSuspend.length" @click="bulk('suspend')" />
      <BulkButton kind="restore" label="Reinstate account" :count="toReinstate.length" @click="bulk('reinstate')" />
    </BulkBar>
    <DataTable :state="list" title="Businesses &amp; vendors" :empty-text="view === 'applications' ? 'No applications waiting.' : view === 'accepted' ? 'No accepted businesses match.' : 'No businesses match.'">
      <template #filters>
        <input v-model="q" type="search" class="field max-w-sm" placeholder="Search shop, owner, location, SHOP-000123 or owner Account ID" aria-label="Search businesses" />
        <select v-if="view === 'all'" v-model="filter" class="field w-auto" aria-label="Filter">
          <option value="">All</option>
          <option value="APPROVED">Approved</option>
          <option value="PENDING">Pending</option>
          <option value="REJECTED">Rejected</option>
          <option value="suspended">Suspended</option>
          <option value="legacy">Legacy, not verified</option>
          <option value="genuine">Genuine businesses only</option>
          <option value="demo">IsokoHub demo shops only</option>
        </select>
      </template>
        <table class="w-full min-w-[1300px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr><th v-if="bulkOn" class="dt-sel px-1 py-1"><SelectBox :checked="sel.allOnPage" :indeterminate="sel.someOnPage" label="Select every business on this page" @toggle="sel.togglePage()" /></th><th class="whitespace-nowrap px-4 py-2.5">Shop</th><th class="whitespace-nowrap px-4 py-2.5">Business ID</th><th class="whitespace-nowrap px-4 py-2.5">Owner</th><th class="whitespace-nowrap px-4 py-2.5">Account ID</th><th class="whitespace-nowrap px-4 py-2.5">Location</th><th class="whitespace-nowrap px-4 py-2.5">Approval</th><th class="whitespace-nowrap px-4 py-2.5">Verification</th><th class="whitespace-nowrap px-4 py-2.5">Visible</th><th class="whitespace-nowrap px-4 py-2.5">{{ view === "all" || view === "accepted" ? "Joined" : "Submitted" }}</th><th class="whitespace-nowrap px-4 py-2.5">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="v in list.items" :key="v.id" class="border-b border-line last:border-0 hover:bg-paper-2/40" :class="sel.has(v) && 'bg-[#159B83]/5'">
              <td v-if="bulkOn" class="dt-sel px-1 py-1"><SelectBox :disabled="!selectable(v)" :hint="blockOf(v)" :checked="sel.has(v)" :label="`Select ${v.shopName}`" @toggle="sel.toggle(v)" /></td>
              <td class="px-4 py-3"><p class="min-w-[9rem] font-medium">{{ v.shopName }}<span v-if="v.demo" class="tag ml-1.5 border border-warn bg-warn-soft text-warn" title="IsokoHub demo shop: not a real business">Demo</span></p></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs">{{ v.businessCode || "—" }}</td>
              <td class="px-4 py-3"><p class="min-w-[8rem]">{{ v.owner.name }}</p></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold">{{ v.owner.userRef || "—" }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ v.location || "—" }}</td>
              <td class="px-4 py-3"><Badge :value="v.approvalStatus" /></td>
              <td class="whitespace-nowrap px-4 py-3" :class="v.demo ? 'text-warn' : 'text-ink-2'">{{ v.verification }}</td>
              <td class="px-4 py-3"><Badge :value="String(v.visible)">{{ v.visible ? "Yes" : "No" }}</Badge></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ stamp(view === "all" || view === "accepted" ? v.createdAt : v.submittedAt || v.createdAt) }}</td>
              <td class="px-4 py-3"><RowActions :label="v.shopName" :actions="[
                { kind: 'details', primary: true, to: `${base}/businesses/${v.id}` },
                { kind: 'suspend', label: 'Suspend account', primary: true, show: view !== 'all' && !v.owner.accountSuspended, ...guard(platform, blockOf(v), 'businesses.suspend'), run: () => rowAction('suspend', v) },
                { kind: 'restore', label: 'Reinstate account', primary: true, show: view !== 'all' && !!v.owner.accountSuspended, ...guard(platform, blockOf(v), 'businesses.suspend'), run: () => rowAction('reinstateAccount', v) },
                { kind: 'removeItem', label: 'Remove from marketplace', show: view === 'accepted' && !v.businessSuspended, ...guard(platform, blockOf(v), 'businesses.suspend'), run: () => rowAction('remove', v) },
                { kind: 'restoreItem', label: 'Restore to marketplace', show: view === 'accepted' && !!v.businessSuspended, ...guard(platform, blockOf(v) || (v.owner.accountSuspended ? 'Reinstate the owner account first' : ''), 'businesses.suspend'), run: () => rowAction('restoreShop', v) },
                { kind: 'delete', label: 'Delete account', show: view !== 'all', ...guard(platform, blockOf(v), 'owner'), run: () => rowAction('delete', v) },
              ]" /></td>
            </tr>
          </tbody>
        </table>
    </DataTable>

  </div>
</template>
