<script setup>
// Recruitment. Vacancies (owner creates, publishes, closes, invites) and applications.
// The recruitment assistant can shortlist, request information, schedule interviews, record
// checks and add internal notes; decisions (approve, reject, offer, appointment) are the
// owner's. Candidate documents are private and download only through this authorised view.
import { ref, onMounted, watch, computed } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { EMPLOYMENT_TYPES } from "../../../lib/platformPermissions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { when } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Pager from "../../../components/platform/Pager.vue";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Drawer from "../../../components/platform/Drawer.vue";
import Facts from "../../../components/platform/Facts.vue";
import Tabs from "../../../components/platform/Tabs.vue";

const platform = usePlatformStore();
const toast = useToast();
const isOwner = computed(() => platform.isOwner);
const canAssist = computed(() => platform.can("recruitment.assist"));
const view = ref("applications");
const status = ref("active");
const apps = usePlatformList("/recruitment/applications", () => ({ status: status.value }));
const vacancies = ref([]);
const vacError = ref("");
async function loadVacancies() {
  vacError.value = "";
  try {
    vacancies.value = (await platformApi.get("/recruitment/vacancies")).data.vacancies;
  } catch (e) {
    vacError.value = platformError(e);
  }
}
watch(status, () => apps.load(1));
onMounted(() => {
  apps.load(1);
  loadVacancies();
});

const respOptions = ref([]);
async function loadResp() {
  if (respOptions.value.length || !isOwner.value) return;
  const r = (await platformApi.get("/admins/responsibilities")).data.responsibilities;
  respOptions.value = r.map((x) => ({ value: x.key, label: x.name }));
}

const vacancyFields = (v = {}) => [
  { key: "title", label: "Title", required: true, value: v.title || "" },
  { key: "summary", label: "Summary (shown in the list)", required: true, value: v.summary || "" },
  { key: "description", label: "Description", type: "textarea", required: true, value: v.description || "" },
  { key: "requirements", label: "Requirements", type: "textarea", value: v.requirements || "" },
  { key: "employmentType", label: "Employment type", type: "select", options: EMPLOYMENT_TYPES, required: true, value: v.employment_type || "" },
  { key: "location", label: "Location", value: v.location || "" },
  { key: "visibility", label: "Visibility", type: "select", options: [{ value: "PUBLIC", label: "Public (Careers page)" }, { value: "INVITE_ONLY", label: "Invite only" }], value: v.visibility || "PUBLIC" },
  { key: "deadline", label: "Application deadline", type: "date", value: v.deadline ? v.deadline.slice(0, 10) : "" },
  { key: "responsibilityKeys", label: "Responsibilities the role would get", type: "multi", options: respOptions.value, value: v.responsibility_keys || [] },
];
async function editVacancy(v = null) {
  await loadResp();
  const res = await runAction({
    title: v ? "Edit vacancy" : "New vacancy",
    body: v ? "" : "Saved as a draft. Publish it when it's ready.",
    reason: false,
    confirmLabel: v ? "Save" : "Create draft",
    fields: vacancyFields(v || {}),
    request: (vals) => (v ? platformApi.patch(`/recruitment/vacancies/${v.id}`, vals) : platformApi.post("/recruitment/vacancies", vals)),
  });
  if (res) {
    toast.success("Vacancy saved.");
    loadVacancies();
  }
}
async function vacancyAction(v, kind) {
  const specs = {
    publish: { title: `Publish “${v.title}”`, body: v.visibility === "PUBLIC" ? "It appears on the public Careers page." : "Only invited candidates can see it.", confirmLabel: "Publish", path: "publish" },
    close: { title: `Close “${v.title}”`, body: "No new applications. Existing ones stay.", confirmLabel: "Close", danger: true, path: "close" },
    invite: { title: `Invite a candidate to “${v.title}”`, body: "They get a personal link by email (valid 14 days). Applying gives no access to IsokoHub systems.", confirmLabel: "Send invitation", path: "invitations", fields: [{ key: "email", label: "Candidate's email", type: "email", required: true }] },
  };
  const s = specs[kind];
  const res = await runAction({ ...s, reason: false, request: (vals) => platformApi.post(`/recruitment/vacancies/${v.id}/${s.path}`, vals) });
  if (res) {
    toast.success(res.message || "Done.");
    loadVacancies();
  }
}

