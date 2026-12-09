<script setup>
// Businesses & vendors: all businesses, the application queue (pending / rejected), a
// business profile with owner, staff, approval and verification state, and actions.
// Legacy shops (approved before the approval workflow) are labelled "Legacy, not verified".
import { ref, onMounted, watch, computed } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { when } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Pager from "../../../components/platform/Pager.vue";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Drawer from "../../../components/platform/Drawer.vue";
import Facts from "../../../components/platform/Facts.vue";
import Tabs from "../../../components/platform/Tabs.vue";

const platform = usePlatformStore();
const toast = useToast();
const view = ref("applications");
const q = ref("");
const filter = ref("");
const path = () => (view.value === "all" ? "/businesses" : "/businesses/applications");
const list = usePlatformList(path, () => (view.value === "all" ? { q: q.value.trim(), approval: ["PENDING", "APPROVED", "REJECTED"].includes(filter.value) ? filter.value : "", status: ["suspended", "legacy"].includes(filter.value) ? filter.value : "" } : { q: q.value.trim(), status: view.value === "rejected" ? "REJECTED" : "" }));
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => list.load(1), 300))));
watch([view, filter], () => list.load(1));
onMounted(() => list.load(1));

const open = ref(null);
const audit = ref(null);
const tab = ref("profile");
async function show(id) {
  tab.value = "profile";
  audit.value = null;
  try {
    open.value = (await platformApi.get(`/businesses/${id}`)).data.business;
  } catch (e) {
    toast.error(platformError(e));
  }
}
watch(tab, async (v) => {
  if (v === "audit" && open.value && !audit.value) {
    try {
      audit.value = (await platformApi.get(`/businesses/${open.value.id}/audit`)).data;
    } catch (e) {
      audit.value = { items: [], error: platformError(e) };
    }
  }
});

const b = computed(() => open.value);
async function act(kind) {
  const v = b.value;
  const specs = {
    approve: {
      title: `Approve ${v.shopName}`, confirmLabel: "Approve", path: "review", extra: { decision: "approve" },
      body: "The business becomes visible in the marketplace and can receive orders.\nOnly tick the checks you actually performed.",
      fields: [{ key: "identityVerified", label: "I verified the owner's identity", type: "checkbox" }, { key: "ownershipVerified", label: "I verified the business ownership", type: "checkbox" }],
    },
    reject: { title: `Reject ${v.shopName}`, confirmLabel: "Reject", danger: true, path: "review", extra: { decision: "reject" }, body: "The vendor sees your reason and can fix the details and resubmit." },
    verify: { title: `Record verification for ${v.shopName}`, confirmLabel: "Record", path: "verify", body: "Record only checks you actually performed.", fields: [{ key: "identity", label: "Identity verified", type: "checkbox" }, { key: "ownership", label: "Ownership verified", type: "checkbox" }] },
    suspend: { title: `Suspend ${v.shopName}`, confirmLabel: "Suspend business", danger: true, path: "suspend", body: "The business disappears from the marketplace and can't receive new orders. The vendor can still sign in." },
    reinstate: { title: `Reinstate ${v.shopName}`, confirmLabel: "Reinstate", path: "reinstate", body: "The business becomes visible again (if approved)." },
    accountSuspend: { title: `Suspend ${v.owner.name}'s account`, confirmLabel: "Suspend account", danger: true, path: "account/suspend", body: "The vendor can't sign in; the business is hidden while the owner is suspended." },
    accountReinstate: { title: `Reinstate ${v.owner.name}'s account`, confirmLabel: "Reinstate account", path: "account/reinstate", body: "The vendor can sign in again." },
    sessions: { title: `End ${v.owner.name}'s sessions`, confirmLabel: "End sessions", path: "sessions/end", body: "Every signed-in device of the business owner is signed out." },
    reset: { title: `Send ${v.owner.name} a password reset`, confirmLabel: "Send reset email", path: "password-reset", body: "A reset code goes to the vendor's own email address." },
  };
  const s = specs[kind];
  const res = await runAction({ ...s, request: (vals) => platformApi.post(`/businesses/${v.id}/${s.path}`, { ...vals, ...s.extra }) });
  if (!res) return;
  toast.success(res.message || "Done.");
  await show(v.id);
  list.load();
}
</script>

