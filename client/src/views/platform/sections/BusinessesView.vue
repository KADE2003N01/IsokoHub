<script setup>
// Businesses & vendors: all businesses, the application queue (pending / rejected), a
// business profile with owner, staff, approval and verification state, and actions.
// Legacy shops (approved before the approval workflow) are labelled "Legacy, not verified".
import { stamp } from "../../../lib/format.js";
import { ref, onMounted, watch, computed } from "vue";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Badge from "../../../components/platform/Badge.vue";
import DataTable from "../../../components/platform/DataTable.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";

const platform = usePlatformStore();
const toast = useToast();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const view = ref("all");
const q = ref("");
const filter = ref("");
const path = () => (view.value === "all" || view.value === "accepted" ? "/businesses" : "/businesses/applications");
const list = usePlatformList(path, () => {
  if (view.value === "accepted") return { q: q.value.trim(), approval: "APPROVED" };
  if (view.value === "all") return { q: q.value.trim(), approval: ["PENDING", "APPROVED", "REJECTED"].includes(filter.value) ? filter.value : "", status: ["suspended", "legacy"].includes(filter.value) ? filter.value : "" };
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
      body: `This permanently blocks ${v.owner.name}'s sign-in and removes the shop from the marketplace. If the account has order or other history, IsokoHub erases personal details and retains the records for history and audit.`,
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

</script>

<template>
  <div>
    <PageHeader eyebrow="Marketplace partners" title="Businesses & vendors" description="Applications wait here for review. Approved businesses appear in the marketplace; suspended, pending or rejected ones never do." />
    <Tabs v-model="view" :tabs="[{ key: 'all', label: 'All businesses' }, { key: 'accepted', label: 'Accepted' }, { key: 'applications', label: 'Applications' }, { key: 'rejected', label: 'Rejected' }]" />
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
        </select>
      </template>
        <table class="w-full min-w-[1300px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr><th class="whitespace-nowrap px-4 py-2.5">Shop</th><th class="whitespace-nowrap px-4 py-2.5">Business ID</th><th class="whitespace-nowrap px-4 py-2.5">Owner</th><th class="whitespace-nowrap px-4 py-2.5">Account ID</th><th class="whitespace-nowrap px-4 py-2.5">Location</th><th class="whitespace-nowrap px-4 py-2.5">Approval</th><th class="whitespace-nowrap px-4 py-2.5">Verification</th><th class="whitespace-nowrap px-4 py-2.5">Visible</th><th class="whitespace-nowrap px-4 py-2.5">{{ view === "all" || view === "accepted" ? "Joined" : "Submitted" }}</th><th class="whitespace-nowrap px-4 py-2.5">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="v in list.items" :key="v.id" class="border-b border-line last:border-0 hover:bg-paper-2/40">
              <td class="px-4 py-3"><p class="min-w-[9rem] font-medium">{{ v.shopName }}</p></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs">{{ v.businessCode || "—" }}</td>
              <td class="px-4 py-3"><p class="min-w-[8rem]">{{ v.owner.name }}</p></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold">{{ v.owner.userRef || "—" }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ v.location || "—" }}</td>
              <td class="px-4 py-3"><Badge :value="v.approvalStatus" /></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ v.verification }}</td>
              <td class="px-4 py-3"><Badge :value="String(v.visible)">{{ v.visible ? "Yes" : "No" }}</Badge></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ stamp(view === "all" || view === "accepted" ? v.createdAt : v.submittedAt || v.createdAt) }}</td>
              <td class="px-4 py-3"><div class="acts"><RouterLink :to="`${base}/businesses/${v.id}`" class="act">Details</RouterLink><template v-if="view !== 'all'"><button v-if="platform.isOwner && !v.owner.deleted" class="act act-danger" @click="rowAction('delete', v)">Delete</button><button v-if="platform.can('businesses.suspend') && !v.owner.deleted && !v.owner.accountSuspended" class="act act-danger" @click="rowAction('suspend', v)">Suspend</button><button v-if="platform.can('businesses.suspend') && v.owner.accountSuspended && !v.owner.deleted" class="act" @click="rowAction('reinstateAccount', v)">Reinstate</button><template v-if="view === 'accepted' && platform.can('businesses.suspend')"><button v-if="!v.businessSuspended && !v.owner.deleted" class="act act-danger" @click="rowAction('remove', v)">Remove from marketplace</button><button v-else-if="v.businessSuspended && !v.owner.deleted && !v.owner.accountSuspended" class="act" @click="rowAction('restoreShop', v)">Restore marketplace</button></template></template></div></td>
            </tr>
          </tbody>
        </table>
    </DataTable>

  </div>
</template>
