<script setup>
// The business owner's team: invite employees by email, choose what each may do in this
// business, suspend, reinstate or remove them. Staff never get IsokoHub platform access.
import { ref, onMounted } from "vue";
import api, { errMsg } from "../../composables/useApi.js";
import { useToast } from "../../composables/useToast.js";
import { when } from "../../lib/format.js";
import RowActions from "../../components/platform/RowActions.vue";
import { confirmDialog } from "../../composables/useConfirm.js";

const toast = useToast();
const staff = ref(null);
const perms = ref({});
const error = ref("");
const form = ref({ email: "", title: "", permissions: [] });
const editing = ref(null); // member id whose permissions are being edited
const editPerms = ref([]);
const busy = ref(false);

async function load() {
  try {
    const { data } = await api.get("/vendor/staff");
    staff.value = data.staff;
    perms.value = data.permissions;
  } catch (e) {
    error.value = errMsg(e);
  }
}
onMounted(load);

async function run(fn, done) {
  busy.value = true;
  try {
    await fn();
    toast.success(typeof done === "function" ? done() : done);
    await load();
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    busy.value = false;
  }
}
// Report what really happened to the invitation email (offline/dev only capture it locally).
const inviteMessages = {
  brevo: "Invitation sent. It expires in 7 days.",
  console: "Invitation created. The email was not sent (captured on the server). It expires in 7 days.",
};
const invite = () => {
  let deliveredVia = null;
  return run(async () => {
    const { data } = await api.post("/vendor/staff", form.value);
    deliveredVia = data?.deliveredVia ?? null;
    form.value = { email: "", title: "", permissions: [] };
  }, () => inviteMessages[deliveredVia] || "Invitation created, but the email could not be sent. It expires in 7 days.");
};
const savePerms = (m) =>
  run(async () => {
    await api.patch(`/vendor/staff/${m.id}/permissions`, { permissions: editPerms.value });
    editing.value = null;
  }, "Permissions updated.");
async function act(m, what, label) {
  if (what === "remove" && !(await confirmDialog({ title: `Remove ${m.name || m.email} from your team?`, body: "They lose access immediately.", confirmLabel: "Remove from team", danger: true }))) return;
  run(() => api.post(`/vendor/staff/${m.id}/${what}`), label);
}
function edit(m) {
  editing.value = m.id;
  editPerms.value = [...m.permissions];
}
const TONE = { ACTIVE: "bg-forest-soft text-forest", INVITED: "bg-paper-2 text-ink-2", SUSPENDED: "bg-danger-soft text-danger", REMOVED: "bg-paper-2 text-muted" };
</script>

<template>
  <div class="space-y-6">
    <p v-if="error" class="rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>

    <form class="card space-y-4 p-5" @submit.prevent="invite">
      <div>
        <h2 class="text-lg font-semibold">Invite a team member</h2>
        <p class="text-sm text-ink-2">They sign in with their own IsokoHub account (the email you enter) and only see what you allow.</p>
      </div>
      <div class="grid gap-4 sm:grid-cols-2">
        <div><label class="label" for="tm-email">Email</label><input id="tm-email" v-model="form.email" type="email" class="field" required /></div>
        <div><label class="label" for="tm-title">Job title (optional)</label><input id="tm-title" v-model="form.title" class="field" maxlength="80" placeholder="e.g. Cashier" /></div>
      </div>
      <fieldset>
        <legend class="label">What they may do</legend>
        <div class="grid gap-2 sm:grid-cols-2">
          <label v-for="(label, key) in perms" :key="key" class="flex items-start gap-2 text-sm"><input v-model="form.permissions" type="checkbox" :value="key" class="mt-0.5" /> {{ label }}</label>
        </div>
      </fieldset>
      <button class="btn btn-primary" :disabled="busy || !form.permissions.length">Send invitation</button>
    </form>

    <section class="card p-5">
      <h2 class="text-lg font-semibold">Team</h2>
      <p v-if="staff && !staff.length" class="mt-2 text-sm text-muted">No team members yet.</p>
      <ul class="mt-3 divide-y divide-line">
        <li v-for="m in staff || []" :key="m.id" class="py-4">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0">
              <p class="font-medium">{{ m.name || m.email }} <span class="tag ml-1" :class="TONE[m.status]">{{ m.status.toLowerCase() }}</span></p>
              <p class="text-xs text-muted">{{ m.email }}<template v-if="m.title"> · {{ m.title }}</template> · invited {{ when(m.invitedAt) }}<template v-if="m.expiresAt"> · expires {{ when(m.expiresAt) }}</template></p>
              <p v-if="editing !== m.id" class="mt-1 text-xs text-ink-2">{{ m.permissions.map((p) => perms[p] || p).join(" · ") }}</p>
            </div>
            <RowActions v-if="m.status !== 'REMOVED'" align="end" :label="m.name || m.email" :actions="[
              { kind: 'manage', label: 'Permissions', primary: true, show: editing !== m.id, run: () => edit(m) },
              { kind: 'suspend', primary: true, show: m.status === 'ACTIVE', disabled: busy, run: () => act(m, 'suspend', 'Suspended.') },
              { kind: 'restore', label: 'Reinstate', primary: true, show: m.status === 'SUSPENDED', disabled: busy, run: () => act(m, 'reinstate', 'Reinstated.') },
              { kind: 'remove', label: 'Remove from team', primary: true, disabled: busy, run: () => act(m, 'remove', 'Removed from the team.') },
            ]" />
          </div>
          <div v-if="editing === m.id" class="mt-3 rounded-lg bg-paper-2 p-3">
            <div class="grid gap-2 sm:grid-cols-2">
              <label v-for="(label, key) in perms" :key="key" class="flex items-start gap-2 text-sm"><input v-model="editPerms" type="checkbox" :value="key" class="mt-0.5" /> {{ label }}</label>
            </div>
            <div class="mt-3 flex gap-2">
              <button class="btn btn-primary btn-sm" :disabled="busy || !editPerms.length" @click="savePerms(m)">Save</button>
              <button class="btn btn-ghost btn-sm" @click="editing = null">Cancel</button>
            </div>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>
