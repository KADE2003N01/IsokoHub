<script setup>
// People → Vendors: the PEOPLE who own shops (one row per vendor account and its shop).
// Shop approval and listings stay in "Businesses & vendors"; this tab is about the account.
import BulkBar from "../../../components/platform/BulkBar.vue";
import BulkButton from "../../../components/platform/BulkButton.vue";
import SelectBox from "../../../components/platform/SelectBox.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import { runBulk, reportBulk, useSelection } from "../../../lib/bulkActions.js";
import { ref, computed, watch, onMounted } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction } from "../../../lib/platformActions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { HINT, isSelf, guard } from "../../../lib/rowGuard.js";
import { useToast } from "../../../composables/useToast.js";
import { deleteAccount } from "../../../lib/deleteAccount.js";
import { stamp } from "../../../lib/format.js";
import Badge from "../../../components/platform/Badge.vue";
import DataTable from "../../../components/platform/DataTable.vue";
import PersonCell from "../../../components/platform/PersonCell.vue";
import { usePresence } from "../../../composables/usePresence.js";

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
const live = usePresence(() => list.items, (v) => v.owner.id); // the owner account's status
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

// Ticked rows: the same action for many vendors (each still checked and audited separately).
const blockOf = (v) => (isSelf(platform, v.owner.id) ? HINT.self : v.owner.deleted ? HINT.deleted : "");
const selectable = (v) => !blockOf(v);
const sel = useSelection(() => list.items, { selectable });
const bulkOn = computed(() => platform.isOwner || platform.can("businesses.suspend"));
const toSuspend = computed(() => sel.items.filter((v) => !v.owner.accountSuspended));
const toReinstate = computed(() => sel.items.filter((v) => v.owner.accountSuspended));
const ownerName = (v) => v.owner.name;
async function bulk(kind) {
  const spec = {
    suspend: { items: toSuspend.value, title: `Suspend ${toSuspend.value.length} vendor accounts`, body: "They can't sign in until reinstated and every session ends now. Their shops and history are kept.", danger: true, confirmLabel: "Suspend all", run: (v, vals) => platformApi.post(`/businesses/${v.id}/account/suspend`, vals), verb: "Suspended" },
    reinstate: { items: toReinstate.value, title: `Reinstate ${toReinstate.value.length} vendor accounts`, body: "They can sign in again.", confirmLabel: "Reinstate all", run: (v, vals) => platformApi.post(`/businesses/${v.id}/account/reinstate`, vals), verb: "Reinstated" },
    delete: { items: sel.items, title: `Delete ${sel.count} vendor accounts`, body: "Deleting removes the account and everything that belongs to it: orders (as a customer and at their shop), reviews, support cases, their shop and listings, job applications and uploaded files. Other businesses' records of those orders go too. This can't be undone.", danger: true, confirmLabel: "Delete all", run: (v, vals) => platformApi.post(`/people/${v.owner.id}/delete`, vals), verb: "Deleted" },
  }[kind];
  const res = await runBulk({ ...spec, name: ownerName });
  if (!res) return;
  reportBulk(toast, res, spec.verb, ownerName);
  sel.clear();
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
    <BulkBar :count="sel.count" @clear="sel.clear()">
      <template v-if="platform.can('businesses.suspend')">
        <BulkButton kind="suspend" :count="toSuspend.length" @click="bulk('suspend')" />
        <BulkButton kind="restore" label="Reinstate" :count="toReinstate.length" @click="bulk('reinstate')" />
      </template>
      <BulkButton v-if="platform.isOwner" kind="delete" :count="sel.count" @click="bulk('delete')" />
    </BulkBar>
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
            <tr><th v-if="bulkOn" class="dt-sel px-1 py-1"><SelectBox :checked="sel.allOnPage" :indeterminate="sel.someOnPage" label="Select everyone on this page" @toggle="sel.togglePage()" /></th><th class="whitespace-nowrap px-4 py-2.5">Name</th><th class="whitespace-nowrap px-4 py-2.5">Account ID</th><th class="whitespace-nowrap px-4 py-2.5">Email</th><th class="whitespace-nowrap px-4 py-2.5">Phone</th><th class="whitespace-nowrap px-4 py-2.5">Account</th><th class="whitespace-nowrap px-4 py-2.5">Shop</th><th class="whitespace-nowrap px-4 py-2.5">Business ID</th><th class="whitespace-nowrap px-4 py-2.5">Location</th><th class="whitespace-nowrap px-4 py-2.5">Shop approval</th><th class="whitespace-nowrap px-4 py-2.5">Joined</th><th class="whitespace-nowrap px-4 py-2.5 text-right">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="v in list.items" :key="v.id" class="border-b border-line last:border-0 hover:bg-paper-2/40" :class="sel.has(v) && 'bg-[#159B83]/5'">
              <td v-if="bulkOn" class="dt-sel px-1 py-1"><SelectBox :disabled="!selectable(v)" :hint="blockOf(v)" :checked="sel.has(v)" :label="`Select ${v.owner.name}`" @toggle="sel.toggle(v)" /></td>
              <td class="px-4 py-3"><PersonCell :name="v.owner.name" :avatar-url="v.owner.avatarUrl" :status="live.status(v.owner.id)" :now="live.now.value" /></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold">{{ v.owner.userRef }}</td>
              <td class="px-4 py-3 text-ink-2"><span class="whitespace-nowrap">{{ v.owner.email }}</span></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ v.owner.phone || "—" }}</td>
              <td class="px-4 py-3"><Badge :value="v.owner.deleted ? 'DELETED' : v.owner.accountSuspended ? 'SUSPENDED' : 'ACTIVE'" /></td>
              <td class="px-4 py-3"><p class="min-w-[9rem] font-medium">{{ v.shopName }}<span v-if="v.demo" class="tag ml-1.5 border border-warn bg-warn-soft text-warn" title="IsokoHub demo account: not a real business">Demo</span></p></td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs">{{ v.businessCode }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ v.location }}</td>
              <td class="px-4 py-3"><Badge :value="v.approvalStatus" /></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ stamp(v.owner.joinedAt || v.createdAt) }}</td>
              <td class="px-4 py-3">
                <RowActions :label="v.owner.name" :actions="[
                  { kind: 'details', primary: true, to: `${base}/businesses/${v.id}` },
                  { kind: 'suspend', label: 'Suspend account', primary: true, show: !v.owner.accountSuspended, ...guard(platform, blockOf(v), 'businesses.suspend'), run: () => act(v, 'suspend') },
                  { kind: 'restore', label: 'Reinstate account', primary: true, show: !!v.owner.accountSuspended, ...guard(platform, blockOf(v), 'businesses.suspend'), run: () => act(v, 'reinstate') },
                  { kind: 'delete', ...guard(platform, isSelf(platform, v.owner.id) ? HINT.self : '', 'owner'), run: () => remove(v) },
                ]" />
              </td>
            </tr>
          </tbody>
        </table>
    </DataTable>
  </div>
</template>
