<script setup>
import BulkBar from "../../../components/platform/BulkBar.vue";
import BulkButton from "../../../components/platform/BulkButton.vue";
import SelectBox from "../../../components/platform/SelectBox.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import { runBulk, reportBulk, useSelection } from "../../../lib/bulkActions.js";
import HistorySection from "../../../components/platform/HistorySection.vue";
// Owner only. Administrators: appointment (direct), onboarding progress, activation,
// responsibilities, suspension/restore/revocation, sessions, 2FA reset (one-time PIN shown
// once), password reset and history. Revoked appointments are final.
import { ref, reactive, watch, onMounted, computed } from "vue";
import { PAGE_SIZES } from "../../../composables/usePlatformList.js";
import { useRoute } from "vue-router";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { PERMISSION_LABELS, EMPLOYMENT_TYPES } from "../../../lib/platformPermissions.js";
import { useToast } from "../../../composables/useToast.js";
import { deleteAccount } from "../../../lib/deleteAccount.js";
import { HINT, isSelf, guard } from "../../../lib/rowGuard.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { when } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Badge from "../../../components/platform/Badge.vue";
import AccountIdentity from "../../../components/platform/AccountIdentity.vue";
import DataTable from "../../../components/platform/DataTable.vue";
import PersonCell from "../../../components/platform/PersonCell.vue";
import { usePresence } from "../../../composables/usePresence.js";
import Drawer from "../../../components/platform/Drawer.vue";
import Facts from "../../../components/platform/Facts.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import Modal from "../../../components/ui/Modal.vue";

