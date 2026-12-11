<script setup>
// People → Candidates: every account with a candidate profile (job applicants, including
// customers who also applied). "Open" goes to their latest application in Recruitment.
import { ref, computed, watch, onMounted } from "vue";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { deleteAccount } from "../../../lib/deleteAccount.js";
import { stamp, appRef } from "../../../lib/format.js";
import Badge from "../../../components/platform/Badge.vue";
import DataTable from "../../../components/platform/DataTable.vue";

const platform = usePlatformStore();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const q = ref("");
const status = ref("");
const list = usePlatformList("/recruitment/candidates", () => ({ q: q.value.trim(), status: status.value }));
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
</script>

<template>
  <div>
    <DataTable :state="list" title="Candidates" empty-text="No candidates match.">
      <template #filters>
        <input v-model="q" type="search" class="field max-w-sm" placeholder="Search name, email, phone or Account ID" aria-label="Search candidates" />
        <select v-model="status" class="field w-auto" aria-label="Status filter">
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="unverified">Email not confirmed</option>
        </select>
      </template>
        <table class="w-full min-w-[1500px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr><th class="whitespace-nowrap px-4 py-2.5">Name</th><th class="whitespace-nowrap px-4 py-2.5">Account ID</th><th class="whitespace-nowrap px-4 py-2.5">Email</th><th class="whitespace-nowrap px-4 py-2.5">Phone</th><th class="whitespace-nowrap px-4 py-2.5">Status</th><th class="whitespace-nowrap px-4 py-2.5">Also a customer</th><th class="whitespace-nowrap px-4 py-2.5">Applications</th><th class="whitespace-nowrap px-4 py-2.5">Latest vacancy</th><th class="whitespace-nowrap px-4 py-2.5">Application status</th><th class="whitespace-nowrap px-4 py-2.5">Reference ID</th><th class="whitespace-nowrap px-4 py-2.5">Joined</th><th class="whitespace-nowrap px-4 py-2.5 text-right">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="c in list.items" :key="c.profileId" class="border-b border-line last:border-0 hover:bg-paper-2/40">
              <td class="px-4 py-3"><p class="min-w-[9rem] font-medium">{{ c.name }}</p></td>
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
                <div class="acts">
                  <RouterLink v-if="c.latest" :to="{ path: `${base}/recruitment`, query: { application: c.latest.id } }" class="act">Details</RouterLink>
                  <RouterLink v-else-if="c.role === 'CUSTOMER' && platform.can('customers.view')" :to="`${base}/customers/${c.id}`" class="act">Details</RouterLink>
                  <RouterLink v-if="c.latest && c.role === 'CUSTOMER' && platform.can('customers.view')" :to="`${base}/customers/${c.id}`" class="act act-muted">Customer profile</RouterLink>
                  <button v-if="platform.isOwner && c.status !== 'DELETED'" class="act act-danger" @click="remove(c)">Delete</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
    </DataTable>
  </div>
</template>
