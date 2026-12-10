<script setup>
// Customers: search, status filter, profile, orders, audit history and the actions this
// account's permissions allow (the server checks each one again).
import { ref, onMounted, watch, computed } from "vue";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Pager from "../../../components/platform/Pager.vue";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";

const platform = usePlatformStore();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const q = ref("");
const status = ref("");
const list = usePlatformList("/customers", () => ({ q: q.value.trim(), status: status.value }));
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => list.load(1), 300))));
watch(status, () => list.load(1));
onMounted(() => list.load(1));

</script>

<template>
  <div>
    <PageHeader eyebrow="Accounts" title="Customers" description="Customer accounts on the marketplace. Emails and phone numbers are shown only to accounts allowed to see customers." />
    <div class="mb-4 flex flex-wrap gap-2">
      <input v-model="q" type="search" class="field max-w-sm" placeholder="Search name, email, phone, #id or User Reference" aria-label="Search customers" />
      <select v-model="status" class="field w-auto" aria-label="Status filter">
        <option value="">All statuses</option>
        <option value="active">Active</option>
        <option value="suspended">Suspended</option>
        <option value="unverified">Email not confirmed</option>
      </select>
    </div>
    <LoadState :loading="list.loading" :error="list.error" :empty="!list.items.length" empty-text="No customers match." @retry="list.load()">
      <div class="overflow-x-auto rounded-xl border border-line bg-card">
        <table class="w-full min-w-[640px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr><th class="px-4 py-2.5">Customer</th><th class="px-4 py-2.5">Status</th><th class="px-4 py-2.5">Orders</th><th class="px-4 py-2.5">Joined</th><th /></tr>
          </thead>
          <tbody>
            <tr v-for="c in list.items" :key="c.id" class="border-b border-line last:border-0 hover:bg-paper-2/40">
              <td class="px-4 py-3"><p class="font-medium">{{ c.name }} <span class="text-xs text-muted">#{{ c.id }}</span></p><p class="text-xs text-muted">{{ c.email }}</p><p><span v-if="c.userRef" class="font-mono text-xs text-muted">User Reference: <span class="font-semibold text-ink">{{ c.userRef }}</span></span></p></td>
              <td class="px-4 py-3"><Badge :value="c.status" /></td>
              <td class="px-4 py-3 num">{{ c.orders }}</td>
              <td class="px-4 py-3 text-ink-2">{{ new Date(c.createdAt).toLocaleDateString() }}</td>
              <td class="px-4 py-3 text-right"><RouterLink :to="`${base}/customers/${c.id}`" class="btn btn-sm btn-outline">Open</RouterLink></td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pager :page="list.page" :pages="list.pages" :total="list.total" @go="list.load" />
    </LoadState>

  </div>
</template>
