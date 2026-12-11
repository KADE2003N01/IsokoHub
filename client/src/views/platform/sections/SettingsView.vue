<script setup>
// Owner only. Platform settings: each change needs fresh two-factor and a reason, and is
// audited with the value before and after. Locked and read-only settings are shown, not editable.
import { ref, onMounted, computed } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";
import { when } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Badge from "../../../components/platform/Badge.vue";

const toast = useToast();
const settings = ref([]);
const error = ref("");
const loading = ref(false);
async function load() {
  loading.value = true;
  try {
    settings.value = (await platformApi.get("/settings")).data.settings;
  } catch (e) {
    error.value = platformError(e);
  } finally {
    loading.value = false;
  }
}
onMounted(load);
const groups = computed(() => [...new Set(settings.value.map((s) => s.group))].map((g) => ({ g, items: settings.value.filter((s) => s.group === g) })));
async function edit(s) {
  const field = s.type === "boolean" ? { key: "value", label: s.label, type: "select", options: [{ value: "true", label: "On" }, { value: "false", label: "Off" }], value: String(s.value), required: true } : s.type === "number" ? { key: "value", label: s.label, type: "number", value: String(s.value ?? ""), required: true, hint: `From ${s.min} to ${s.max}.` } : { key: "value", label: s.label, type: s.type === "email" ? "email" : "text", value: s.value || "", hint: s.max ? `At most ${s.max} characters. Empty = none.` : "Empty = none." };
  const res = await runAction({
    title: `Change “${s.label}”`,
    body: s.description,
    confirmLabel: "Save",
    fields: [field],
    request: (v) => platformApi.put(`/settings/${s.key}`, { value: s.type === "boolean" ? v.value === "true" : s.type === "number" ? Number(v.value) : v.value, reason: v.reason }),
  });
  if (res) {
    settings.value = res.settings;
    toast.success("Setting saved.");
  }
}
const show = (s) => (s.type === "boolean" ? (s.value ? "On" : "Off") : s.value === "" || s.value == null ? "(empty)" : String(s.value));
</script>

<template>
  <div>
    <PageHeader eyebrow="Owner only" title="Platform settings" description="Every change needs fresh two-factor and a reason, and is recorded in the audit log with the old and new value." />
    <LoadState :loading="loading" :error="error" :empty="!settings.length" @retry="load">
      <section v-for="grp in groups" :key="grp.g" class="mb-6">
        <h2 class="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">{{ grp.g }}</h2>
        <ul class="divide-y divide-line rounded-xl border border-line bg-card">
          <li v-for="s in grp.items" :key="s.key" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
            <div class="min-w-0 max-w-xl">
              <p class="font-medium">{{ s.label }}</p>
              <p class="text-xs text-muted">{{ s.description }}<template v-if="s.changed_at"> · changed {{ when(s.changed_at) }}</template></p>
            </div>
            <div class="flex items-center gap-2">
              <Badge :tone="s.type === 'boolean' ? (s.value ? 'good' : 'warn') : 'muted'">{{ show(s) }}</Badge>
              <button v-if="s.editable" class="btn btn-sm btn-outline" @click="edit(s)">Change</button>
              <span v-else class="text-xs text-muted">{{ s.locked ? "Locked" : "Read only" }}</span>
            </div>
          </li>
        </ul>
      </section>
    </LoadState>
  </div>
</template>
