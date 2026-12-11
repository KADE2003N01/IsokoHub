<script setup>
// People → Vendors: the PEOPLE who own shops (one row per vendor account and its shop).
// Shop approval and listings stay in "Businesses & vendors"; this tab is about the account.
import { ref, computed, watch, onMounted } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction } from "../../../lib/platformActions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { deleteAccount } from "../../../lib/deleteAccount.js";
import { stamp } from "../../../lib/format.js";
import Badge from "../../../components/platform/Badge.vue";
import DataTable from "../../../components/platform/DataTable.vue";

const platform = usePlatformStore();
const toast = useToast();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const q = ref("");
const filter = ref("");
const list = usePlatformList("/businesses", () => ({
  q: q.value.trim(),
  approval: ["PENDING", "APPROVED", "REJECTED"].includes(filter.value) ? filter.value : "",
  status: filter.value === "suspended" ? "suspended" : "",
}));
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => list.load(1), 300))));
watch(filter, () => list.load(1));
onMounted(() => list.load(1));

async function remove(v) {
  const res = await deleteAccount(v.owner);
  if (!res) return;
  toast.success(res.message || "Deleted.");
  await list.load(list.page);
}

async function act(v, kind) {
  const who = v.owner.name;
  const spec = {
    suspend: { title: `Suspend ${who}'s account`, body: "They can't sign in until reinstated and every session ends now. Their shop and its history are kept.", danger: true, confirmLabel: "Suspend account", path: "account/suspend" },
    reinstate: { title: `Reinstate ${who}'s account`, body: "They can sign in again.", confirmLabel: "Reinstate account", path: "account/reinstate" },
  }[kind];
  const res = await runAction({ ...spec, request: (vals) => platformApi.post(`/businesses/${v.id}/${spec.path}`, vals) });
  if (!res) return;
  toast.success(res.message || "Done.");
  await list.load(list.page);
}
</script>

<template>
  <div>
    <DataTable :state="list" title="Vendors" empty-text="No vendors match.">
      <template #filters>
        <input v-model="q" type="search" class="field max-w-sm" placeholder="Search owner, shop, location, SHOP-000123 or Account ID" aria-label="Search vendors" />
        <select v-model="filter" class="field w-auto" aria-label="Filter">
          <option value="">All vendors</option>
          <option value="APPROVED">Shop approved</option>
          <option value="PENDING">Shop pending</option>
          <option value="REJECTED">Shop rejected</option>
          <option value="suspended">Suspended</option>
        </select>
      </template>
        <table class="w-full min-w-[1280px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr><th class="whitespace-nowrap px-4 py-2.5">Name</th><th class="whitespace-nowrap px-4 py-2.5">Account ID</th><th class="whitespace-nowrap px-4 py-2.5">Email</th><th class="whitespace-nowrap px-4 py-2.5">Phone</th><th class="whitespace-nowrap px-4 py-2.5">Account</th><th class="whitespace-nowrap px-4 py-2.5">Shop</th><th class="whitespace-nowrap px-4 py-2.5">Business ID</th><th class="whitespace-nowrap px-4 py-2.5">Location</th><th class="whitespace-nowrap px-4 py-2.5">Shop approval</th><th class="whitespace-nowrap px-4 py-2.5">Joined</th><th class="whitespace-nowrap px-4 py-2.5 text-right">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="v in list.items" :key="v.id" class="border-b border-line last:border-0 hover:bg-paper-2/40">
              <td class="px-4 py-3"><p class="min-w-[9rem] font-medium">{{ v.owner.name }}</p></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold">{{ v.owner.userRef }}</td>
              <td class="px-4 py-3 text-ink-2"><span class="whitespace-nowrap">{{ v.owner.email }}</span></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ v.owner.phone || "—" }}</td>
              <td class="px-4 py-3"><Badge :value="v.owner.deleted ? 'DELETED' : v.owner.accountSuspended ? 'SUSPENDED' : 'ACTIVE'" /></td>
              <td class="px-4 py-3"><p class="min-w-[9rem] font-medium">{{ v.shopName }}</p></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs">{{ v.businessCode }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ v.location }}</td>
              <td class="px-4 py-3"><Badge :value="v.approvalStatus" /></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ stamp(v.owner.joinedAt || v.createdAt) }}</td>
              <td class="px-4 py-3">
                <div class="acts">
                  <RouterLink :to="`${base}/businesses/${v.id}`" class="act">Details</RouterLink>
                  <template v-if="platform.can('businesses.suspend') && !v.owner.deleted">
                    <button v-if="!v.owner.accountSuspended" class="act act-danger" @click="act(v, 'suspend')">Suspend</button>
                    <button v-else class="act act-muted" @click="act(v, 'reinstate')">Reinstate</button>
                  </template>
                  <button v-if="platform.isOwner && !v.owner.deleted" class="act act-danger" @click="remove(v)">Delete</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
    </DataTable>
  </div>
</template>
