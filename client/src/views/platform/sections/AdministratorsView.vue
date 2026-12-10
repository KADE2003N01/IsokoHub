<script setup>
// Owner only. Administrators: appointment (direct), onboarding progress, activation,
// responsibilities, suspension/restore/revocation, sessions, 2FA reset (one-time PIN shown
// once), password reset and history. Revoked appointments are final.
import { ref, onMounted, computed } from "vue";
import { useRoute } from "vue-router";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { PERMISSION_LABELS, EMPLOYMENT_TYPES } from "../../../lib/platformPermissions.js";
import { useToast } from "../../../composables/useToast.js";
import { when } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Drawer from "../../../components/platform/Drawer.vue";
import Facts from "../../../components/platform/Facts.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import Modal from "../../../components/ui/Modal.vue";

const toast = useToast();
const admins = ref([]);
const resp = ref([]);
const invitations = ref([]);
const loading = ref(false);
const error = ref("");
const filter = ref("");
async function load() {
  loading.value = true;
  error.value = "";
  try {
    const [a, r, i] = await Promise.all([platformApi.get("/admins"), platformApi.get("/admins/responsibilities"), platformApi.get("/admins/invitations")]);
    admins.value = a.data.admins;
    resp.value = r.data.responsibilities;
    invitations.value = i.data.invitations || [];
  } catch (e) {
    error.value = platformError(e);
  } finally {
    loading.value = false;
  }
}
// ?open=<id> opens that administrator (e.g. from a recruitment application's "Open in Administrators").
const route = useRoute();
onMounted(() => {
  load();
  if (Number(route.query.open) > 0) show(Number(route.query.open));
});
const shown = computed(() => (filter.value ? admins.value.filter((a) => a.status === filter.value) : admins.value));
const counts = computed(() => Object.fromEntries(["PENDING_ONBOARDING", "ACTIVE", "SUSPENDED", "REVOKED"].map((s) => [s, admins.value.filter((a) => a.status === s).length])));

const open = ref(null);
const tab = ref("profile");
const history = ref(null);
async function show(id) {
  tab.value = "profile";
  history.value = null;
  try {
    open.value = (await platformApi.get(`/admins/${id}`)).data.admin;
  } catch (e) {
    toast.error(platformError(e));
  }
}
async function loadHistory() {
  tab.value = "history";
  if (history.value) return;
  try {
    history.value = (await platformApi.get(`/admins/${open.value.id}/audit`)).data;
  } catch (e) {
    history.value = { items: [], actions: [], error: platformError(e) };
  }
}

const respOptions = computed(() => resp.value.map((r) => ({ value: r.key, label: `${r.name} — ${r.permissions.length} permissions` })));
const permissionOptions = computed(() => Object.entries(PERMISSION_LABELS).map(([value, label]) => ({ value, label })));
const invitationStateLabel = (status) => ({ PENDING: "Pending", ACCEPTED: "Accepted", EXPIRED: "Expired", REVOKED: "Revoked", NONE: "No invitation" }[status] || status || "Unknown");
const emailStateLabel = (status) => ({
  UNKNOWN: "Historical status unavailable",
  CREATED: "Created; not sent yet",
  SENDING: "Sending",
  ACCEPTED_BY_PROVIDER: "Accepted by Brevo; delivery unconfirmed",
  NOT_SENT: "Not sent (development console)",
  FAILED: "Failed to send",
}[status] || status || "Unknown");
function showInvitationDelivery(invitation, label) {
  if (invitation?.emailStatus === "ACCEPTED_BY_PROVIDER") {
    toast.success(`${label}: Brevo accepted the email. Inbox delivery is not confirmed.`);
  } else if (invitation?.emailStatus === "FAILED") {
    toast.error(`${label}: email failed${invitation.emailErrorCode ? ` (${invitation.emailErrorCode})` : ""}. Review the status and resend after fixing email configuration.`);
  } else {
    toast.error(`${label}: no email was sent. Development console mode does not deliver email.`);
  }
}
async function appoint() {
  const res = await runAction({
    title: "Appoint an administrator",
    body: "Creates a NEW, dedicated platform account (separate email) linked to the person's existing customer or vendor account, which is not changed. The email link verifies their mailbox and lets them create a password. They then enroll two-factor and acknowledge recovery codes; only then can you activate them. The portal reports provider acceptance separately from confirmed inbox delivery.",
    confirmLabel: "Appoint",
    fields: [
      { key: "from", label: "Existing customer or vendor account (id or email)", required: true },
      { key: "platformEmail", label: "New platform email (must be different)", type: "email", required: true },
      { key: "employmentType", label: "Employment type", type: "select", options: EMPLOYMENT_TYPES, required: true },
      { key: "title", label: "Job title", placeholder: "Platform Administrator" },
      { key: "responsibilities", label: "Responsibilities", type: "multi", options: respOptions.value, hint: "You can combine responsibility presets. Select at least one responsibility or individual permission." },
      { key: "permissions", label: "Additional individual permissions", type: "multi", options: permissionOptions.value, hint: "Optional grants are combined with responsibility permissions. Owner-only powers are never assignable." },
    ],
    request: (v) => platformApi.post("/admins/appointments", { ...v, source: "DIRECT" }),
  });
  if (!res) return;
  showInvitationDelivery(res.invitation, `Invitation for ${res.invitation?.recipient || "the new administrator"}`);
  await load();
  show(res.admin.id);
}

