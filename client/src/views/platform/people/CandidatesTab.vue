<script setup>
// People → Candidates: every account with a candidate profile (job applicants, including
// customers who also applied). "Open" goes to their latest application in Recruitment.
import BulkBar from "../../../components/platform/BulkBar.vue";
import BulkButton from "../../../components/platform/BulkButton.vue";
import SelectBox from "../../../components/platform/SelectBox.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import { runBulk, reportBulk, useSelection } from "../../../lib/bulkActions.js";
import platformApi from "../../../lib/platformApi.js";
import { ref, computed, watch, onMounted } from "vue";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { HINT, isSelf, guard } from "../../../lib/rowGuard.js";
import { useToast } from "../../../composables/useToast.js";
import { deleteAccount } from "../../../lib/deleteAccount.js";
import { stamp, appRef } from "../../../lib/format.js";
import Badge from "../../../components/platform/Badge.vue";
import DataTable from "../../../components/platform/DataTable.vue";
import PersonCell from "../../../components/platform/PersonCell.vue";
import { usePresence } from "../../../composables/usePresence.js";

const platform = usePlatformStore();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const q = ref("");
const status = ref("");
const list = usePlatformList("/recruitment/candidates", () => ({ q: q.value.trim(), status: status.value }));
const live = usePresence(() => list.items);
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => list.load(1), 300))));
watch(status, () => list.load(1));
onMounted(() => list.load(1));

const toast = useToast();
async function remove(c) {
  const res = await deleteAccount(c, { alsoCustomer: c.role === "CUSTOMER" });
  if (!res) return;
  toast.success(res.message || "Deleted.");
  await list.load(list.page);
}

// Ticked rows: delete many candidates at once (each still checked and audited separately).
const blockOf = (c) => (isSelf(platform, c.id) ? HINT.self : c.status === "DELETED" ? HINT.deleted : "");
const selectable = (c) => !blockOf(c);
const sel = useSelection(() => list.items, { key: (c) => c.profileId, selectable });
const bulkOn = computed(() => platform.isOwner);
async function bulkDelete() {
  const res = await runBulk({
    items: sel.items,
    title: `Delete ${sel.count} candidate accounts`,
    body: "Deleting removes the account and everything that belongs to it: orders (as a customer and at their shop), reviews, support cases, their shop and listings, job applications and uploaded files. Other businesses' records of those orders go too. This can't be undone. Candidates who are also customers lose their whole account.",
    danger: true,
    confirmLabel: "Delete all",
    run: (c, vals) => platformApi.post(`/people/${c.id}/delete`, vals),
  });
  if (!res) return;
  reportBulk(toast, res, "Deleted");
  sel.clear();
  await list.load(list.page);
}
</script>

<template>
  <div>
    <BulkBar :count="sel.count" @clear="sel.clear()">
      <BulkButton kind="delete" :count="sel.count" @click="bulkDelete" />
    </BulkBar>
    <DataTable :state="list" title="Candidates" empty-text="No candidates match.">
      <template #filters>
        <input v-model="q" type="search" class="field max-w-sm" placeholder="Search name, email, phone or Account ID" aria-label="Search candidates" />
        <select v-model="status" class="field w-auto" aria-label="Status filter">
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="unverified">Email not confirmed</option>
          <option value="deleted">Deleted accounts</option>
        </select>
      </template>
        <table class="w-full min-w-[1500px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr><th v-if="bulkOn" class="dt-sel px-1 py-1"><SelectBox :checked="sel.allOnPage" :indeterminate="sel.someOnPage" label="Select everyone on this page" @toggle="sel.togglePage()" /></th><th class="whitespace-nowrap px-4 py-2.5">Name</th><th class="whitespace-nowrap px-4 py-2.5">Account ID</th><th class="whitespace-nowrap px-4 py-2.5">Email</th><th class="whitespace-nowrap px-4 py-2.5">Phone</th><th class="whitespace-nowrap px-4 py-2.5">Status</th><th class="whitespace-nowrap px-4 py-2.5">Also a customer</th><th class="whitespace-nowrap px-4 py-2.5">Applications</th><th class="whitespace-nowrap px-4 py-2.5">Latest vacancy</th><th class="whitespace-nowrap px-4 py-2.5">Application status</th><th class="whitespace-nowrap px-4 py-2.5">Reference ID</th><th class="whitespace-nowrap px-4 py-2.5">Joined</th><th class="whitespace-nowrap px-4 py-2.5 text-right">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="c in list.items" :key="c.profileId" class="border-b border-line last:border-0 hover:bg-paper-2/40" :class="sel.has(c) && 'bg-[#159B83]/5'">
              <td v-if="bulkOn" class="dt-sel px-1 py-1"><SelectBox :disabled="!selectable(c)" :hint="blockOf(c)" :checked="sel.has(c)" :label="`Select ${c.name}`" @toggle="sel.toggle(c)" /></td>
              <td class="px-4 py-3"><PersonCell :name="c.name" :avatar-url="c.avatarUrl" :status="live.status(c.id)" :now="live.now.value" /></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold">{{ c.userRef }}</td>
              <td class="px-4 py-3 text-ink-2"><span class="whitespace-nowrap">{{ c.email }}</span></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ c.phone || "—" }}</td>
              <td class="px-4 py-3"><Badge :value="c.status" /></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ c.role === "CUSTOMER" ? "Yes" : "No" }}</td>
              <td class="px-4 py-3 num">{{ c.applications }}</td>
              <td class="px-4 py-3"><p class="min-w-[10rem]" :class="c.latest ? 'font-medium' : 'text-muted'">{{ c.latest ? c.latest.vacancy : "None yet" }}</p></td>
              <td class="px-4 py-3"><Badge v-if="c.latest" :value="c.latest.status" /><span v-else class="text-muted">—</span></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs">{{ c.latest ? appRef(c.latest.id) : "—" }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ stamp(c.joinedAt) }}</td>
              <td class="px-4 py-3">
                <RowActions :label="c.name" :actions="[
                  { kind: 'details', label: 'Latest application', primary: true, disabled: !c.latest, hint: c.latest ? '' : 'No application yet', to: c.latest ? { path: `${base}/recruitment`, query: { application: c.latest.id } } : null },
                  { kind: 'details', label: 'Customer profile', ...guard(platform, c.role === 'CUSTOMER' ? '' : 'Not a customer account', 'customers.view'), to: `${base}/customers/${c.id}` },
                  { kind: 'delete', ...guard(platform, isSelf(platform, c.id) ? HINT.self : '', 'owner'), run: () => remove(c) },
                ]" />
              </td>
            </tr>
          </tbody>
        </table>
    </DataTable>
  </div>
</template>