// ── Application detail ──
const open = ref(null);
async function show(id) {
  try {
    open.value = (await platformApi.get(`/recruitment/applications/${id}`)).data.application;
  } catch (e) {
    toast.error(platformError(e));
  }
}
const a = computed(() => open.value);
const openOffer = computed(() => a.value?.offers?.find((o) => o.status === "ISSUED"));
const acceptedOffer = computed(() => a.value?.offers?.find((o) => o.status === "ACCEPTED"));
async function appAction(kind) {
  const id = a.value.id;
  await loadResp().catch(() => null);
  const specs = {
    shortlist: { title: "Shortlist", confirmLabel: "Shortlist", reason: false, path: "shortlist", body: "The candidate is told they were shortlisted." },
    request: { title: "Request information", confirmLabel: "Send request", reason: false, path: "requests", fields: [{ key: "message", label: "What do you need?", type: "textarea", required: true }, { key: "dueAt", label: "Due date", type: "date" }] },
    interview: {
      title: "Schedule an interview or assessment", confirmLabel: "Schedule", reason: false, path: "interviews",
      fields: [
        { key: "kind", label: "Type", type: "select", options: [{ value: "INTERVIEW", label: "Interview" }, { value: "ASSESSMENT", label: "Assessment (candidate submits an answer)" }], value: "INTERVIEW", required: true },
        { key: "scheduledAt", label: "Date and time", type: "datetime-local", required: true },
        { key: "durationMinutes", label: "Duration (minutes)", type: "number", value: "30" },
        { key: "location", label: "Location or video link" },
        { key: "instructions", label: "Instructions for the candidate", type: "textarea" },
      ],
    },
    note: { title: "Internal note", confirmLabel: "Add note", reason: false, path: "notes", body: "Only recruiters see notes. The candidate never does.", fields: [{ key: "note", label: "Note", type: "textarea", required: true }] },
    verify: { title: "Record checks", confirmLabel: "Record", reason: false, path: "verification", body: "Record only checks you actually completed.", fields: [{ key: "identity", label: "Identity verified", type: "checkbox" }, { key: "references", label: "References checked", type: "checkbox" }] },
    approve: { title: "Approve the candidate", confirmLabel: "Approve", path: "approve", body: "Approval lets you issue an offer. The candidate isn't notified until the offer." },
    reject: { title: "Reject the application", confirmLabel: "Reject", danger: true, path: "reject", body: "The candidate gets a neutral message. Your reason stays internal (audit log)." },
    offer: {
      title: "Issue an offer", confirmLabel: "Issue offer", reason: false, path: "offers",
      fields: [
        { key: "title", label: "Role title", required: true, value: a.value.vacancy.title },
        { key: "employmentType", label: "Employment type", type: "select", options: EMPLOYMENT_TYPES, required: true, value: a.value.vacancy.employment_type },
        { key: "terms", label: "Terms (hours, pay, conditions)", type: "textarea", required: true },
        { key: "startDate", label: "Start date", type: "date" },
        { key: "expiresAt", label: "Offer expires", type: "date" },
        { key: "responsibilityKeys", label: "Responsibilities", type: "multi", options: respOptions.value, value: a.value.vacancy.responsibility_keys },
      ],
    },
    withdraw: { title: "Withdraw the offer", confirmLabel: "Withdraw", danger: true, path: "offers/withdraw" },
    accepted: { title: "Record acceptance received outside the portal", confirmLabel: "Record acceptance", path: "offers/accepted", body: "Only if the candidate accepted in writing elsewhere. Normally they accept in their Candidate Portal." },
    onboarding: {
      title: "Start appointment and onboarding", confirmLabel: "Start onboarding", path: "onboarding",
      body: "Creates a dedicated platform account (PENDING_ONBOARDING) linked to the candidate's account, with the offer's responsibilities. They get an onboarding link at the platform email.",
      fields: [{ key: "platformEmail", label: "Platform email for the new account", type: "email", required: true }],
    },
  };
  const s = specs[kind];
  const res = await runAction({ reason: true, ...s, request: (vals) => platformApi.post(`/recruitment/applications/${id}/${s.path}`, vals) });
  if (!res) return;
  toast.success(kind === "onboarding" ? "Onboarding started. Follow it in Administrators." : "Done.");
  await show(id);
  apps.load();
}
async function interviewDone(i, status) {
  const res = await runAction({ title: status === "COMPLETED" ? "Mark interview completed" : "Cancel interview", reason: false, confirmLabel: "Confirm", request: () => platformApi.patch(`/recruitment/applications/${a.value.id}/interviews/${i.id}`, { status }) });
  if (res) show(a.value.id);
}
async function download(d) {
  try {
    const r = await platformApi.get(`/recruitment/applications/${a.value.id}/documents/${d.id}`, { responseType: "blob" });
    const url = URL.createObjectURL(r.data);
    Object.assign(document.createElement("a"), { href: url, download: d.original_name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e) {
    toast.error(platformError(e, "The document couldn't be downloaded."));
  }
}
const ASSIST_FROM = ["SUBMITTED", "SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT"];
</script>

<template>
  <div>
    <PageHeader eyebrow="People" title="Recruitment" description="Candidates apply with their own customer or vendor account. Applying never gives access to IsokoHub systems; an accepted offer leads to a separate, onboarded platform account.">
      <button v-if="isOwner" class="btn bg-[#159B83] text-white hover:bg-[#12866f]" @click="editVacancy()">New vacancy</button>
    </PageHeader>
    <Tabs v-model="view" :tabs="[{ key: 'applications', label: 'Applications', count: apps.total }, { key: 'vacancies', label: 'Vacancies', count: vacancies.length }]" />

    <template v-if="view === 'applications'">
      <select v-model="status" class="field mb-4 w-auto" aria-label="Status filter">
        <option value="active">In progress</option>
        <option value="">All</option>
        <option v-for="s in ['SUBMITTED', 'SHORTLISTED', 'INFO_REQUESTED', 'INTERVIEW', 'ASSESSMENT', 'APPROVED', 'OFFERED', 'ACCEPTED', 'ONBOARDING', 'APPOINTED', 'REJECTED', 'WITHDRAWN', 'DECLINED']" :key="s" :value="s">{{ s.replace('_', ' ').toLowerCase() }}</option>
      </select>
      <LoadState :loading="apps.loading" :error="apps.error" :empty="!apps.items.length" empty-text="No applications." @retry="apps.load()">
        <div class="overflow-x-auto rounded-xl border border-line bg-card">
          <table class="w-full min-w-[640px] text-left text-sm">
            <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
              <tr><th class="px-4 py-2.5">Candidate</th><th class="px-4 py-2.5">Vacancy</th><th class="px-4 py-2.5">Status</th><th class="px-4 py-2.5">Submitted</th><th /></tr>
            </thead>
            <tbody>
              <tr v-for="x in apps.items" :key="x.id" class="border-b border-line last:border-0">
                <td class="px-4 py-3"><p class="font-medium">{{ x.candidate.user?.name }}</p><p class="text-xs text-muted">{{ x.candidate.headline || "—" }}<template v-if="x.invited"> · invited</template></p></td>
                <td class="px-4 py-3">{{ x.vacancy.title }}</td>
                <td class="px-4 py-3"><Badge :value="x.status" /></td>
                <td class="px-4 py-3 text-ink-2">{{ new Date(x.submitted_at).toLocaleDateString() }}</td>
                <td class="px-4 py-3 text-right"><button class="btn btn-sm btn-outline" @click="show(x.id)">Open</button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <Pager :page="apps.page" :pages="apps.pages" :total="apps.total" @go="apps.load" />
      </LoadState>
    </template>

    <template v-else>
      <LoadState :error="vacError" :empty="!vacancies.length" empty-text="No vacancies yet." @retry="loadVacancies">
        <div class="grid gap-3 md:grid-cols-2">
          <article v-for="v in vacancies" :key="v.id" class="rounded-xl border border-line bg-card p-4">
            <div class="flex items-start justify-between gap-2">
              <h3 class="font-semibold">{{ v.title }}</h3>
              <Badge :value="v.status" />
            </div>
            <p class="mt-1 text-sm text-ink-2">{{ v.summary }}</p>
            <p class="mt-2 text-xs text-muted">{{ v.employment_type.toLowerCase() }} · {{ v.visibility === "PUBLIC" ? "public" : "invite only" }} · {{ v._count.applications }} applications<template v-if="v.deadline"> · closes {{ new Date(v.deadline).toLocaleDateString() }}</template></p>
            <div v-if="isOwner" class="mt-3 flex flex-wrap gap-2">
              <button v-if="v.status !== 'CLOSED'" class="btn btn-sm btn-outline" @click="editVacancy(v)">Edit</button>
              <button v-if="v.status === 'DRAFT'" class="btn btn-sm bg-[#159B83] text-white" @click="vacancyAction(v, 'publish')">Publish</button>
              <button v-if="v.status === 'PUBLISHED'" class="btn btn-sm btn-outline" @click="vacancyAction(v, 'invite')">Invite candidate</button>
              <button v-if="v.status === 'PUBLISHED'" class="btn btn-sm btn-ghost text-danger" @click="vacancyAction(v, 'close')">Close</button>
            </div>
          </article>
        </div>
      </LoadState>
    </template>

    <Drawer :open="!!a" :title="a ? `${a.candidate.user?.name} — ${a.vacancy.title}` : ''" @close="open = null">
      <template v-if="a">
        <div class="mb-4 flex flex-wrap gap-2"><Badge :value="a.status" /><Badge v-if="a.identity_verified_at" tone="good">Identity checked</Badge><Badge v-if="a.references_checked_at" tone="good">References checked</Badge></div>
        <Facts :rows="[['Headline', a.candidate.headline], ['Location', a.candidate.location], ['Phone', a.candidate.phone], ['Links', (a.candidate.links || []).join(', ')], ['Submitted', when(a.submitted_at)], ['Account', a.candidate.user && `${a.candidate.user.role.toLowerCase()} #${a.candidate.user.id}`]]" />
        <h3 class="mt-5 text-sm font-semibold">Cover letter</h3>
        <p class="mt-1 whitespace-pre-line text-sm text-ink-2">{{ a.cover_letter }}</p>

        <h3 class="mt-5 text-sm font-semibold">Information requests</h3>
        <ul class="mt-2 space-y-2 text-sm">
          <li v-for="r in a.requests" :key="r.id" class="rounded-lg border border-line p-3">
            <p>{{ r.message }}</p>
            <p v-if="r.responded_at" class="mt-1 text-ink-2">↳ {{ r.response_text || "(documents only)" }} <span class="text-xs text-muted">{{ when(r.responded_at) }}</span></p>
            <p v-else class="mt-1 text-xs text-[#c27716]">Waiting for the candidate</p>
          </li>
          <li v-if="!a.requests.length" class="text-muted">None.</li>
        </ul>
        <h3 class="mt-5 text-sm font-semibold">Documents (private)</h3>
        <ul class="mt-2 space-y-1 text-sm">
          <li v-for="d in a.documents" :key="d.id"><button class="link" @click="download(d)">{{ d.original_name }}</button> <span class="text-xs text-muted">{{ Math.ceil(d.size / 1024) }} KB</span></li>
          <li v-if="!a.documents.length" class="text-muted">None.</li>
        </ul>
        <h3 class="mt-5 text-sm font-semibold">Interviews & assessments</h3>
        <ul class="mt-2 space-y-2 text-sm">
          <li v-for="i in a.interviews" :key="i.id" class="rounded-lg border border-line p-3">
            <p><strong>{{ i.kind.toLowerCase() }}</strong> · {{ when(i.scheduled_at) }} · {{ i.duration_minutes }} min <Badge :value="i.status" /></p>
            <p v-if="i.location" class="text-xs text-muted">{{ i.location }}</p>
            <p v-if="i.submission" class="mt-1 whitespace-pre-line text-ink-2">Submission: {{ i.submission }}</p>
            <div v-if="canAssist && i.status === 'SCHEDULED'" class="mt-2 flex gap-2">
              <button class="btn btn-sm btn-outline" @click="interviewDone(i, 'COMPLETED')">Completed</button>
              <button class="btn btn-sm btn-ghost" @click="interviewDone(i, 'CANCELLED')">Cancel</button>
            </div>
          </li>
          <li v-if="!a.interviews.length" class="text-muted">None.</li>
        </ul>
        <h3 class="mt-5 text-sm font-semibold">Offers</h3>
        <ul class="mt-2 space-y-2 text-sm">
          <li v-for="o in a.offers" :key="o.id" class="rounded-lg border border-line p-3"><p><strong>{{ o.title }}</strong> · {{ o.employment_type.toLowerCase() }} <Badge :value="o.status" /></p><p class="mt-1 whitespace-pre-line text-ink-2">{{ o.terms }}</p></li>
          <li v-if="!a.offers.length" class="text-muted">None.</li>
        </ul>
        <h3 class="mt-5 text-sm font-semibold">Internal notes</h3>
        <ul class="mt-2 space-y-2 text-sm">
          <li v-for="n in a.notes" :key="n.id" class="rounded-lg bg-paper-2 p-3"><p class="whitespace-pre-line">{{ n.body }}</p><p class="mt-1 text-xs text-muted">{{ n.author?.name }} · {{ when(n.created_at) }}</p></li>
          <li v-if="!a.notes.length" class="text-muted">None.</li>
        </ul>
        <h3 class="mt-5 text-sm font-semibold">Timeline (what the candidate sees)</h3>
        <ul class="mt-2 space-y-1 text-sm text-ink-2">
          <li v-for="e in a.events" :key="e.id">{{ when(e.created_at) }} — {{ e.message }}</li>
        </ul>
        <p v-if="a.platform_admin" class="mt-5 rounded-lg bg-[#159B83]/10 p-3 text-sm">Appointment: platform account #{{ a.platform_admin.user_id }} ({{ a.platform_admin.status.replace('_', ' ').toLowerCase() }}). Continue in Administrators.</p>
      </template>
      <template #actions>
        <template v-if="a">
          <template v-if="canAssist && ASSIST_FROM.includes(a.status)">
            <button v-if="['SUBMITTED', 'INFO_REQUESTED'].includes(a.status)" class="btn btn-sm btn-outline" @click="appAction('shortlist')">Shortlist</button>
            <button class="btn btn-sm btn-outline" @click="appAction('request')">Request information</button>
            <button class="btn btn-sm btn-outline" @click="appAction('interview')">Schedule</button>
            <button class="btn btn-sm btn-outline" @click="appAction('verify')">Record checks</button>
          </template>
          <button v-if="canAssist" class="btn btn-sm btn-ghost" @click="appAction('note')">Add note</button>
          <template v-if="isOwner">
            <button v-if="['SHORTLISTED', 'INFO_REQUESTED', 'INTERVIEW', 'ASSESSMENT'].includes(a.status)" class="btn btn-sm bg-[#159B83] text-white" @click="appAction('approve')">Approve</button>
            <button v-if="a.status === 'APPROVED'" class="btn btn-sm bg-[#159B83] text-white" @click="appAction('offer')">Issue offer</button>
            <template v-if="openOffer">
              <button class="btn btn-sm btn-outline" @click="appAction('accepted')">Record acceptance</button>
              <button class="btn btn-sm btn-ghost text-danger" @click="appAction('withdraw')">Withdraw offer</button>
            </template>
            <button v-if="a.status === 'ACCEPTED' && acceptedOffer && !a.platform_admin" class="btn btn-sm bg-[#193B50] text-white" @click="appAction('onboarding')">Start appointment</button>
            <button v-if="[...ASSIST_FROM, 'APPROVED'].includes(a.status)" class="btn btn-sm btn-ghost text-danger" @click="appAction('reject')">Reject</button>
          </template>
        </template>
      </template>
    </Drawer>
  </div>
</template>
