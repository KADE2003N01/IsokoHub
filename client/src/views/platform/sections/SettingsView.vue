<script setup>
// Owner only. Platform settings: each change needs fresh two-factor and a reason, and is
// audited with the value before and after. Locked and read-only settings are shown, not editable.
import { ref, onMounted, computed } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { when } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Badge from "../../../components/platform/Badge.vue";
import OnOffSwitch from "../../../components/ui/OnOffSwitch.vue";

const toast = useToast();
const platform = usePlatformStore();
// Security settings always need a written reason; the others are routine (optional while the
// owner's "Written reason optional for routine actions" switch is ON; the server decides).
// The server requires a reason for these groups too.
const reasonMode = (s) => (["Security", "Demo marketplace"].includes(s.group) ? true : "optional");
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
  const field = s.type === "boolean" ? { key: "value", label: s.label, type: "select", options: [{ value: "true", label: "On" }, { value: "false", label: "Off" }], value: String(s.value), required: true } : s.type === "ids" ? { key: "value", label: s.label, type: "text", value: (s.value || []).join(", "), hint: `Account ids separated by commas, at most ${s.max}. Empty = none.` } : s.type === "number" ? { key: "value", label: s.label, type: "number", value: String(s.value ?? ""), required: true, hint: `From ${s.min} to ${s.max}.` } : { key: "value", label: s.label, type: s.type === "email" ? "email" : "text", value: s.value || "", hint: s.max ? `At most ${s.max} characters. Empty = none.` : "Empty = none." };
  const res = await runAction({
    title: `Change “${s.label}”`,
    body: s.description,
    reason: reasonMode(s),
    confirmLabel: "Save",
    fields: [field],
    request: (v) => platformApi.put(`/settings/${s.key}`, { value: s.type === "boolean" ? v.value === "true" : s.type === "number" ? Number(v.value) : v.value, reason: v.reason }),
  });
  if (res) {
    settings.value = res.settings;
    toast.success("Setting saved.");
  }
}
// On/off settings: the shared on/off switch. It moves only after the change is confirmed and saved.
// Like every change here it still asks for a reason and fresh two-factor, and is audited.
async function toggle(s) {
  const next = !s.value;
  const res = await runAction({
    title: `Turn ${next ? "ON" : "OFF"} “${s.label}”`,
    body: s.description,
    confirmLabel: next ? "Turn ON" : "Turn OFF",
    reason: reasonMode(s),
    danger: !next,
    request: (v) => platformApi.put(`/settings/${s.key}`, { value: next, reason: v.reason }),
  });
  if (res) {
    settings.value = res.settings;
    toast.success(`${s.label}: ${next ? "ON" : "OFF"}.`);
    if (s.key === "audit.routine_reason_optional") platform.loadMe(); // the reason boxes follow the new value
  }
}

// Account-type checkboxes ("roles" settings): ticked locally, then saved together.
const roleDraft = ref({});
const draftOf = (s) => roleDraft.value[s.key] ?? s.value ?? [];
function tickRole(s, role, on) {
  const now = draftOf(s).filter((r) => r !== role);
  roleDraft.value = { ...roleDraft.value, [s.key]: on ? [...now, role] : now };
}
const rolesChanged = (s) => roleDraft.value[s.key] && [...roleDraft.value[s.key]].sort().join() !== [...(s.value || [])].sort().join();
const roleLabels = (s, list) => s.options.filter((o) => list.includes(o.value)).map((o) => o.label).join(", ") || "none";
async function saveRoles(s) {
  const value = draftOf(s);
  const res = await runAction({
    title: `Change “${s.label}”`,
    body: `New selection: ${roleLabels(s, value)}.`,
    reason: reasonMode(s),
    confirmLabel: "Save",
    request: (v) => platformApi.put(`/settings/${s.key}`, { value, reason: v.reason }),
  });
  if (res) {
    settings.value = res.settings;
    const { [s.key]: _done, ...rest } = roleDraft.value;
    roleDraft.value = rest;
    toast.success("Setting saved.");
  }
}
const show = (s) => (s.type === "boolean" ? (s.value ? "ON" : "OFF") : s.type === "roles" ? roleLabels(s, s.value || []) : s.type === "ids" ? (s.value?.length ? `${s.value.length} account${s.value.length === 1 ? "" : "s"}` : "(none)") : s.value === "" || s.value == null ? "(empty)" : String(s.value));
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
            <div class="flex flex-wrap items-center gap-2">
              <OnOffSwitch v-if="s.type === 'boolean'" class="min-w-[8.5rem]" variant="panel" :model-value="!!s.value" on-text="ON" off-text="OFF" :aria-label="s.label" :disabled="!s.editable" @update:model-value="toggle(s)" />
              <Badge v-else-if="s.type !== 'roles'" tone="muted">{{ show(s) }}</Badge>
              <template v-if="s.editable && s.type === 'roles'">
                <label v-for="o in s.options" :key="o.value" class="flex cursor-pointer items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-sm">
                  <input type="checkbox" class="h-4 w-4 accent-[#159B83]" :checked="draftOf(s).includes(o.value)" @change="tickRole(s, o.value, $event.target.checked)" />
                  {{ o.label }}
                </label>
                <button class="btn btn-sm btn-primary" :disabled="!rolesChanged(s)" @click="saveRoles(s)">Save</button>
              </template>
              <button v-else-if="s.editable && s.type !== 'boolean'" class="btn btn-sm btn-outline" @click="edit(s)">Change</button>
              <span v-else-if="!s.editable" class="text-xs text-muted">{{ s.locked ? "Locked" : "Read only" }}</span>
            </div>
          </li>
        </ul>
      </section>
    </LoadState>
  </div>
</template>