const pin = ref(null); // one-time enrolment PIN after a 2FA reset, shown once
async function act(kind, extra = {}) {
  const a = open.value;
  const specs = {
    activate: { title: `Activate ${a.name}`, body: "Onboarding is complete. Activation lets them sign in with the responsibilities shown.", confirmLabel: "Activate", path: "activate" },
    resend: { title: "Send a new onboarding link", body: "The previous link stops working.", confirmLabel: "Send new link", path: "invitation/resend" },
    suspend: { title: `Suspend ${a.name}`, body: "Their sessions end now and they can't sign in until restored.", confirmLabel: "Suspend", danger: true, path: "suspend" },
    restore: { title: `Restore ${a.name}`, body: "They can sign in again with their existing two-factor.", confirmLabel: "Restore", path: "restore" },
    revoke: {
      title: a.status === "PENDING_ONBOARDING" && !a.onboarding.invitationAccepted ? `Revoke ${a.name}'s invitation` : `Permanently revoke ${a.name}`,
      body: "This permanently revokes the appointment and invalidates any unused onboarding link. It cannot be restored; history is kept. To work with this person again, make a new appointment.",
      confirmLabel: a.status === "PENDING_ONBOARDING" && !a.onboarding.invitationAccepted ? "Revoke invitation" : "Revoke permanently",
      danger: true,
      path: "revoke",
    },
    sessions: { title: `End ${a.name}'s sessions`, body: "Every Admin Portal session of this administrator ends.", confirmLabel: "End sessions", path: "sessions/end" },
    reset2fa: { title: `Reset ${a.name}'s two-factor`, body: "Removes their authenticator, recovery codes and security keys, ends their sessions and gives you a one-time enrolment PIN (30 minutes) to pass to them over a trusted channel.", confirmLabel: "Reset two-factor", danger: true, path: "2fa/reset" },
    password: { title: `Send ${a.name} a password reset`, body: "A reset code goes to their platform email. Two-factor stays required.", confirmLabel: "Send reset email", path: "password-reset" },
    addResp: { title: "Add a responsibility", confirmLabel: "Add", path: "responsibilities", fields: [{ key: "key", label: "Responsibility", type: "select", options: respOptions.value.filter((o) => !a.responsibilities.some((r) => r.key === o.value)), required: true }] },
  };
  const s = specs[kind];
  const res = await runAction({ ...s, request: (v) => platformApi.post(`/admins/${a.id}/${s.path}`, { ...v, ...extra }) });
  if (!res) return;
  if (res.enrollmentPin) pin.value = res.enrollmentPin;
  if (kind === "resend") showInvitationDelivery(res.invitation, `Invitation for ${a.email}`);
  else toast.success(res.message || "Done.");
  await Promise.all([show(a.id), load()]);
}
async function removeResp(r) {
  const a = open.value;
  const res = await runAction({
    title: `Remove “${r.name}”`,
    body: "Permissions that another responsibility or an individual grant still gives are kept; the others stop on the administrator's next request.",
    confirmLabel: "Remove",
    danger: true,
    request: (v) => platformApi.delete(`/admins/${a.id}/responsibilities/${r.key}`, { data: v }),
  });
  if (!res) return;
  toast.success("Responsibility removed.");
  await Promise.all([show(a.id), load()]);
}
</script>

