<script setup>
// /candidate/applications/:id: one of the signed-in person's own applications (the server only
// returns their own, with candidate-safe fields): progress tracker, offers (accept / decline),
// information requests (answer with text and PDF/JPG/PNG files), interviews and assessments,
// the submitted details and files, the timeline, and withdrawal.
import { ref, computed, watch } from "vue";
import { useRoute } from "vue-router";
import { Check, ArrowLeft } from "lucide-vue-next";
import api, { errMsg } from "../../composables/useApi.js";
import { useToast } from "../../composables/useToast.js";
import { confirmDialog } from "../../composables/useConfirm.js";
import { when, dateOnly, stamp, appRef } from "../../lib/format.js";
import { readStoredFile, downloadStoredFile } from "../../composables/useStoredFile.js";
import { STATUS, STATUS_TONE, STAGES, CLOSED, reachedStage, loadApplications } from "../../composables/useCandidatePortal.js";

const route = useRoute();
const toast = useToast();
const a = ref(null);
const error = ref("");

async function load() {
  a.value = null;
  error.value = "";
  try {
    a.value = (await api.get(`/careers/me/applications/${route.params.id}`)).data.application;
    // Opening it marks its updates as read.
    api.post(`/careers/me/applications/${route.params.id}/read`).then(loadApplications).catch(() => null);
  } catch (e) {
    error.value = e.response?.status === 404 ? "This application wasn't found in your account." : errMsg(e);
  }
}
watch(() => route.params.id, (id) => id && load(), { immediate: true });

// ── Progress tracker ──
const reached = computed(() => (a.value ? reachedStage(a.value) : 0));
const closed = computed(() => a.value && CLOSED.includes(a.value.status));
const closedNote = computed(() => ({
  REJECTED: "This application was not selected. Thank you for your interest; you're welcome to apply for other positions.",
  WITHDRAWN: "You withdrew this application.",
  DECLINED: "You declined the offer for this position.",
})[a.value?.status]);
// What happens next, in the candidate's words.
const nextNote = computed(() => ({
  SUBMITTED: "The recruitment team will review your application.",
  INFO_REQUESTED: "Answer the team's request below so they can continue.",
  OFFERED: "Read the offer below and accept or decline it.",
  ACCEPTED: "IsokoHub will now set up your appointment. You'll then set up your Admin Portal account from here.",
  ONBOARDING: "Set up your Admin Portal account using the steps below. IsokoHub then activates your access.",
  APPOINTED: "Welcome to the team. Sign in to the Admin Portal with your platform account.",
})[a.value?.status]);

// ── Admin Portal account (from the Onboarding step): steps, Account ID, open setup ──
const ob = computed(() => a.value?.adminOnboarding || null);
const obSteps = computed(() => (ob.value ? [
  ["Set your Admin Portal password", ob.value.invitationAccepted],
  ["Set up two-factor sign-in (authenticator app)", ob.value.twoFactorEnrolled],
  ["Save and confirm your recovery codes", ob.value.recoveryCodesAcknowledged],
  ["IsokoHub activates your access", ob.value.activated],
] : []));
const signInName = computed(() => (ob.value?.signInWith === "accountId" ? `Account ID ${ob.value.accountId}` : "your platform email"));
const opening = ref(false);
async function openAdminSetup() {
  opening.value = true;
  try {
    const { url } = (await api.post(`/careers/me/applications/${a.value.id}/admin-onboarding`)).data;
    window.location.assign(url);
  } catch (e) {
    toast.error(errMsg(e));
    opening.value = false;
  }
}