<template>
  <div>
    <PageHeader eyebrow="Marketplace partners" title="Businesses & vendors" description="Applications wait here for review. Approved businesses appear in the marketplace; suspended, pending or rejected ones never do." />
    <Tabs v-model="view" :tabs="[{ key: 'applications', label: 'Applications' }, { key: 'rejected', label: 'Rejected' }, { key: 'all', label: 'All businesses' }]" />
    <div class="mb-4 flex flex-wrap gap-2">
      <input v-model="q" type="search" class="field max-w-sm" placeholder="Search shop, owner, location or #id" aria-label="Search businesses" />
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
              <td class="px-4 py-3"><p class="font-medium">{{ v.shopName }} <span class="text-xs text-muted">#{{ v.id }}</span></p><p class="text-xs text-muted">{{ v.owner.name }} · {{ v.location }}</p></td>
              <td class="px-4 py-3"><Badge :value="v.approvalStatus" /></td>
              <td class="px-4 py-3 text-xs">{{ v.verification }}</td>
              <td class="px-4 py-3"><Badge :value="String(v.visible)">{{ v.visible ? "Yes" : "No" }}</Badge></td>
              <td class="px-4 py-3 text-ink-2">{{ new Date(view === "all" ? v.createdAt : v.submittedAt || v.createdAt).toLocaleDateString() }}</td>
              <td class="px-4 py-3 text-right"><button class="btn btn-sm btn-outline" @click="show(v.id)">Open</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pager :page="list.page" :pages="list.pages" :total="list.total" @go="list.load" />
    </LoadState>

    <Drawer :open="!!b" :title="b?.shopName" @close="open = null">
      <template v-if="b">
        <div class="mb-4 flex flex-wrap items-center gap-2">
          <Badge :value="b.approvalStatus" />
          <Badge v-if="b.businessSuspended" value="SUSPENDED">Business suspended</Badge>
          <Badge v-if="b.owner.accountSuspended" value="SUSPENDED">Owner account suspended</Badge>
          <Badge :tone="b.approvalBasis === 'LEGACY' ? 'warn' : 'muted'">{{ b.verification }}</Badge>
        </div>
        <Tabs v-model="tab" :tabs="[{ key: 'profile', label: 'Profile' }, { key: 'people', label: 'Owner & staff', count: b.staff.length + 1 }, { key: 'audit', label: 'History' }]" />
        <template v-if="tab === 'profile'">
          <Facts
            :rows="[
              ['Location', b.location], ['Cuisine', b.cuisine], ['Phone', b.phone], ['Hours', `${b.hours.opens} – ${b.hours.closes}`],
              ['Submitted', b.submittedAt && when(b.submittedAt)], ['Reviewed', b.reviewedAt && `${when(b.reviewedAt)}${b.reviewedBy ? ` by ${b.reviewedBy.name}` : ''}`],
              ['Identity verified', b.identityVerifiedAt ? when(b.identityVerifiedAt) : 'No'], ['Ownership verified', b.ownershipVerifiedAt ? when(b.ownershipVerifiedAt) : 'No'],
              ['Rejection reason', b.rejectionReason], ['Suspension reason', b.suspendedReason],
              ['Menu items', b.counts.menuItems], ['Orders', b.counts.orders], ['Rating', b.rating.count ? `${b.rating.average.toFixed(1)} (${b.rating.count})` : 'No ratings'], ['Reviews hidden', b.reviews.hidden],
            ]"
          />
          <p v-if="b.description" class="mt-4 text-sm text-ink-2">{{ b.description }}</p>
        </template>
        <template v-else-if="tab === 'people'">
          <h3 class="text-sm font-semibold">Owner (authorised representative)</h3>
          <p class="mt-1 text-sm">{{ b.owner.name }} · {{ b.owner.email }} <Badge :value="b.owner.accountSuspended ? 'SUSPENDED' : 'ACTIVE'" /></p>
          <h3 class="mt-5 text-sm font-semibold">Staff ({{ b.staff.length }})</h3>
          <p class="text-xs text-muted">Business-only permissions given by the owner. Staff never have Admin Portal access.</p>
          <ul class="mt-2 divide-y divide-line text-sm">
            <li v-for="m in b.staff" :key="m.id" class="py-2"><span class="font-medium">{{ m.name || m.email }}</span> <Badge :value="m.status" /> <span class="text-xs text-muted">{{ m.title }} · {{ m.permissions.join(", ") }}</span></li>
            <li v-if="!b.staff.length" class="py-2 text-muted">No staff.</li>
          </ul>
        </template>
        <template v-else>
          <p v-if="!audit" class="text-sm text-muted">Loading…</p>
          <p v-else-if="audit.error" class="text-sm text-danger">{{ audit.error }}</p>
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
        <template v-if="b">
          <template v-if="platform.can('businesses.review') && b.approvalStatus === 'PENDING'">
            <button class="btn btn-sm bg-[#159B83] text-white hover:bg-[#12866f]" @click="act('approve')">Approve</button>
            <button class="btn btn-sm btn-danger" @click="act('reject')">Reject</button>
          </template>
          <button v-if="platform.can('businesses.review') && b.approvalStatus === 'APPROVED' && (!b.identityVerifiedAt || !b.ownershipVerifiedAt)" class="btn btn-sm btn-outline" @click="act('verify')">Record verification</button>
          <template v-if="platform.can('businesses.suspend')">
            <button v-if="!b.businessSuspended" class="btn btn-sm btn-danger" @click="act('suspend')">Suspend business</button>
            <button v-else class="btn btn-sm btn-outline" @click="act('reinstate')">Reinstate business</button>
            <button v-if="!b.owner.accountSuspended" class="btn btn-sm btn-outline" @click="act('accountSuspend')">Suspend owner account</button>
            <button v-else class="btn btn-sm btn-outline" @click="act('accountReinstate')">Reinstate owner account</button>
          </template>
          <template v-if="platform.can('businesses.sessions')">
            <button class="btn btn-sm btn-outline" @click="act('sessions')">End sessions</button>
            <button class="btn btn-sm btn-outline" @click="act('reset')">Send password reset</button>
          </template>
        </template>
      </template>
    </Drawer>
  </div>
</template>
