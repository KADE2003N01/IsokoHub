<script setup>
// Offline operations: the state of the offline workspace and its working sessions.
import { onMounted } from "vue";
import { usePlatformGet, usePlatformList } from "../../../composables/usePlatformList.js";
import LoadState from "../../../components/platform/LoadState.vue";
import DataTable from "../../../components/platform/DataTable.vue";
import Facts from "../../../components/platform/Facts.vue";
import { stamp } from "../../../lib/format.js";
import { api, useAct } from "./ops.js";

const status = usePlatformGet(api("/offline"));
const sessions = usePlatformList(api("/offline/sessions"));
const act = useAct();
const load = () => Promise.all([status.load(), sessions.load(1)]);
onMounted(load);

const startSession = () => act({ title: "Start an offline working session", body: "Records who is working offline and the synchronization state now, so the next synchronization can be compared with it.", fields: [{ key: "notes", label: "Notes (optional)", type: "textarea" }], path: "/offline/sessions/start", success: "Session started.", reload: load });
const endSession = () => act({ title: "End the offline working session", body: "Records the synchronization state now and closes the session.", fields: [{ key: "notes", label: "Notes (optional)", type: "textarea" }], path: "/offline/sessions/end", success: (r) => `Session ended. ${r.pendingChanges} change(s) wait to be submitted.`, reload: load });
</script>

<template>
  <div class="space-y-5">
    <section class="card p-5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="font-semibold">Offline workspace</h2>
        <div class="flex gap-2">
          <button class="btn btn-sm btn-outline" @click="load">Refresh</button>
          <template v-if="status.data?.syncRole === 'OFFLINE'">
            <button v-if="!status.data.session" class="btn btn-sm bg-[#159B83] text-white hover:bg-[#12866f]" @click="startSession">Start session</button>
            <button v-else class="btn btn-sm btn-outline" @click="endSession">End session</button>
          </template>
        </div>
      </div>
      <LoadState :loading="status.loading" :error="status.error" :empty="!status.data" @retry="status.load()">
        <template v-if="status.data">
          <ul v-if="status.data.attention.length" class="mt-3 space-y-1 rounded-lg border border-[#F4A340]/40 bg-[#F4A340]/10 p-3 text-sm"><li v-for="n in status.data.attention" :key="n">{{ n }}</li></ul>
          <div class="mt-4"><Facts :rows="[
            ['Environment', `${status.data.environment} · ${status.data.database}`],
            ['Synchronization role', status.data.syncRole || 'none'],
            ['Working session', status.data.session ? `#${status.data.session.id} since ${stamp(status.data.session.startedAt)} (${status.data.session.operator})` : 'none open'],
            ['Last Production import', status.data.production.lastImport ? `${status.data.production.lastImport.manifest_id} · ${stamp(status.data.production.lastImport.imported_at)}` : 'never'],
            ['Production businesses mirrored', status.data.production.mirroredBusinesses],
            ['Local draft businesses', status.data.local.draftBusinesses],
            ['Local changes', Object.entries(status.data.local.outbox).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(' · ') || 'none'],
            ['Last submission', status.data.local.lastSubmission ? `${status.data.local.lastSubmission.manifest_id} · ${status.data.local.lastSubmission.status}` : 'none'],
            ['Latest verified backup', status.data.latestVerifiedBackup ? stamp(status.data.latestVerifiedBackup.created_at) : 'none'],
            ['Database migrations', `${status.data.migrations.status} (${status.data.migrations.applied}/${status.data.migrations.expected})`],
          ]" /></div>
        </template>
      </LoadState>
    </section>

    <DataTable :state="sessions" title="Working sessions" empty-text="No offline working sessions yet.">
      <table class="w-full min-w-[760px] text-left text-sm">
        <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted"><tr><th class="px-4 py-2.5">#</th><th class="px-4 py-2.5">Started</th><th class="px-4 py-2.5">Ended</th><th class="px-4 py-2.5">Operator</th><th class="px-4 py-2.5">Pending at start</th><th class="px-4 py-2.5">Pending at end</th><th class="px-4 py-2.5">Notes</th></tr></thead>
        <tbody>
          <tr v-for="s in sessions.items" :key="s.id" class="border-b border-line last:border-0">
            <td class="px-4 py-3">{{ s.id }}</td><td class="whitespace-nowrap px-4 py-3">{{ stamp(s.startedAt) }}</td><td class="whitespace-nowrap px-4 py-3">{{ s.endedAt ? stamp(s.endedAt) : "open" }}</td><td class="px-4 py-3">{{ s.operator || "—" }}</td>
            <td class="px-4 py-3">{{ s.atStart?.outbox?.PENDING ?? 0 }}</td><td class="px-4 py-3">{{ s.atEnd ? s.atEnd.outbox?.PENDING ?? 0 : "—" }}</td><td class="max-w-xs whitespace-pre-line px-4 py-3 text-ink-2">{{ s.notes || "—" }}</td>
          </tr>
        </tbody>
      </table>
    </DataTable>
  </div>
</template>
