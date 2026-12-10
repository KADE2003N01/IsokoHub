<script setup>
// Businesses & vendors: all businesses, the application queue (pending / rejected), a
// business profile with owner, staff, approval and verification state, and actions.
// Legacy shops (approved before the approval workflow) are labelled "Legacy, not verified".
import { ref, onMounted, watch, computed } from "vue";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Pager from "../../../components/platform/Pager.vue";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Tabs from "../../../components/platform/Tabs.vue";

const platform = usePlatformStore();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const view = ref("applications");
const q = ref("");
const filter = ref("");
const path = () => (view.value === "all" ? "/businesses" : "/businesses/applications");
const list = usePlatformList(path, () => (view.value === "all" ? { q: q.value.trim(), approval: ["PENDING", "APPROVED", "REJECTED"].includes(filter.value) ? filter.value : "", status: ["suspended", "legacy"].includes(filter.value) ? filter.value : "" } : { q: q.value.trim(), status: view.value === "rejected" ? "REJECTED" : "" }));
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => list.load(1), 300))));
watch([view, filter], () => list.load(1));
onMounted(() => list.load(1));

</script>

<template>
  <div>
    <PageHeader eyebrow="Marketplace partners" title="Businesses & vendors" description="Applications wait here for review. Approved businesses appear in the marketplace; suspended, pending or rejected ones never do." />
    <Tabs v-model="view" :tabs="[{ key: 'applications', label: 'Applications' }, { key: 'rejected', label: 'Rejected' }, { key: 'all', label: 'All businesses' }]" />
    <div class="mb-4 flex flex-wrap gap-2">
      <input v-model="q" type="search" class="field max-w-sm" placeholder="Search shop, owner, location, SHOP-000123, #id or owner User Reference" aria-label="Search businesses" />
      <select v-if="view === 'all'" v-model="filter" class="field w-auto" aria-label="Filter">
        <option value="">All</option>
        <option value="APPROVED">Approved</option>
        <option value="PENDING">Pending</option>
        <option value="REJECTED">Rejected</option>
        <option value="suspended">Suspended</option>
        <option value="legacy">Legacy, not verified</option>
      </select>
    </div>
    <LoadState :loading="list.loading" :error="list.error" :empty="!list.items.length" :empty-text="view === 'applications' ? 'No applications waiting.' : 'No businesses match.'" @retry="list.load()">
      <div class="overflow-x-auto rounded-xl border border-line bg-card">
        <table class="w-full min-w-[720px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr><th class="px-4 py-2.5">Business</th><th class="px-4 py-2.5">Approval</th><th class="px-4 py-2.5">Verification</th><th class="px-4 py-2.5">Visible</th><th class="px-4 py-2.5">{{ view === "all" ? "Joined" : "Submitted" }}</th><th /></tr>
          </thead>
          <tbody>
            <tr v-for="v in list.items" :key="v.id" class="border-b border-line last:border-0 hover:bg-paper-2/40">
              <td class="px-4 py-3"><p class="font-medium">{{ v.shopName }} <span class="font-mono text-xs text-muted">{{ v.businessCode }}</span></p><p class="text-xs text-muted">{{ v.owner.name }} · {{ v.location }}</p><p><span v-if="v.owner.userRef" class="font-mono text-xs text-muted">User Reference: <span class="font-semibold text-ink">{{ v.owner.userRef }}</span></span></p></td>
              <td class="px-4 py-3"><Badge :value="v.approvalStatus" /></td>
              <td class="px-4 py-3 text-xs">{{ v.verification }}</td>
              <td class="px-4 py-3"><Badge :value="String(v.visible)">{{ v.visible ? "Yes" : "No" }}</Badge></td>
              <td class="px-4 py-3 text-ink-2">{{ new Date(view === "all" ? v.createdAt : v.submittedAt || v.createdAt).toLocaleDateString() }}</td>
              <td class="px-4 py-3 text-right"><RouterLink :to="`${base}/businesses/${v.id}`" class="btn btn-sm btn-outline">Open</RouterLink></td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pager :page="list.page" :pages="list.pages" :total="list.total" @go="list.load" />
    </LoadState>

  </div>
</template>
