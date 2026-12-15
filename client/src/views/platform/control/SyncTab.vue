<script setup>
import HistorySection from "../../../components/platform/HistorySection.vue";
// Synchronization: state, local changes (outbox), packages, import issues and keys. Recovery
// actions offered here: resolve an import issue, re-queue a rejected/failed change, abandon a
// package not yet handed over. Key installation and package import/export/apply stay in the
// terminal (they read and write package folders and establish trust); the command is shown.
import { ref, watch, onMounted } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { platformError } from "../../../lib/platformActions.js";
import { usePlatformGet, usePlatformList } from "../../../composables/usePlatformList.js";
import LoadState from "../../../components/platform/LoadState.vue";
import DataTable from "../../../components/platform/DataTable.vue";
import Badge from "../../../components/platform/Badge.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import Drawer from "../../../components/platform/Drawer.vue";
import Facts from "../../../components/platform/Facts.vue";
import { stamp } from "../../../lib/format.js";
import { api, useAct } from "./ops.js";

const view = ref("state");
const overview = usePlatformGet(api("/sync"));
const keys = usePlatformGet(api("/sync/keys"));
const outboxStatus = ref("");
const outbox = usePlatformList(api("/sync/outbox"), () => ({ status: outboxStatus.value }));
const packages = usePlatformList(api("/sync/packages"));
const showResolved = ref(false);
const errors = usePlatformList(api("/sync/errors"), () => ({ all: showResolved.value ? 1 : "" }));
const act = useAct();
const loaders = { state: () => Promise.all([overview.load(), keys.load()]), outbox: () => outbox.load(1), packages: () => packages.load(1), errors: () => errors.load(1) };
watch(view, (v) => loaders[v]());
watch(outboxStatus, () => outbox.load(1));
watch(showResolved, () => errors.load(1));
onMounted(() => loaders.state());

const detail = ref(null), detailError = ref(""), detailLoading = ref(false);
async function openPackage(id) {
  detail.value = { package: { manifestId: id } };
  detailError.value = "";
  detailLoading.value = true;
  try { detail.value = (await platformApi.get(api(`/sync/packages/${encodeURIComponent(id)}`))).data; } catch (e) { detailError.value = platformError(e); } finally { detailLoading.value = false; }
}
const tone = (s) => (["IMPORTED", "ACCEPTED", "CONFIRMED", "APPLIED", "ACTIVE"].includes(s) ? "good" : ["REJECTED", "FAILED", "REVOKED"].includes(s) ? "bad" : ["PENDING", "PARTIAL", "TRANSFERRED", "EXPORTED", "ASSEMBLED", "VALIDATED"].includes(s) ? "warn" : "muted");

const resolveError = (e) => act({ title: `Resolve import issue #${e.id}`, body: `${e.entityType} ${e.syncRef}: ${e.message}`, fields: [{ key: "resolution", label: "What was done", type: "textarea", required: true }], path: `/sync/errors/${e.id}/resolve`, reason: "optional", success: "Marked resolved.", reload: () => errors.load() });
const requeue = (e) => act({ title: `Re-queue change #${e.id}`, body: `${e.entityType} ${e.operation} (${e.status}) goes back into the next submission.`, path: `/sync/outbox/${e.id}/requeue`, reason: "optional", success: "Re-queued.", reload: () => outbox.load() });
const abandon = (p) => act({ title: `Abandon package ${p.manifestId}`, danger: true, body: "Only a package that was not handed to Production can be abandoned. Its changes return to the queue for the next submission.", path: `/sync/packages/${encodeURIComponent(p.manifestId)}/abandon`, success: "Package abandoned; its changes are queued again.", reload: () => packages.load() });
</script>