<template>
  <div>
    <PageHeader eyebrow="Owner only" title="Administrators" description="Every administrator has a dedicated platform account, explicit responsibilities and two-factor. Only you can appoint, activate, change or revoke them.">
      <button class="btn bg-[#159B83] text-white hover:bg-[#12866f]" @click="appoint">Appoint administrator</button>
    </PageHeader>
    <Tabs
      v-model="filter"
      :tabs="[{ key: '', label: 'All', count: admins.length }, { key: 'PENDING_ONBOARDING', label: 'Onboarding', count: counts.PENDING_ONBOARDING }, { key: 'ACTIVE', label: 'Active', count: counts.ACTIVE }, { key: 'SUSPENDED', label: 'Suspended', count: counts.SUSPENDED }, { key: 'REVOKED', label: 'Revoked', count: counts.REVOKED }]"
    />
    <LoadState :loading="loading" :error="error" :empty="!shown.length" empty-text="No administrators here." @retry="load">
      <div class="grid gap-3 md:grid-cols-2">
        <button v-for="a in shown" :key="a.id" class="rounded-xl border border-line bg-card p-4 text-left hover:border-[#159B83]/60" @click="show(a.id)">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <p class="truncate font-semibold">{{ a.name }}</p>
              <p class="truncate text-xs text-muted">{{ a.email }}</p>
              <p><span v-if="a.userRef" class="font-mono text-xs text-muted">User Reference: <span class="font-semibold text-ink">{{ a.userRef }}</span></span></p>
            </div>
            <Badge :value="a.status" />
          </div>
          <p class="mt-2 text-sm text-ink-2">{{ a.responsibilities.map((r) => r.name).join(", ") || (a.grants.length ? "Individual permissions only" : "No responsibilities") }}</p>
          <p class="mt-1 text-xs text-muted">
            {{ a.employment?.title || "—" }} · 2FA {{ a.security.twoFactorEnabled ? "on" : "off" }} · {{ a.security.recoveryCodesLeft }} codes<template v-if="a.security.securityKeys"> · {{ a.security.securityKeys }} keys</template>
            <template v-if="a.onboarding.readyForActivation"> · <strong class="text-[#c27716]">ready for activation</strong></template>
          </p>
          <p v-if="a.invitation" class="mt-1 text-xs text-muted">
            Invitation {{ invitationStateLabel(a.invitation.status) }} · {{ emailStateLabel(a.invitation.emailStatus) }}
          </p>
        </button>
      </div>
    </LoadState>

    <section class="mt-8">
      <h2 class="text-lg font-semibold">Invitation history</h2>
      <p class="mt-1 text-sm text-muted">Brevo acceptance means the provider accepted the message; it does not confirm delivery to the inbox. Check Brevo Transactional Logs using the message ID for delivery or bounce details.</p>
      <div v-if="invitations.length" class="mt-3 overflow-x-auto rounded-xl border border-line bg-card">
        <table class="w-full min-w-[760px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2 text-xs uppercase text-muted">
            <tr><th class="px-3 py-2">Recipient</th><th class="px-3 py-2">Appointment</th><th class="px-3 py-2">Invitation</th><th class="px-3 py-2">Email status</th><th class="px-3 py-2">Expires</th><th class="px-3 py-2">Provider ID</th><th class="px-3 py-2"></th></tr>
          </thead>
          <tbody>
            <tr v-for="inv in invitations" :key="inv.id" class="border-b border-line last:border-0">
              <td class="px-3 py-2">{{ inv.email }}</td>
              <td class="px-3 py-2">{{ inv.adminName || "Account unavailable" }}<span v-if="inv.adminStatus" class="block text-xs text-muted">{{ inv.adminStatus }}</span></td>
              <td class="px-3 py-2">{{ invitationStateLabel(inv.status) }}</td>
              <td class="px-3 py-2">{{ emailStateLabel(inv.emailStatus) }}<span v-if="inv.emailErrorCode" class="block text-xs text-danger">{{ inv.emailErrorCode }}</span></td>
              <td class="px-3 py-2">{{ when(inv.expiresAt) }}</td>
              <td class="px-3 py-2 font-mono text-xs">{{ inv.providerMessageId || "—" }}</td>
              <td class="px-3 py-2"><button v-if="inv.adminId" class="link text-sm" @click="show(inv.adminId)">Manage</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="mt-3 text-sm text-muted">No invitations yet.</p>
    </section>

    <Drawer :open="!!open" :title="open?.name" @close="open = null">
      <template v-if="open">
        <div class="mb-4 flex flex-wrap items-center gap-2"><Badge :value="open.status" /><span class="text-sm text-muted">{{ open.email }}</span><span v-if="open.userRef" class="font-mono text-xs text-muted">User Reference: <span class="font-semibold text-ink">{{ open.userRef }}</span></span></div>
        <Tabs :model-value="tab" :tabs="[{ key: 'profile', label: 'Profile' }, { key: 'permissions', label: 'Permissions', count: open.permissions.length }, { key: 'history', label: 'History' }]" @update:model-value="(v) => (v === 'history' ? loadHistory() : (tab = v))" />
        <template v-if="tab === 'profile'">
          <div v-if="open.status === 'PENDING_ONBOARDING'" class="mb-5 rounded-lg border border-[#F4A340]/50 bg-[#F4A340]/10 p-4 text-sm">
            <p class="font-semibold">Onboarding</p>
            <ul class="mt-2 space-y-1">
              <li>{{ open.onboarding.invitationAccepted ? "✓" : "○" }} Invitation accepted, password set</li>
              <li>{{ open.onboarding.twoFactorEnrolled ? "✓" : "○" }} Two-factor set up</li>
              <li>{{ open.onboarding.recoveryCodesAcknowledged ? "✓" : "○" }} Recovery codes confirmed</li>
            </ul>
          </div>
          <div v-if="open.invitation" class="mb-5 rounded-lg border border-line bg-paper-2 p-4 text-sm">
            <p class="font-semibold">Invitation: {{ invitationStateLabel(open.invitation.status) }}</p>
            <p class="mt-1">Email: {{ emailStateLabel(open.invitation.emailStatus) }}</p>
            <p v-if="open.invitation.emailErrorCode" class="mt-1 text-danger">Provider error: {{ open.invitation.emailErrorCode }}</p>
            <p v-if="open.invitation.providerMessageId" class="mt-1 break-all font-mono text-xs">Brevo message ID: {{ open.invitation.providerMessageId }}</p>
            <p class="mt-1 text-xs text-muted">Expires {{ when(open.invitation.expiresAt) }}. Provider acceptance is not proof of inbox delivery.</p>
          </div>
          <Facts
            :rows="[
              ['Appointment', `${open.appointment.source.replace('_', ' ').toLowerCase()} · ${when(open.appointment.appointedAt)}`], ['Appointed by', open.appointment.appointedBy?.name],
              ['Reason', open.appointment.reason], ['Linked marketplace account', open.appointment.linkedAccount && `${open.appointment.linkedAccount.name} (${open.appointment.linkedAccount.role.toLowerCase()} #${open.appointment.linkedAccount.id})`],
              ['Employment', open.employment && `${open.employment.title} · ${open.employment.type.toLowerCase()}`], ['Activated', open.onboarding.activatedAt && `${when(open.onboarding.activatedAt)}${open.onboarding.activatedBy ? ` by ${open.onboarding.activatedBy.name}` : ''}`],
              ['Two-factor', open.security.twoFactorEnabled ? `On since ${when(open.security.twoFactorEnabledAt)}` : 'Off'], ['Recovery codes left', open.security.recoveryCodesLeft],
              ['Security keys', open.security.securityKeys], ['Enrolment PIN pending', open.security.enrollmentPinPending ? 'Yes' : 'No'], ['Codes locked', open.security.codesLocked ? 'Yes (too many wrong codes)' : 'No'],
            ]"
          />
        </template>
        <template v-else-if="tab === 'permissions'">
          <h3 class="text-sm font-semibold">Responsibilities</h3>
          <ul class="mt-2 space-y-2">
            <li v-for="r in open.responsibilities" :key="r.key" class="flex items-start justify-between gap-3 rounded-lg border border-line p-3 text-sm">
              <span><strong>{{ r.name }}</strong><br /><span class="text-xs text-muted">{{ r.permissions.join(", ") }}</span></span>
              <button v-if="open.status !== 'REVOKED'" class="btn btn-sm btn-ghost text-danger" @click="removeResp(r)">Remove</button>
            </li>
            <li v-if="!open.responsibilities.length" class="text-sm text-muted">None.</li>
          </ul>
          <button v-if="open.status !== 'REVOKED'" class="btn btn-sm btn-outline mt-3" @click="act('addResp')">Add responsibility</button>
          <h3 class="mt-6 text-sm font-semibold">Individual grants</h3>
          <p class="text-sm text-ink-2">{{ open.grants.join(", ") || "None." }}</p>
          <h3 class="mt-6 text-sm font-semibold">Effective permissions</h3>
          <ul class="mt-2 grid gap-1.5 text-sm">
            <li v-for="p in open.permissions" :key="p" class="flex gap-2"><span class="text-[#159B83]">✓</span>{{ PERMISSION_LABELS[p] || p }}</li>
          </ul>
        </template>
        <template v-else>
          <p v-if="!history" class="text-sm text-muted">Loading…</p>
          <p v-else-if="history.error" class="text-sm text-danger">{{ history.error }}</p>
          <template v-else>
            <h3 class="text-sm font-semibold">Changes to this administrator</h3>
            <ul class="mt-2 space-y-2 text-sm">
              <li v-for="h in history.items" :key="h.id" class="rounded-lg border border-line px-3 py-2"><p class="font-medium">{{ h.action }}</p><p class="text-xs text-muted">{{ when(h.at) }} · {{ h.actorLabel || h.actorRole }}<template v-if="h.reason"> · “{{ h.reason }}”</template></p></li>
            </ul>
            <h3 class="mt-6 text-sm font-semibold">Their actions</h3>
            <ul class="mt-2 space-y-2 text-sm">
              <li v-for="h in history.actions" :key="h.id" class="rounded-lg border border-line px-3 py-2"><p class="font-medium">{{ h.action }}</p><p class="text-xs text-muted">{{ when(h.at) }} · {{ h.targetType }} #{{ h.targetId }}</p></li>
              <li v-if="!history.actions.length" class="text-muted">None recorded.</li>
            </ul>
          </template>
        </template>
      </template>
      <template #actions>
        <template v-if="open">
          <template v-if="open.status === 'PENDING_ONBOARDING'">
            <button class="btn btn-sm bg-[#159B83] text-white hover:bg-[#12866f] disabled:opacity-50" :disabled="!open.onboarding.readyForActivation" @click="act('activate')">Activate</button>
            <button v-if="!open.onboarding.invitationAccepted" class="btn btn-sm btn-outline" @click="act('resend')">Resend invitation</button>
          </template>
          <button v-if="open.status === 'ACTIVE'" class="btn btn-sm btn-danger" @click="act('suspend')">Suspend</button>
          <button v-if="open.status === 'SUSPENDED'" class="btn btn-sm btn-outline" @click="act('restore')">Restore</button>
          <template v-if="['ACTIVE', 'SUSPENDED'].includes(open.status)">
            <button class="btn btn-sm btn-outline" @click="act('sessions')">End sessions</button>
            <button class="btn btn-sm btn-outline" @click="act('reset2fa')">Reset two-factor</button>
            <button class="btn btn-sm btn-outline" @click="act('password')">Send password reset</button>
          </template>
          <button v-if="open.status !== 'REVOKED'" class="btn btn-sm btn-ghost text-danger" @click="act('revoke')">{{ open.status === 'PENDING_ONBOARDING' && !open.onboarding.invitationAccepted ? "Revoke invitation" : "Revoke permanently" }}</button>
        </template>
      </template>
    </Drawer>

    <Modal :open="!!pin" title="One-time enrolment PIN" width="max-w-sm" @close="pin = null">
      <p class="text-sm text-ink-2">Give this PIN to the administrator over a channel you trust (in person or a phone number you already knew). It's shown once, works once and expires in 30 minutes.</p>
      <p class="num mt-4 select-all rounded-lg bg-paper-2 py-3 text-center text-2xl tracking-widest">{{ pin }}</p>
      <template #footer><button class="btn bg-[#159B83] text-white" @click="pin = null">I've passed it on</button></template>
    </Modal>
  </div>
</template>