/** `embedded`: shown as a tab inside People (no page header of its own). */
defineProps({ embedded: { type: Boolean, default: false } });
const toast = useToast();
const admins = ref([]);
const resp = ref([]);
const invitations = ref([]);
const loading = ref(false);
const error = ref("");
const filter = ref("");
/** Every administrator: the server pages its answer (100 at most per request). */
async function loadAllAdmins() {
  const all = [];
  for (let page = 1; ; page++) {
    const { data } = await platformApi.get("/admins", { params: { page, pageSize: 100 } });
    all.push(...data.admins);
    if (page >= data.pages) return all;
  }
}
// Invitation history is fetched only once someone opens it (it's for audits, not every day).
const invitationsWanted = ref(false);
const invitationsLoading = ref(false);
const invitationsError = ref("");
async function loadInvitations() {
  invitationsLoading.value = true;
  invitationsError.value = "";
  try {
    invitations.value = (await platformApi.get("/admins/invitations")).data.invitations || [];
  } catch (e) {
    invitationsError.value = platformError(e);
  } finally {
    invitationsLoading.value = false;
  }
}
function openInvitations() {
  if (invitationsWanted.value) return;
  invitationsWanted.value = true;
  loadInvitations();
}
async function load() {
  loading.value = true;
  error.value = "";
  try {
    const [a, r] = await Promise.all([loadAllAdmins(), platformApi.get("/admins/responsibilities"), invitationsWanted.value ? loadInvitations() : null]);
    admins.value = a;
    resp.value = r.data.responsibilities;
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
// Search: any word typed must appear in the name, job title, Account ID, emails or responsibilities.
const q = ref("");
const haystack = (a) => [a.name, a.employment?.title, a.userRef, a.signinEmail, a.workEmail, a.pendingSigninEmail, ...a.responsibilities.map((r) => r.name)].filter(Boolean).join(" ").toLowerCase();
const shown = computed(() => {
  const words = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return admins.value.filter((a) => (!filter.value || a.status === filter.value) && words.every((w) => haystack(a).includes(w)));
});
// Paged in the browser (all administrators are loaded): the same controls as the other tables.
const pageSize = ref(savedRows());
const page = ref(1);
function savedRows() {
  try {
    const n = Number(localStorage.getItem("isokohub.rows:/admins"));
    return PAGE_SIZES.includes(n) ? n : 25;
  } catch {
    return 25;
  }
}
watch([filter, q], () => (page.value = 1));
const table = reactive({
  items: computed(() => shown.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value)),
  total: computed(() => shown.value.length),
  page,
  pages: computed(() => Math.max(1, Math.ceil(shown.value.length / pageSize.value))),
  pageSize,
  loading,
  error,
  load: (p) => (typeof p === "number" ? (page.value = p) : load()),
  setPageSize: (n) => {
    pageSize.value = n;
    page.value = 1;
    try {
      localStorage.setItem("isokohub.rows:/admins", String(n));
    } catch {
      /* storage unavailable */
    }
  },
});
const live = usePresence(() => table.items);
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
// The appointee opened their setup page from the Candidate Portal: no email involved.
const PORTAL = "CANDIDATE_PORTAL";
const emailStateLabel = (status, code) => (code === PORTAL ? "Opened by the appointee in their Candidate Portal (no email needed)" : ({
  UNKNOWN: "Historical status unavailable",
  CREATED: "Created; not sent yet",
  SENDING: "Sending",
  ACCEPTED_BY_PROVIDER: "Accepted by Brevo; delivery unconfirmed",
  NOT_SENT: "Not sent (development console)",
  FAILED: "Failed to send",
}[status] || status || "Unknown"));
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
    resend: { reason: "optional", title: "Send a new onboarding link", body: "The previous link stops working.", confirmLabel: "Send new link", path: "invitation/resend" },
    suspend: { title: `Suspend ${a.name}`, body: "Their sessions end now and they can't sign in until restored.", confirmLabel: "Suspend", danger: true, path: "suspend" },
    restore: { title: `Restore ${a.name}`, body: "They can sign in again with their existing two-factor.", confirmLabel: "Restore", path: "restore" },
    revoke: {
      title: a.status === "PENDING_ONBOARDING" && !a.onboarding.invitationAccepted ? `Revoke ${a.name}'s invitation` : `Permanently revoke ${a.name}`,
      body: "This permanently revokes the appointment and invalidates any unused onboarding link. It cannot be restored; history is kept. To work with this person again, make a new appointment.",
      confirmLabel: a.status === "PENDING_ONBOARDING" && !a.onboarding.invitationAccepted ? "Revoke invitation" : "Revoke permanently",
      danger: true,
      path: "revoke",
    },
    sessions: { reason: "optional", title: `End ${a.name}'s sessions`, body: "Every Admin Portal session of this administrator ends.", confirmLabel: "End sessions", path: "sessions/end" },
    require2fa: { title: `Require sensitive-action two-factor for ${a.name}`, body: "Turns their sensitive-action two-factor prompts back on. Sign-in two-factor remains required either way. This does not end their sessions; use End sessions separately if you suspect account compromise.", confirmLabel: "Require two-factor", danger: true, path: "security/action-2fa/require" },
    reset2fa: { title: `Reset ${a.name}'s two-factor`, body: "Removes their authenticator, recovery codes and security keys, ends their sessions and gives you a one-time enrolment PIN (30 minutes) to pass to them over a trusted channel.", confirmLabel: "Reset two-factor", danger: true, path: "2fa/reset" },
    confirmEmail: { title: `Confirm ${a.name}'s email`, body: `Marks ${a.email || `Account ID ${a.userRef}`} as confirmed without a confirmation email. Do this only if you have checked that this address belongs to them. It is recorded in the audit log with your reason.`, confirmLabel: "Confirm email", path: "email/confirm" },
    approveSigninEmail: { title: `Approve ${a.name}'s Admin Portal email`, body: `Approving ${a.pendingSigninEmail} allows it to be used for Admin Portal sign-in with this administrator's password and authenticator code. The administrator has verified control of the mailbox.`, confirmLabel: "Approve email", path: "signin-email/approve" },
    rejectSigninEmail: { title: `Reject ${a.name}'s Admin Portal email`, body: `Reject ${a.pendingSigninEmail}. It will not be usable for Admin Portal sign-in; their Account ID continues to work.`, confirmLabel: "Reject email", danger: true, path: "signin-email/reject" },
    password: { title: `Send ${a.name} a password reset`, body: "A reset code goes to their platform email. Two-factor stays required.", confirmLabel: "Send reset email", path: "password-reset" },
    addResp: { title: "Add a responsibility", confirmLabel: "Add", path: "responsibilities", fields: [{ key: "key", label: "Responsibility", type: "select", options: respOptions.value.filter((o) => !a.responsibilities.some((r) => r.key === o.value)), required: true }] },
  };
  const s = specs[kind];
  const res = await runAction({ ...s, request: (v) => platformApi.post(`/admins/${a.id}/${s.path}`, { ...v, ...extra }) });
  if (!res) return;
  if (res.enrollmentPin) pin.value = res.enrollmentPin;
  if (kind === "resend") showInvitationDelivery(res.invitation, `Invitation for ${a.email || `Account ID ${a.userRef}`}`);
  else toast.success(res.message || "Done.");
  if (["sessions", "require2fa"].includes(kind) && res.notification) {
    if (res.notification.via) toast.info(`Security notice delivery: ${res.notification.via}.`);
    else toast.warning("The security change is complete, but its email notice could not be sent.");
  }
  await Promise.all([show(a.id), load()]);
}
// Ticked rows: revoke and delete many administrators at once (each checked and audited separately).
const platform = usePlatformStore();
// Why a row can't be ticked or acted on ("" when it can): own account first, then revoked.
const blockOf = (a) => (isSelf(platform, a.id) ? HINT.self : a.status === "REVOKED" ? HINT.revoked : "");
const selectable = (a) => !blockOf(a);
const sel = useSelection(() => table.items, { selectable });
const bulkOn = true; // this page is owner-only
async function bulkDelete() {
  const res = await runBulk({
    items: sel.items,
    title: `Revoke and delete ${sel.count} administrators`,
    body: "Their access is revoked permanently. Their accounts and audit trail are kept so past actions stay readable. This can't be undone.",
    danger: true,
    confirmLabel: "Revoke and delete all",
    run: (a, vals) => platformApi.post(`/people/${a.id}/delete`, vals),
  });
  if (!res) return;
  reportBulk(toast, res, "Revoked");
  sel.clear();
  await load();
}
async function removeAdmin(a) {
  const res = await deleteAccount(a, { admin: true });
  if (!res) return;
  toast.success(res.message || "Done.");
  await load();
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
    <PageHeader v-if="!embedded" eyebrow="Owner only" title="Administrators" description="Every administrator has a dedicated platform account, explicit responsibilities and two-factor. Only you can appoint, activate, change or revoke them.">
      <button class="btn bg-[#159B83] text-white hover:bg-[#12866f]" @click="appoint">Appoint administrator</button>
    </PageHeader>
    <div v-else class="mb-4 flex flex-wrap items-center justify-between gap-3">
      <p class="max-w-3xl text-sm text-ink-2">Owner only. Every administrator has a dedicated platform account, explicit responsibilities and two-factor.</p>
      <button class="btn bg-[#159B83] text-white hover:bg-[#12866f]" @click="appoint">Appoint administrator</button>
    </div>
    <Tabs
      v-model="filter"
      :tabs="[{ key: '', label: 'All', count: admins.length }, { key: 'PENDING_ONBOARDING', label: 'Onboarding', count: counts.PENDING_ONBOARDING }, { key: 'ACTIVE', label: 'Active', count: counts.ACTIVE }, { key: 'SUSPENDED', label: 'Suspended', count: counts.SUSPENDED }, { key: 'REVOKED', label: 'Revoked', count: counts.REVOKED }]"
    />
    <div class="mb-3 flex flex-wrap items-center gap-3">
      <input v-model="q" type="search" class="field max-w-sm" placeholder="Search name, email, job title, Account ID or responsibility" aria-label="Search administrators" />
      <p v-if="q.trim()" class="text-sm text-muted" aria-live="polite">{{ shown.length }} {{ shown.length === 1 ? "match" : "matches" }}</p>
    </div>
    <BulkBar :count="sel.count" @clear="sel.clear()">
      <BulkButton kind="delete" label="Revoke and delete" :count="sel.count" @click="bulkDelete" />
    </BulkBar>
    <DataTable :state="table" title="Administrators" :empty-text="q.trim() ? `No administrators match “${q.trim()}”.` : 'No administrators here.'">
        <table class="w-full min-w-[2200px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
            <tr>
              <th v-if="bulkOn" class="dt-sel px-1 py-1"><SelectBox :checked="sel.allOnPage" :indeterminate="sel.someOnPage" label="Select everyone on this page" @toggle="sel.togglePage()" /></th><th class="whitespace-nowrap px-4 py-2.5">Name</th><th class="whitespace-nowrap px-4 py-2.5">Job title</th><th class="whitespace-nowrap px-4 py-2.5">Account ID</th><th class="whitespace-nowrap px-4 py-2.5">Email</th><th class="whitespace-nowrap px-4 py-2.5">Status</th><th class="whitespace-nowrap px-4 py-2.5">Email confirmed</th><th class="whitespace-nowrap px-4 py-2.5">Ready to activate</th><th class="whitespace-nowrap px-4 py-2.5">Responsibilities</th><th class="whitespace-nowrap px-4 py-2.5">Appointed</th><th class="whitespace-nowrap px-4 py-2.5">Appointed by</th><th class="whitespace-nowrap px-4 py-2.5">Activated</th><th class="whitespace-nowrap px-4 py-2.5">Activated by</th><th class="whitespace-nowrap px-4 py-2.5">Last sign-in</th><th class="whitespace-nowrap px-4 py-2.5">Two-factor</th><th class="whitespace-nowrap px-4 py-2.5">Recovery codes left</th><th class="whitespace-nowrap px-4 py-2.5">Security keys</th><th class="whitespace-nowrap px-4 py-2.5">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in table.items" :key="a.id" class="border-b border-line last:border-0 hover:bg-paper-2/40" :class="sel.has(a) && 'bg-[#159B83]/5'">
              <td v-if="bulkOn" class="dt-sel px-1 py-1"><SelectBox :disabled="!selectable(a)" :hint="blockOf(a)" :checked="sel.has(a)" :label="`Select ${a.name}`" @toggle="sel.toggle(a)" /></td>
              <td class="px-4 py-3"><PersonCell :name="a.name" :avatar-url="a.avatarUrl" :status="live.status(a.id)" :now="live.now.value" /></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ a.employment?.title || "—" }}</td>
              <td class="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold">{{ a.userRef }}</td>
              <td class="px-4 py-3 text-ink-2"><span>{{ a.signinEmail || (a.workEmail ? `${a.workEmail} (work email; signs in with Account ID)` : "— (signs in with Account ID)") }}</span><span v-if="a.pendingSigninEmail" class="mt-1 block text-xs text-[#c27716]">{{ a.pendingSigninEmail }} · {{ a.pendingSigninEmailVerifiedAt ? "verified; awaiting approval" : "awaiting verification" }}</span></td>
              <td class="px-4 py-3"><Badge :value="a.accountSuspended ? 'SUSPENDED' : a.status" /></td>
              <td class="whitespace-nowrap px-4 py-3" :class="a.emailVerified === false ? 'font-semibold text-[#c27716]' : 'text-ink-2'">{{ a.emailVerified === false ? "No" : "Yes" }}</td>
              <td class="whitespace-nowrap px-4 py-3" :class="a.onboarding.readyForActivation ? 'font-semibold text-[#c27716]' : 'text-ink-2'">{{ a.status !== "PENDING_ONBOARDING" ? "—" : a.onboarding.readyForActivation ? "Yes" : "No" }}</td>
              <td class="px-4 py-3"><p class="min-w-[12rem]" :class="a.responsibilities.length || a.grants.length ? 'text-ink-2' : 'font-semibold text-danger'">{{ a.responsibilities.length ? a.responsibilities.map((r) => r.name).join(", ") : a.grants.length ? "Individual permissions only" : "None" }}</p></td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ when(a.appointedAt) }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ a.appointedBy?.name || "—" }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ a.onboarding.activatedAt ? when(a.onboarding.activatedAt) : "Not yet" }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ a.onboarding.activatedBy?.name || "—" }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ a.lastSignInAt ? when(a.lastSignInAt) : "Never" }}</td>
              <td class="whitespace-nowrap px-4 py-3" :class="a.security.twoFactorEnabled ? 'text-ink-2' : 'font-semibold text-[#c27716]'">{{ a.security.twoFactorEnabled ? "On" : "Not set up" }}</td>
              <td class="px-4 py-3 num" :class="a.security.twoFactorEnabled && a.security.recoveryCodesLeft <= 3 ? 'font-semibold text-danger' : 'text-ink-2'">{{ a.security.twoFactorEnabled ? a.security.recoveryCodesLeft : "—" }}</td>
              <td class="px-4 py-3 num text-ink-2">{{ a.security.securityKeys || 0 }}</td>
              <td class="px-4 py-3"><RowActions :label="a.name" :actions="[
                { kind: 'manage', primary: true, ...guard(platform, isSelf(platform, a.id) ? HINT.self : ''), run: () => show(a.id) },
                { kind: 'delete', label: 'Revoke and delete', ...guard(platform, blockOf(a), 'owner'), run: () => removeAdmin(a) },
              ]" /></td>
            </tr>
          </tbody>
        </table>
    </DataTable>

    <HistorySection title="Invitation history" :count="invitationsWanted && !invitationsLoading ? invitations.length : null" description="Brevo acceptance means the provider accepted the message; it does not confirm delivery to the inbox. Check Brevo Transactional Logs using the message ID for delivery or bounce details." @open="openInvitations">
      <p v-if="invitationsLoading" class="mt-3 text-sm text-muted">Loading…</p>
      <p v-else-if="invitationsError" class="mt-3 text-sm text-danger">{{ invitationsError }} <button class="act" @click="loadInvitations">Try again</button></p>
      <div v-else-if="invitations.length" class="mt-3 overflow-x-auto rounded-xl border border-line bg-card">
        <table class="w-full min-w-[1100px] text-left text-sm">
          <thead class="border-b border-line bg-paper-2 text-xs uppercase text-muted">
            <tr><th class="px-3 py-2">Recipient</th><th class="px-3 py-2">Administrator</th><th class="px-3 py-2">Administrator status</th><th class="px-3 py-2">Invitation</th><th class="px-3 py-2">Email status</th><th class="px-3 py-2">Email error</th><th class="px-3 py-2">Expires</th><th class="px-3 py-2">Provider ID</th><th class="px-3 py-2">Actions</th></tr>
          </thead>
          <tbody>
            <tr v-for="inv in invitations" :key="inv.id" class="border-b border-line last:border-0">
              <td class="px-3 py-2">{{ inv.email }}</td>
              <td class="px-3 py-2">{{ inv.adminName || "Account unavailable" }}</td>
              <td class="px-3 py-2">{{ inv.adminStatus || "—" }}</td>
              <td class="px-3 py-2">{{ invitationStateLabel(inv.status) }}</td>
              <td class="px-3 py-2">{{ emailStateLabel(inv.emailStatus, inv.emailErrorCode) }}</td>
              <td class="px-3 py-2" :class="inv.emailErrorCode && inv.emailErrorCode !== PORTAL ? 'text-danger' : 'text-muted'">{{ inv.emailErrorCode === PORTAL ? "—" : inv.emailErrorCode || "—" }}</td>
              <td class="px-3 py-2">{{ when(inv.expiresAt) }}</td>
              <td class="px-3 py-2 font-mono text-xs">{{ inv.providerMessageId || "—" }}</td>
              <td class="px-3 py-2"><RowActions :label="inv.adminName || inv.email" :actions="[{ kind: 'manage', primary: true, disabled: !inv.adminId, hint: inv.adminId ? '' : 'The administrator account no longer exists', run: () => show(inv.adminId) }]" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="mt-3 text-sm text-muted">No invitations yet.</p>
    </HistorySection>

    <Drawer :open="!!open" :title="open?.name" @close="open = null">
      <template v-if="open">
        <AccountIdentity class="mb-4" :name="open.name" :account-id="open.userRef" :email="open.email" :status="open.accountSuspended ? 'SUSPENDED' : open.status" :joined="open.joinedAt"><Badge v-if="open.emailVerified === false" tone="warn">Email not confirmed</Badge></AccountIdentity>
        <div v-if="open.pendingSigninEmail" class="mb-4 rounded-lg border border-[#F4A340]/50 bg-[#F4A340]/10 p-3 text-sm"><p class="font-semibold">Admin Portal email request</p><p class="mt-1">{{ open.pendingSigninEmail }} · {{ open.pendingSigninEmailVerifiedAt ? "Mailbox verified; awaiting your approval." : "Waiting for the administrator to verify this mailbox." }}</p><p class="mt-1 text-xs text-muted">The existing marketplace account and its email remain unchanged.</p></div>
        <p v-if="open.emailVerified === false && open.status !== 'REVOKED'" class="mb-4 rounded-lg border border-[#F4A340]/50 bg-[#F4A340]/10 p-3 text-sm">This administrator can't sign in until their email is confirmed. If the address can't receive mail, use <strong>Confirm email</strong> below after checking it belongs to them.</p>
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
            <p class="mt-1">Email: {{ emailStateLabel(open.invitation.emailStatus, open.invitation.emailErrorCode) }}</p>
            <p v-if="open.invitation.emailErrorCode && open.invitation.emailErrorCode !== PORTAL" class="mt-1 text-danger">Provider error: {{ open.invitation.emailErrorCode }}</p>
            <p v-if="open.invitation.providerMessageId" class="mt-1 break-all font-mono text-xs">Brevo message ID: {{ open.invitation.providerMessageId }}</p>
            <p class="mt-1 text-xs text-muted">Expires {{ when(open.invitation.expiresAt) }}. Provider acceptance is not proof of inbox delivery.</p>
          </div>
          <Facts
            :rows="[
              ['Appointment', `${open.appointment.source.replace('_', ' ').toLowerCase()} · ${when(open.appointment.appointedAt)}`], ['Appointed by', open.appointment.appointedBy?.name],
              ['Reason', open.appointment.reason], ['Linked marketplace account', open.appointment.linkedAccount && `${open.appointment.linkedAccount.name} (${open.appointment.linkedAccount.role.toLowerCase()})`],
              ['Employment', open.employment && `${open.employment.title} · ${open.employment.type.toLowerCase()}`], ['Activated', open.onboarding.activatedAt && `${when(open.onboarding.activatedAt)}${open.onboarding.activatedBy ? ` by ${open.onboarding.activatedBy.name}` : ''}`],
              ['Two-factor', open.security.twoFactorEnabled ? `On since ${when(open.security.twoFactorEnabledAt)}` : 'Off'], ['Sensitive-action two-factor prompts', open.security.actionTwoFactorRequired ? 'Required' : 'Disabled by administrator'], ['Recovery codes left', open.security.recoveryCodesLeft],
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
          <button v-if="open.emailVerified === false && open.status !== 'REVOKED'" class="btn btn-sm bg-[#159B83] text-white hover:bg-[#12866f]" @click="act('confirmEmail')">Confirm email</button>
          <template v-if="open.pendingSigninEmail && open.pendingSigninEmailVerifiedAt && open.status === 'ACTIVE'"><button class="btn btn-sm bg-[#159B83] text-white hover:bg-[#12866f]" @click="act('approveSigninEmail')">Approve sign-in email</button><button class="btn btn-sm btn-danger" @click="act('rejectSigninEmail')">Reject email</button></template>
          <template v-if="open.status === 'PENDING_ONBOARDING'">
            <button class="btn btn-sm bg-[#159B83] text-white hover:bg-[#12866f] disabled:opacity-50" :disabled="!open.onboarding.readyForActivation" @click="act('activate')">Activate</button>
            <button v-if="!open.onboarding.invitationAccepted" class="btn btn-sm btn-outline" @click="act('resend')">Resend invitation</button>
          </template>
          <button v-if="open.status === 'ACTIVE'" class="btn btn-sm btn-danger" @click="act('suspend')">Suspend</button>
          <button v-if="open.status === 'SUSPENDED'" class="btn btn-sm btn-outline" @click="act('restore')">Restore</button>
          <template v-if="['ACTIVE', 'SUSPENDED'].includes(open.status)">
            <button v-if="open.security.actionTwoFactorRequired === false" class="btn btn-sm btn-danger" @click="act('require2fa')">Require action 2FA</button>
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
