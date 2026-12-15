<script setup>
import { ref, onMounted } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";
import { stamp } from "../../../lib/format.js";
import LoadState from "../../../components/platform/LoadState.vue";

const toast = useToast();
const loading = ref(true);
const error = ref("");
const saving = ref(false);
const form = ref({ eyebrow: "", title: "", description: "", points: ["", "", ""] });
const changedAt = ref(null);
const copy = (v) => ({ ...v, points: [...(v.points || [])] });

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const { data } = await platformApi.get("/website/admin-portal");
    form.value = copy(data);
    changedAt.value = data.changedAt;
  } catch (e) {
    error.value = platformError(e);
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function save() {
  saving.value = true;
  const res = await runAction({
    title: "Update Admin Portal copy",
    reason: "optional",
    body: "This text appears in the sidebar on the Admin Portal sign-in and password recovery pages.",
    confirmLabel: "Publish copy",
    request: (v) => platformApi.put("/website/admin-portal", { ...copy(form.value), reason: v.reason || "" }),
  });
  saving.value = false;
  if (res) {
    form.value = copy(res);
    changedAt.value = res.changedAt;
    toast.success("Admin Portal copy updated.");
  }
}
</script>

<template>
  <LoadState :loading="loading" :error="error" :empty="false" @retry="load">
    <form class="max-w-3xl rounded-xl border border-line bg-card p-5" @submit.prevent="save">
      <p class="mb-4 text-sm leading-relaxed text-ink-2">Edit the sidebar text shown on both Admin Portal pages. To replace the recovery page photo, use <strong>Website → Site images → Admin Portal recovery page</strong>.</p>
      <div class="grid gap-4 sm:grid-cols-2">
        <label class="label">Eyebrow<input v-model="form.eyebrow" class="field mt-1" maxlength="48" /></label>
        <label class="label">Title<input v-model="form.title" class="field mt-1" maxlength="70" /></label>
      </div>
      <label class="label mt-4 block">Description<textarea v-model="form.description" class="field mt-1 min-h-20" maxlength="180" /></label>
      <label v-for="(_, i) in form.points" :key="i" class="label mt-4 block">Sidebar point {{ i + 1 }}<textarea v-model="form.points[i]" class="field mt-1 min-h-16" maxlength="150" /></label>
      <div class="mt-5 flex items-center justify-between gap-3">
        <p v-if="changedAt" class="text-xs text-muted">Last changed {{ stamp(changedAt) }}</p>
        <span v-else />
        <button class="btn btn-primary" type="submit" :disabled="saving">{{ saving ? "Saving…" : "Publish changes" }}</button>
      </div>
    </form>
  </LoadState>
</template>