// ── Actions (unchanged behaviour from the previous portal) ──
const answers = ref({});
const files = ref({});
const busy = ref(false);
async function respond(req) {
  const fd = new FormData();
  fd.append("response", answers.value[req.id] || "");
  for (const f of files.value[req.id] || []) fd.append("documents", f);
  busy.value = true;
  try {
    a.value = (await api.post(`/careers/me/applications/${a.value.id}/requests/${req.id}`, fd)).data.application;
    toast.success("Sent.");
    loadApplications();
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    busy.value = false;
  }
}
const submission = ref({});
async function submitAssessment(i) {
  busy.value = true;
  try {
    a.value = (await api.post(`/careers/me/applications/${a.value.id}/assessments/${i.id}`, { submission: submission.value[i.id] || "" })).data.application;
    toast.success("Assessment submitted.");
    loadApplications();
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    busy.value = false;
  }
}
async function offer(o, decision) {
  const ok = await confirmDialog({ title: decision === "accept" ? "Accept this offer?" : "Decline this offer?", body: decision === "accept" ? "IsokoHub will then set up your platform account. Accepting alone gives no access to IsokoHub systems." : "This can't be undone.", confirmLabel: decision === "accept" ? "Accept offer" : "Decline offer", danger: decision !== "accept" });
  if (!ok) return;
  try {
    a.value = (await api.post(`/careers/me/applications/${a.value.id}/offers/${o.id}`, { decision })).data.application;
    loadApplications();
  } catch (e) {
    toast.error(errMsg(e));
  }
}
const WITHDRAWABLE = ["SUBMITTED", "SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT", "APPROVED", "OFFERED"];
async function withdraw() {
  if (!(await confirmDialog({ title: "Withdraw your application?", body: "This can't be undone. You can apply again for other positions.", confirmLabel: "Withdraw", danger: true }))) return;
  try {
    a.value = (await api.post(`/careers/me/applications/${a.value.id}/withdraw`)).data.application;
    loadApplications();
  } catch (e) {
    toast.error(errMsg(e));
  }
}
const myDocPath = (d) => `/careers/me/applications/${a.value.id}/documents/${d.id}`;
async function download(d) {
  try {
    await downloadStoredFile(api, myDocPath(d), d.original_name);
  } catch (e) {
    toast.error(e.message, "Can't download the document");
  }
}
async function read(d) {
  try {
    await readStoredFile(api, myDocPath(d));
  } catch (e) {
    toast.error(e.message, "Can't open the document");
  }
}

const unavailable = "Not in this application record";
const EMPLOYMENT = { EMPLOYED: "Employed", SELF_EMPLOYED: "Self-employed", STUDENT: "Student", UNEMPLOYED: "Unemployed", OTHER: "Other" };
const accountAtSubmission = (data) => {
  if (data?.accountIdentity) return `${data.accountIdentity.displayName} · ${data.accountIdentity.email}`;
  if (data?.name || data?.email) return `Legacy snapshot: ${data.name || unavailable} · ${data.email || unavailable}`;
  return unavailable;
};
const availabilityAtSubmission = (data) => {
  if (data?.availableImmediately === true) return "Available immediately";
  if (data?.availableFrom) return dateOnly(data.availableFrom);
  return unavailable;
};
const docLabel = (d) => d.requirement_label || (d.category ? d.category.replaceAll("_", " ").toLowerCase() : d.kind === "CV" ? "CV" : "Document");
</script>

