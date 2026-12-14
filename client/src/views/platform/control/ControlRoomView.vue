<script setup>
// Owner Control Room: offline operations, synchronization, monitoring, investigations, storage,
// backups, audit and diagnostics in one place. Each tab loads only when opened (no polling; the
// Refresh buttons reload on request). The tab is kept in the address (?tab=) so it can be linked.
import { computed, defineAsyncComponent, onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import Badge from "../../../components/platform/Badge.vue";
import { usePlatformGet } from "../../../composables/usePlatformList.js";
import { api } from "./ops.js";

const TABS = [
  { key: "overview", label: "Overview", page: () => import("./OverviewTab.vue") },
  { key: "offline", label: "Offline operations", page: () => import("./OfflineTab.vue") },
  { key: "sync", label: "Synchronization", page: () => import("./SyncTab.vue") },
  { key: "monitoring", label: "Monitoring", page: () => import("./MonitoringTab.vue") },
  { key: "investigations", label: "Investigations", page: () => import("./InvestigationsTab.vue") },
  { key: "storage", label: "Storage", page: () => import("./StorageTab.vue") },
  { key: "backups", label: "Backup & recovery", page: () => import("./BackupsTab.vue") },
  { key: "audit", label: "Audit & reports", page: () => import("./AuditTab.vue") },
  { key: "diagnostics", label: "System diagnostics", page: () => import("./DiagnosticsTab.vue") },
];
const PAGES = Object.fromEntries(TABS.map((t) => [t.key, defineAsyncComponent(t.page)]));

const route = useRoute();
const router = useRouter();
const tab = computed({
  get: () => (PAGES[route.query.tab] ? route.query.tab : "overview"),
  set: (v) => router.replace({ query: { ...route.query, tab: v, ref: undefined } }),
});
const context = usePlatformGet(api("/context"));
onMounted(() => context.load());
const envTone = (e) => (e === "PRODUCTION" ? "bad" : e === "OFFLINE" ? "info" : "warn");
</script>

<template>
  <div>
    <PageHeader eyebrow="Owner" title="Control Room" description="Operate the platform online and offline: synchronization, monitoring and investigations, storage, backups and system health. Every change asks for a reason and is recorded in the audit log.">
      <div v-if="context.data" class="flex flex-wrap items-center gap-2 text-sm" aria-label="Environment">
        <Badge :value="context.data.environment" :tone="envTone(context.data.environment)" />
        <span class="font-mono text-xs text-ink-2">{{ context.data.database }} · {{ context.data.host }}</span>
        <span class="text-xs text-muted">sync role: {{ context.data.syncRole || "none" }}</span>
      </div>
      <p v-else-if="context.error" class="text-sm text-danger">{{ context.error }}</p>
    </PageHeader>
    <Tabs v-model="tab" :tabs="TABS" />
    <component :is="PAGES[tab]" :context="context.data" @open-tab="(t, q) => router.replace({ query: { tab: t, ...(q || {}) } })" />
  </div>
</template>