<template>
  <div>
    <Tabs v-model="view" :tabs="[{ key: 'state', label: 'State & keys' }, { key: 'outbox', label: 'Local changes' }, { key: 'packages', label: 'Packages' }, { key: 'errors', label: 'Import issues' }]" />

    <div v-if="view === 'state'" class="space-y-5">
      <LoadState :loading="overview.loading" :error="overview.error" :empty="!overview.data" @retry="overview.load()">
        <template v-if="overview.data">
          <section class="card p-5">
            <div class="flex items-center justify-between"><h2 class="font-semibold">Needs attention</h2><button class="btn btn-sm btn-outline" @click="loaders.state()">Refresh</button></div>
            <ul v-if="overview.data.needsAttention.length" class="mt-3 list-disc space-y-1 pl-5 text-sm"><li v-for="n in overview.data.needsAttention" :key="n">{{ n }}</li></ul>
            <p v-else class="mt-3 text-sm text-ink-2">Nothing needs attention.</p>
            <p class="mt-3 text-xs text-muted">Commands named here run in the server terminal: <span class="font-mono">npm run ops -- help sync:…</span> explains each one.</p>
          </section>
          <section class="card p-5">
            <h2 class="font-semibold">Counts</h2>
            <div class="mt-3"><Facts :rows="[
              ['Role', overview.data.syncRole || 'none'],
              ['Local changes', Object.entries(overview.data.outbox).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(' · ') || 'none'],
              ['Packages', Object.entries(overview.data.packages).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(' · ') || 'none'],
              ['Open import issues', Object.entries(overview.data.openImportErrors).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(' · ') || 'none'],
            ]" /></div>
            <HistorySection size="panel" title="Recent runs" :count="overview.data.lastRuns.length">
              <ul class="mt-2 space-y-1 text-sm"><li v-for="r in overview.data.lastRuns" :key="r.id">{{ stamp(r.startedAt) }} · {{ r.kind }} <Badge :value="r.status" :tone="tone(r.status)" /> <span class="font-mono text-xs">{{ r.manifestId || "" }}</span></li><li v-if="!overview.data.lastRuns.length" class="text-ink-2">No runs yet.</li></ul>
            </HistorySection>
          </section>
        </template>
      </LoadState>
      <section class="card p-5">
        <h2 class="font-semibold">Keys</h2>
        <p class="mt-1 text-xs text-muted">Only public keys and fingerprints are shown. Generating, installing and revoking keys is done in the server terminal (sync:key:*).</p>
        <LoadState :loading="keys.loading" :error="keys.error" :empty="!keys.data?.keys.length" empty-text="No keys yet." @retry="keys.load()">
          <ul v-if="keys.data" class="mt-3 space-y-2 text-sm"><li v-for="k in keys.data.keys" :key="k.id" class="flex flex-wrap items-center gap-2"><Badge :value="k.status" :tone="tone(k.status)" /> {{ k.ownership }} · {{ k.environment }} · {{ k.purpose }} <span class="font-mono text-xs break-all">{{ k.fingerprint }}</span></li></ul>
        </LoadState>
      </section>
    </div>

    <DataTable v-else-if="view === 'outbox'" :state="outbox" title="Local changes" empty-text="No local changes match.">
      <template #filters>
        <select v-model="outboxStatus" class="field w-auto" aria-label="Status"><option value="">All</option><option v-for="s in ['PENDING', 'PACKAGED', 'SUBMITTED', 'ACCEPTED', 'REJECTED', 'FAILED']" :key="s" :value="s">{{ s.toLowerCase() }}</option></select>
      </template>
      <table class="w-full min-w-[1000px] text-left text-sm">
        <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted"><tr><th class="px-4 py-2.5">#</th><th class="px-4 py-2.5">Record</th><th class="px-4 py-2.5">Change</th><th class="px-4 py-2.5">Status</th><th class="px-4 py-2.5">By</th><th class="px-4 py-2.5">Captured</th><th class="px-4 py-2.5">Package</th><th class="px-4 py-2.5">Outcome</th><th class="px-4 py-2.5">Actions</th></tr></thead>
        <tbody>
          <tr v-for="e in outbox.items" :key="e.id" class="border-b border-line last:border-0">
            <td class="px-4 py-3">{{ e.id }}</td><td class="px-4 py-3">{{ e.entityType }} <span class="font-mono text-xs">{{ e.syncRef }}</span></td><td class="px-4 py-3">{{ e.operation }}</td><td class="px-4 py-3"><Badge :value="e.status" :tone="tone(e.status)" /></td><td class="px-4 py-3">{{ e.actor || "—" }}</td><td class="whitespace-nowrap px-4 py-3">{{ stamp(e.capturedAt) }}</td><td class="px-4 py-3 font-mono text-xs">{{ e.manifestId || "—" }}</td><td class="max-w-xs px-4 py-3 text-ink-2">{{ e.outcome || e.lastError || "—" }}</td>
            <td class="px-4 py-3"><RowActions :label="`Change #${e.id}`" :actions="[{ kind: 'requeue', label: 'Re-queue', primary: true, show: ['REJECTED', 'FAILED'].includes(e.status), run: () => requeue(e) }]" /></td>
          </tr>
        </tbody>
      </table>
    </DataTable>

    <DataTable v-else-if="view === 'packages'" :state="packages" title="Packages" empty-text="No packages yet.">
      <table class="w-full min-w-[900px] text-left text-sm">
        <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted"><tr><th class="px-4 py-2.5">Manifest</th><th class="px-4 py-2.5">Type</th><th class="px-4 py-2.5">Direction</th><th class="px-4 py-2.5">Status</th><th class="px-4 py-2.5">Records</th><th class="px-4 py-2.5">Actions</th></tr></thead>
        <tbody>
          <tr v-for="p in packages.items" :key="p.manifestId" class="border-b border-line last:border-0">
            <td class="px-4 py-3 font-mono text-xs">{{ p.manifestId }}</td><td class="px-4 py-3">{{ p.type }}</td><td class="px-4 py-3">{{ p.direction }}</td><td class="px-4 py-3"><Badge :value="p.status" :tone="tone(p.status)" /></td><td class="px-4 py-3">{{ p.recordCount ?? "—" }}</td>
            <td class="px-4 py-3"><RowActions :label="`Package ${p.manifestId}`" :actions="[
              { kind: 'details', primary: true, run: () => openPackage(p.manifestId) },
              { kind: 'abandon', label: 'Abandon package', danger: true, show: ['ASSEMBLED', 'EXPORTED'].includes(p.status) && p.direction === 'OFFLINE_TO_PRODUCTION', run: () => abandon(p) },
            ]" /></td>
          </tr>
        </tbody>
      </table>
    </DataTable>

    <DataTable v-else :state="errors" title="Import issues" empty-text="No import issues.">
      <template #filters><label class="flex items-center gap-2 text-sm"><input v-model="showResolved" type="checkbox" /> Include resolved</label></template>
      <table class="w-full min-w-[1000px] text-left text-sm">
        <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted"><tr><th class="px-4 py-2.5">#</th><th class="px-4 py-2.5">Kind</th><th class="px-4 py-2.5">Record</th><th class="px-4 py-2.5">Message</th><th class="px-4 py-2.5">Attempts</th><th class="px-4 py-2.5">Last attempt</th><th class="px-4 py-2.5">Resolved</th><th class="px-4 py-2.5">Actions</th></tr></thead>
        <tbody>
          <tr v-for="e in errors.items" :key="e.id" class="border-b border-line last:border-0">
            <td class="px-4 py-3">{{ e.id }}</td><td class="px-4 py-3">{{ e.kind }}</td><td class="px-4 py-3">{{ e.entityType }} <span class="font-mono text-xs">{{ e.syncRef }}</span></td><td class="max-w-sm px-4 py-3 text-ink-2">{{ e.message }}</td><td class="px-4 py-3">{{ e.attempts }}</td><td class="whitespace-nowrap px-4 py-3">{{ stamp(e.lastAttemptAt) }}</td><td class="px-4 py-3">{{ e.resolvedAt ? `${stamp(e.resolvedAt)}: ${e.resolution}` : "—" }}</td>
            <td class="px-4 py-3"><RowActions :label="`Import issue #${e.id}`" :actions="[{ kind: 'resolve', label: 'Resolve', primary: true, show: !e.resolvedAt, run: () => resolveError(e) }]" /></td>
          </tr>
        </tbody>
      </table>
    </DataTable>

    <Drawer :open="!!detail" :title="`Package ${detail?.package?.manifestId || ''}`" @close="detail = null">
      <LoadState :loading="detailLoading" :error="detailError" :empty="!detail?.package?.status">
        <template v-if="detail?.package?.status">
          <Facts :rows="Object.entries(detail.package).filter(([, v]) => v !== null && typeof v !== 'object').map(([k, v]) => [k, String(v)])" />
          <h3 class="mt-5 text-sm font-semibold">Changes in this package</h3>
          <ul class="mt-2 space-y-1 text-sm"><li v-for="e in detail.entries" :key="e.id">#{{ e.id }} {{ e.entityType }} {{ e.operation }} <Badge :value="e.status" :tone="tone(e.status)" /> <span class="text-ink-2">{{ e.outcome || "" }}</span></li><li v-if="!detail.entries.length" class="text-ink-2">No local changes (a Production → Offline package).</li></ul>
          <template v-if="detail.receipt"><h3 class="mt-5 text-sm font-semibold">Receipt</h3><pre class="mt-2 max-h-80 overflow-auto rounded bg-paper-2 p-3 text-xs">{{ JSON.stringify(detail.receipt, null, 2) }}</pre></template>
        </template>
      </LoadState>
    </Drawer>
  </div>
</template>
