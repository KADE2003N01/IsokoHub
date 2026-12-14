<script setup>
// Control Room overview: what needs attention, from the same services as each tab.
import { onMounted } from "vue";
import { usePlatformGet } from "../../../composables/usePlatformList.js";
import LoadState from "../../../components/platform/LoadState.vue";
import Badge from "../../../components/platform/Badge.vue";
import { api, bytes } from "./ops.js";

const emit = defineEmits(["open-tab"]);
const sync = usePlatformGet(api("/sync"));
const monitoring = usePlatformGet(api("/monitoring"));
const storage = usePlatformGet(api("/storage"));
const backups = usePlatformGet(api("/backups?pageSize=1"));
const diag = usePlatformGet(api("/diagnostics"));
const all = [sync, monitoring, storage, backups, diag];
const load = () => Promise.all(all.map((x) => x.load()));
onMounted(load);
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-2">
    <div class="lg:col-span-2 flex justify-end"><button class="btn btn-sm btn-outline" @click="load">Refresh</button></div>

    <section class="card p-5">
      <div class="flex items-center justify-between"><h2 class="font-semibold">System health</h2><button class="link text-sm" @click="emit('open-tab', 'diagnostics')">Details</button></div>
      <LoadState :loading="diag.loading" :error="diag.error" :empty="!diag.data" @retry="diag.load()">
        <ul v-if="diag.data" class="mt-3 space-y-1.5 text-sm">
          <li v-for="c in diag.data.checks" :key="c.check" class="flex justify-between gap-3"><span>{{ c.check }}</span><Badge :value="c.ok ? 'OK' : 'PROBLEM'" :tone="c.ok ? 'good' : 'bad'" /></li>
          <li class="text-xs text-muted">Database answered in {{ diag.data.database.latencyMs }} ms · server memory {{ diag.data.process.rssMB }} MB</li>
        </ul>
      </LoadState>
    </section>

    <section class="card p-5">
      <div class="flex items-center justify-between"><h2 class="font-semibold">Synchronization</h2><button class="link text-sm" @click="emit('open-tab', 'sync')">Open</button></div>
      <LoadState :loading="sync.loading" :error="sync.error" :empty="!sync.data" @retry="sync.load()">
        <template v-if="sync.data">
          <p class="mt-2 text-sm text-ink-2">Role: {{ sync.data.syncRole || "none (synchronization disabled here)" }}</p>
          <ul v-if="sync.data.needsAttention.length" class="mt-2 list-disc space-y-1 pl-5 text-sm"><li v-for="n in sync.data.needsAttention" :key="n">{{ n }}</li></ul>
          <p v-else class="mt-2 text-sm text-ink-2">Nothing needs attention.</p>
        </template>
      </LoadState>
    </section>

    <section class="card p-5">
      <div class="flex items-center justify-between"><h2 class="font-semibold">Monitoring</h2><button class="link text-sm" @click="emit('open-tab', 'monitoring')">Open</button></div>
      <LoadState :loading="monitoring.loading" :error="monitoring.error" :empty="!monitoring.data" @retry="monitoring.load()">
        <dl v-if="monitoring.data" class="mt-3 grid grid-cols-2 gap-3 text-sm">
          <div><dt class="text-xs text-muted">Open alerts</dt><dd class="text-xl font-semibold">{{ monitoring.data.openAlerts }}</dd></div>
          <div><dt class="text-xs text-muted">Enforcement waiting</dt><dd class="text-xl font-semibold">{{ monitoring.data.pendingEnforcement }}</dd></div>
          <div><dt class="text-xs text-muted">Open appeals</dt><dd class="text-xl font-semibold">{{ monitoring.data.openAppeals }}</dd></div>
          <div><dt class="text-xs text-muted">Investigations</dt><dd class="text-sm">{{ Object.entries(monitoring.data.investigations).map(([k, v]) => `${k.toLowerCase().replace(/_/g, " ")} ${v}`).join(" · ") || "none" }}</dd></div>
        </dl>
      </LoadState>
    </section>

    <section class="card p-5">
      <div class="flex items-center justify-between"><h2 class="font-semibold">Storage and backups</h2><button class="link text-sm" @click="emit('open-tab', 'storage')">Storage</button></div>
      <LoadState :loading="storage.loading || backups.loading" :error="storage.error || backups.error" :empty="!storage.data" @retry="load">
        <template v-if="storage.data">
          <ul class="mt-3 space-y-1.5 text-sm">
            <li v-for="a in storage.data.areas" :key="a.area" class="flex justify-between gap-3"><span>{{ a.label }}</span><span class="text-ink-2">{{ bytes(a.bytes) }}<template v-if="a.quota"> of {{ bytes(a.quota.limitBytes) }}</template> <Badge v-if="a.state !== 'NO_QUOTA'" :value="a.state" :tone="a.state === 'OK' ? 'good' : a.state === 'WARNING' ? 'warn' : 'bad'" /></span></li>
          </ul>
          <p class="mt-3 text-sm" v-if="backups.data">Latest verified backup: <strong>{{ backups.data.latestVerified ? new Date(backups.data.latestVerified.createdAt).toLocaleString() : "none" }}</strong> <button class="link ml-1" @click="emit('open-tab', 'backups')">Backups</button></p>
        </template>
      </LoadState>
    </section>
  </div>
</template>