<template>
  <div>
    <RouterLink to="/candidate/applications" class="inline-flex items-center gap-1 text-sm text-ink-2 hover:text-[#159B83]"><ArrowLeft class="h-4 w-4" aria-hidden="true" /> All applications</RouterLink>
    <p v-if="error" class="mt-6 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>
    <div v-else-if="!a" class="mt-6 space-y-3"><div class="skeleton h-28 rounded-xl" /><div class="skeleton h-64 rounded-xl" /></div>

    <template v-else>
      <header class="mt-4 flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <h1 class="display text-2xl font-semibold sm:text-3xl">{{ a.vacancy.title }}</h1>
          <p class="mt-1 text-sm text-muted">Reference ID {{ appRef(a.id) }} · applied {{ when(a.submitted_at) }} · updated {{ when(a.updated_at) }}</p>
        </div>
        <span class="tag text-sm" :class="STATUS_TONE[a.status]">{{ STATUS[a.status] || a.status }}</span>
      </header>

      <!-- Progress tracker -->
      <section class="mt-5 rounded-xl border border-line bg-card p-5" aria-labelledby="progress-h">
        <h2 id="progress-h" class="text-sm font-semibold">Progress</h2>
        <ol class="mt-4 flex flex-col gap-3 sm:flex-row sm:gap-0">
          <li v-for="(s, i) in STAGES" :key="s.label" class="flex items-center gap-2 sm:flex-1 sm:flex-col sm:items-center sm:text-center" :aria-current="i === reached && !closed ? 'step' : undefined">
            <div class="flex items-center sm:w-full">
              <span class="hidden h-0.5 flex-1 sm:block" :class="i === 0 ? 'invisible' : i <= reached ? (closed ? 'bg-line-3' : 'bg-[#159B83]') : 'bg-line'" />
              <span
                class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold"
                :class="i < reached || (i === reached && ['APPOINTED'].includes(a.status)) ? (closed ? 'border-line-3 bg-line-3 text-white' : 'border-[#159B83] bg-[#159B83] text-white') : i === reached ? (closed ? 'border-line-3 bg-card text-ink-2' : 'border-[#159B83] bg-card text-[#159B83]') : 'border-line bg-card text-muted'"
              >
                <Check v-if="i < reached || a.status === 'APPOINTED'" class="h-4 w-4" aria-hidden="true" />
                <template v-else>{{ i + 1 }}</template>
              </span>
              <span class="hidden h-0.5 flex-1 sm:block" :class="i === STAGES.length - 1 ? 'invisible' : i < reached ? (closed ? 'bg-line-3' : 'bg-[#159B83]') : 'bg-line'" />
            </div>
            <span class="text-xs sm:mt-2" :class="i === reached ? 'font-semibold text-ink' : i < reached ? 'text-ink-2' : 'text-muted'">{{ s.label }}</span>
          </li>
        </ol>
        <p class="mt-4 rounded-lg px-3 py-2 text-sm" :class="closed ? 'bg-paper-2 text-ink-2' : 'bg-[#159B83]/10 text-ink'">
          <template v-if="closed">{{ closedNote }}</template>
          <template v-else>Current stage: <strong>{{ STATUS[a.status] || a.status }}</strong>. <template v-if="nextNote">{{ nextNote }} </template>We'll notify you here and by email when it changes.</template>
        </p>
      </section>

      <!-- Admin Portal account: a separate account from this one, set up from here -->
      <section v-if="ob" class="mt-5 rounded-xl border border-[#159B83]/40 bg-card p-5" aria-labelledby="ob-h">
        <h2 id="ob-h" class="display text-lg font-semibold">Your Admin Portal account</h2>
        <p class="mt-1 text-sm text-ink-2">
          This is a separate account from this one. You sign in to the Admin Portal with
          <strong :class="ob.signInWith === 'accountId' && 'font-mono'">{{ ob.signInWith === "accountId" ? ob.accountId : "your platform email" }}</strong><template v-if="ob.signInWith === 'accountId'"> (your Admin Portal Account ID, not an email)</template>, your password and your authenticator code.
        </p>
        <ol class="mt-4 space-y-2 text-sm">
          <li v-for="([label, done], i) in obSteps" :key="label" class="flex items-center gap-2" :class="done ? 'text-ink' : 'text-muted'">
            <span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[0.65rem] font-bold" :class="done ? 'bg-[#159B83] text-white' : 'border border-line-3'">{{ done ? "✓" : i + 1 }}</span>{{ label }}
          </li>
        </ol>
        <div v-if="ob.status === 'PENDING_ONBOARDING' && !ob.recoveryCodesAcknowledged" class="mt-4 flex flex-wrap items-center gap-3">
          <button v-if="!ob.invitationAccepted" type="button" class="btn bg-[#159B83] text-white" :disabled="opening" @click="openAdminSetup">{{ opening ? "Opening…" : "Set up my Admin Portal account" }}</button>
          <RouterLink v-else to="/admin/login" class="btn bg-[#159B83] text-white">Continue in the Admin Portal</RouterLink>
          <p class="text-xs text-muted">
            <template v-if="!ob.invitationAccepted">Opens a one-time page to set your password (the link we emailed you then stops working).</template>
            <template v-else>Sign in with {{ signInName }} and your new password to set up two-factor sign-in and your recovery codes.</template>
          </p>
        </div>
        <p v-else-if="ob.status === 'PENDING_ONBOARDING'" class="mt-4 rounded-lg bg-paper-2 px-3 py-2 text-sm text-ink-2">All done on your side. Waiting for IsokoHub to activate your access.</p>
        <RouterLink v-else-if="ob.activated" to="/admin/login" class="btn btn-outline mt-4">Open the Admin Portal</RouterLink>
      </section>

      <div class="mt-5 grid gap-5 lg:grid-cols-3">
        <div class="min-w-0 space-y-5 lg:col-span-2">
          <!-- Offers waiting for an answer -->
          <div v-for="o in a.offers.filter((o) => o.status === 'ISSUED')" :key="o.id" class="rounded-xl border border-[#F4A340]/60 bg-[#F4A340]/10 p-5">
            <h2 class="font-semibold">Offer: {{ o.title }}</h2>
            <p class="mt-1 whitespace-pre-line text-sm [overflow-wrap:anywhere]">{{ o.terms }}</p>
            <p class="mt-1 text-xs text-muted">{{ o.employment_type.toLowerCase() }}<template v-if="o.start_date"> · starts {{ stamp(o.start_date) }}</template><template v-if="o.expires_at"> · answer by {{ stamp(o.expires_at) }}</template></p>
            <div class="mt-3 flex flex-wrap gap-2"><button class="btn btn-primary btn-sm" @click="offer(o, 'accept')">Accept offer</button><button class="btn btn-outline btn-sm" @click="offer(o, 'decline')">Decline</button></div>
          </div>

          <!-- Information requests -->
          <div v-for="r in a.requests" :key="r.id" class="rounded-xl border p-5" :class="r.responded_at ? 'border-line bg-card' : 'border-[#F4A340]/60 bg-card'">
            <p class="text-xs font-semibold uppercase tracking-wide text-muted">Information request · {{ when(r.created_at) }}<template v-if="r.due_at"> · due {{ stamp(r.due_at) }}</template></p>
            <p class="mt-1 text-sm [overflow-wrap:anywhere]">{{ r.message }}</p>
            <template v-if="r.responded_at">
              <p class="mt-2 text-sm text-ink-2 [overflow-wrap:anywhere]">Your answer: {{ r.response_text || "(files only)" }}</p>
              <p v-for="d in r.documents" :key="d.id" class="text-sm"><button class="link break-all" @click="download(d)">{{ d.original_name }}</button> <button class="ml-1 text-xs font-semibold text-[#159B83] hover:underline" :aria-label="`Read ${d.original_name}`" @click="read(d)">Read</button></p>
            </template>
            <form v-else class="mt-3" @submit.prevent="respond(r)">
              <label class="label" :for="`ans-${r.id}`">Your answer</label>
              <textarea :id="`ans-${r.id}`" v-model="answers[r.id]" class="field min-h-20" placeholder="Write your answer to the team" />
              <label class="label mt-2" :for="`files-${r.id}`">Documents (PDF, JPG or PNG, up to 5 MB each, max 3)</label>
              <input :id="`files-${r.id}`" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" class="max-w-full text-sm" @change="(e) => (files[r.id] = [...e.target.files].slice(0, 3))" />
              <p class="hint">Files are stored privately and seen only by the IsokoHub recruitment team.</p>
              <button class="btn btn-primary btn-sm mt-2" :disabled="busy">Send</button>
            </form>
          </div>

          <!-- Interviews and assessments -->
          <div v-for="i in a.interviews" :key="i.id" class="rounded-xl border border-line bg-card p-5 text-sm">
            <p class="font-semibold">{{ i.kind === "ASSESSMENT" ? "Assessment" : "Interview" }} · {{ when(i.scheduled_at) }} · {{ i.duration_minutes }} min <span class="font-normal text-muted">({{ i.status.toLowerCase() }})</span></p>
            <p v-if="i.location" class="text-ink-2 [overflow-wrap:anywhere]">{{ i.location }}</p>
            <p v-if="i.instructions" class="mt-1 whitespace-pre-line text-ink-2 [overflow-wrap:anywhere]">{{ i.instructions }}</p>
            <p v-if="i.submitted_at" class="mt-2 text-ink-2">Submitted {{ when(i.submitted_at) }}.</p>
            <form v-else-if="i.kind === 'ASSESSMENT' && i.status === 'SCHEDULED'" class="mt-3" @submit.prevent="submitAssessment(i)">
              <label class="label" :for="`sub-${i.id}`">Your answer</label>
              <textarea :id="`sub-${i.id}`" v-model="submission[i.id]" class="field min-h-32" placeholder="Write your assessment answer" />
              <button class="btn btn-primary btn-sm mt-2" :disabled="busy">Submit assessment</button>
            </form>
          </div>

          <!-- What was submitted -->
          <section class="rounded-xl border border-line bg-card p-5" aria-labelledby="details-h">
            <h2 id="details-h" class="font-semibold">Application details</h2>
            <dl class="mt-3 grid gap-3 text-sm sm:grid-cols-2">
              <div><dt class="text-xs text-muted">Legal name (as declared)</dt><dd>{{ a.application_data?.legalName || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Account at submission</dt><dd class="[overflow-wrap:anywhere]">{{ accountAtSubmission(a.application_data) }}</dd></div>
              <div><dt class="text-xs text-muted">Phone</dt><dd>{{ a.application_data?.phone || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Alternative phone</dt><dd>{{ a.application_data?.alternativePhone || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Contact first by</dt><dd>{{ a.application_data?.contactChannels?.map((c) => (c === "PHONE" ? "Phone" : "Email")).join(" and ") || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Country</dt><dd>{{ a.application_data?.country || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">City or location</dt><dd>{{ a.application_data?.city || unavailable }}</dd></div>
              <div v-if="a.application_data?.location"><dt class="text-xs text-muted">Legacy location</dt><dd>{{ a.application_data.location }}</dd></div>
              <div><dt class="text-xs text-muted">Employment status</dt><dd>{{ EMPLOYMENT[a.application_data?.employmentStatus] || a.application_data?.employmentStatus || unavailable }}<template v-if="a.application_data?.employmentStatusOther"> · {{ a.application_data.employmentStatusOther }}</template></dd></div>
              <div><dt class="text-xs text-muted">Highest qualification</dt><dd>{{ a.application_data?.education?.level || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Institution</dt><dd>{{ a.application_data?.education?.institution || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Field of study</dt><dd>{{ a.application_data?.education?.fieldOfStudy || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Graduation year</dt><dd>{{ a.application_data?.education?.graduationYear || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Relevant experience</dt><dd>{{ a.application_data?.experience?.years != null ? `${a.application_data.experience.years} years` : unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Available from</dt><dd>{{ availabilityAtSubmission(a.application_data) }}</dd></div>
            </dl>
            <p class="mt-4 text-xs text-muted">Experience summary</p>
            <p class="whitespace-pre-line text-sm [overflow-wrap:anywhere]">{{ a.application_data?.experience?.summary || unavailable }}</p>
            <p class="mt-3 text-xs text-muted">Role-related skills</p>
            <p class="text-sm">{{ a.application_data?.skills?.join(", ") || unavailable }}</p>
            <p class="mt-3 text-xs text-muted">Personal strengths</p>
            <p class="text-sm">{{ a.application_data?.softSkills?.join(", ") || unavailable }}</p>
            <p class="mt-3 text-xs text-muted">Profile and portfolio links</p>
            <ul class="space-y-1 text-sm">
              <li v-for="link in a.application_data?.profileLinks || []" :key="link"><a class="link break-all" :href="link" target="_blank" rel="noopener noreferrer">{{ link }}</a></li>
              <li v-if="!a.application_data?.profileLinks?.length" class="text-muted">None</li>
            </ul>
            <p class="mt-3 text-xs text-muted">Application statement</p>
            <p class="whitespace-pre-line text-sm [overflow-wrap:anywhere]">{{ a.cover_letter || unavailable }}</p>
          </section>
        </div>

        <aside class="min-w-0 space-y-5">
          <section v-if="a.documents.length" class="rounded-xl border border-line bg-card p-5" aria-labelledby="files-h">
            <h2 id="files-h" class="font-semibold">Your files</h2>
            <ul class="mt-2 divide-y divide-line">
              <li v-for="d in a.documents" :key="d.id" class="py-2 text-sm">
                <p class="text-xs uppercase tracking-wide text-muted">{{ docLabel(d) }}</p>
                <p class="truncate" :title="d.original_name">{{ d.original_name }}</p>
                <span class="mt-1 flex gap-2">
                  <button type="button" class="btn btn-sm bg-[#193B50] text-white hover:brightness-110" :aria-label="`Read ${d.original_name}`" @click="read(d)">Read</button>
                  <button type="button" class="btn btn-outline btn-sm" :aria-label="`Download ${d.original_name}`" @click="download(d)">Download</button>
                </span>
              </li>
            </ul>
          </section>

          <section class="rounded-xl border border-line bg-card p-5" aria-labelledby="timeline-h">
            <h2 id="timeline-h" class="font-semibold">Timeline</h2>
            <ol class="mt-3 space-y-3 border-l-2 border-line pl-4 text-sm">
              <li v-for="e in [...a.events].reverse()" :key="e.id" class="relative">
                <span class="absolute -left-[1.4rem] top-1.5 h-2.5 w-2.5 rounded-full bg-[#159B83]" aria-hidden="true" />
                <p class="[overflow-wrap:anywhere]">{{ e.message }}</p>
                <p class="text-xs text-muted">{{ when(e.created_at) }}</p>
              </li>
            </ol>
          </section>

          <button v-if="WITHDRAWABLE.includes(a.status)" class="btn btn-ghost btn-sm w-full text-danger" @click="withdraw">Withdraw application</button>
        </aside>
      </div>
    </template>
  </div>
</template>
