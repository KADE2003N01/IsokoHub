<script setup>
// /careers/portal — the signed-in candidate's own applications (nobody else's): status,
// timeline, information requests (answer with text and PDF/JPG/PNG files), interviews and
// assessments, offers (accept / decline), withdrawal, and their candidate profile.
import { ref, onMounted, computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import api, { errMsg } from "../../composables/useApi.js";
import { useToast } from "../../composables/useToast.js";
import { confirmDialog } from "../../composables/useConfirm.js";
import { when } from "../../lib/format.js";
import UserRef from "../../components/ui/UserRef.vue";
import { useAuthStore } from "../../stores/auth.js";

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const toast = useToast();
const apps = ref(null);
const error = ref("");
const selected = ref(null);
const tab = ref("applications");

async function loadList() {
  try {
    apps.value = (await api.get("/careers/me/applications")).data.applications;
  } catch (e) {
    error.value = errMsg(e);
  }
}
async function open(id) {
  try {
    selected.value = (await api.get(`/careers/me/applications/${id}`)).data.application;
    router.replace({ query: { application: id } });
    api.post(`/careers/me/applications/${id}/read`).then(loadList).catch(() => null);
  } catch (e) {
    toast.error(errMsg(e));
  }
}
onMounted(async () => {
  await loadList();
  if (route.query.application) open(route.query.application);
});

const STATUS = {
  SUBMITTED: "Received", SHORTLISTED: "Shortlisted", INFO_REQUESTED: "Information requested", INTERVIEW: "Interview", ASSESSMENT: "Assessment", APPROVED: "Under final review",
  OFFERED: "Offer received", ACCEPTED: "Offer accepted", ONBOARDING: "Onboarding", APPOINTED: "Appointed", REJECTED: "Not selected", WITHDRAWN: "Withdrawn", DECLINED: "Offer declined",
};
const a = computed(() => selected.value);
const answers = ref({});
const files = ref({});
const busy = ref(false);
async function respond(req) {
  const fd = new FormData();
  fd.append("response", answers.value[req.id] || "");
  for (const f of files.value[req.id] || []) fd.append("documents", f);
  busy.value = true;
  try {
    selected.value = (await api.post(`/careers/me/applications/${a.value.id}/requests/${req.id}`, fd)).data.application;
    toast.success("Sent.");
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
    selected.value = (await api.post(`/careers/me/applications/${a.value.id}/assessments/${i.id}`, { submission: submission.value[i.id] || "" })).data.application;
    toast.success("Assessment submitted.");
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
    selected.value = (await api.post(`/careers/me/applications/${a.value.id}/offers/${o.id}`, { decision })).data.application;
    loadList();
  } catch (e) {
    toast.error(errMsg(e));
  }
}
async function withdraw() {
  if (!(await confirmDialog({ title: "Withdraw your application?", body: "This can't be undone. You can apply again for other positions.", confirmLabel: "Withdraw", danger: true }))) return;
  try {
    selected.value = (await api.post(`/careers/me/applications/${a.value.id}/withdraw`)).data.application;
    loadList();
  } catch (e) {
    toast.error(errMsg(e));
  }
}
async function download(d) {
  try {
    const r = await api.get(`/careers/me/applications/${a.value.id}/documents/${d.id}`, { responseType: "blob" });
    const url = URL.createObjectURL(r.data);
    Object.assign(document.createElement("a"), { href: url, download: d.original_name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e) {
    toast.error(errMsg(e));
  }
}

// ── Profile ──
const profile = ref({ headline: "", phone: "", location: "", summary: "", links: "" });
const account = ref(null);
watch(tab, async (v) => {
  if (v !== "profile" || account.value) return;
  const { data } = await api.get("/careers/me/profile");
  account.value = data.account;
  if (data.profile) profile.value = { ...data.profile, links: (data.profile.links || []).join("\n") };
});
async function saveProfile() {
  try {
    await api.put("/careers/me/profile", { ...profile.value, links: profile.value.links.split(/\s+/).filter(Boolean) });
    toast.success("Profile saved.");
  } catch (e) {
    toast.error(errMsg(e));
  }
}
const WITHDRAWABLE = ["SUBMITTED", "SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT", "APPROVED", "OFFERED"];
const unavailable = "Unavailable in this application record";
const accountAtSubmission = (data) => {
  if (data?.accountIdentity) return `${data.accountIdentity.displayName} · ${data.accountIdentity.email}`;
  if (data?.name || data?.email) return `Legacy snapshot: ${data.name || unavailable} · ${data.email || unavailable}`;
  return unavailable;
};
const availabilityAtSubmission = (data) => {
  if (data?.availableImmediately === true) return "Available immediately";
  if (data?.availableFrom) return new Date(`${data.availableFrom}T00:00:00`).toLocaleDateString();
  return unavailable;
};
</script>

<template>
  <div class="mx-auto max-w-5xl px-4 py-10 sm:px-6">
    <p class="eyebrow">Candidate Portal</p>
    <h1 class="display mt-1 text-3xl font-semibold">My applications</h1>
    <p class="mt-2 text-sm text-ink-2">Only you can see your applications here. <RouterLink to="/careers" class="link">Open positions</RouterLink></p>
    <p v-if="auth.user?.user_ref" class="mt-1"><UserRef :value="auth.user.user_ref" copy /></p>
    <div class="mt-5 flex gap-1 border-b border-line">
      <button v-for="t in [{ k: 'applications', l: 'Applications' }, { k: 'profile', l: 'Candidate profile' }]" :key="t.k" class="-mb-px border-b-2 px-3 py-2 text-sm font-medium" :class="tab === t.k ? 'border-forest text-ink' : 'border-transparent text-ink-2'" @click="tab = t.k">{{ t.l }}</button>
    </div>

    <template v-if="tab === 'applications'">
      <p v-if="error" class="mt-6 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>
      <div v-else-if="!apps" class="skeleton mt-6 h-40 rounded-xl" />
      <p v-else-if="!apps.length" class="mt-6 rounded-xl border border-dashed border-line-3 px-6 py-12 text-center text-ink-2">You haven't applied for anything yet. <RouterLink to="/careers" class="link">See open positions</RouterLink></p>
      <div v-else class="mt-6 grid gap-6 lg:grid-cols-[18rem_1fr]">
        <ul class="space-y-2">
          <li v-for="x in apps" :key="x.id">
            <button class="w-full rounded-xl border p-3 text-left text-sm" :class="a?.id === x.id ? 'border-forest bg-forest-soft' : 'border-line bg-card'" @click="open(x.id)">
              <p class="font-medium">{{ x.vacancy.title }} <span v-if="x.unread" class="ml-1 rounded-full bg-forest px-1.5 text-xs text-white">{{ x.unread }}</span></p>
              <p class="text-xs text-muted">{{ STATUS[x.status] || x.status }} · {{ new Date(x.submittedAt).toLocaleDateString() }}</p>
            </button>
          </li>
        </ul>
        <section v-if="a" class="card p-5">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div><h2 class="text-xl font-semibold">{{ a.vacancy.title }}</h2><p class="text-sm text-muted">Applied {{ when(a.submitted_at) }}</p></div>
            <span class="tag bg-forest-soft text-forest">{{ STATUS[a.status] || a.status }}</span>
          </div>

          <div v-for="o in a.offers.filter((o) => o.status === 'ISSUED')" :key="o.id" class="mt-5 rounded-lg border border-forest/40 bg-forest-soft p-4">
            <h3 class="font-semibold">Offer: {{ o.title }}</h3>
            <p class="mt-1 whitespace-pre-line text-sm">{{ o.terms }}</p>
            <p class="mt-1 text-xs text-muted">{{ o.employment_type.toLowerCase() }}<template v-if="o.start_date"> · starts {{ new Date(o.start_date).toLocaleDateString() }}</template><template v-if="o.expires_at"> · answer by {{ new Date(o.expires_at).toLocaleDateString() }}</template></p>
            <div class="mt-3 flex gap-2"><button class="btn btn-primary btn-sm" @click="offer(o, 'accept')">Accept offer</button><button class="btn btn-outline btn-sm" @click="offer(o, 'decline')">Decline</button></div>
          </div>

          <template v-for="r in a.requests" :key="r.id">
            <div class="mt-5 rounded-lg border border-line p-4">
              <p class="text-xs font-semibold uppercase tracking-wide text-muted">Information request · {{ when(r.created_at) }}<template v-if="r.due_at"> · due {{ new Date(r.due_at).toLocaleDateString() }}</template></p>
              <p class="mt-1 text-sm">{{ r.message }}</p>
              <template v-if="r.responded_at">
                <p class="mt-2 text-sm text-ink-2">Your answer: {{ r.response_text || "(files only)" }}</p>
                <p v-for="d in r.documents" :key="d.id" class="text-sm"><button class="link" @click="download(d)">{{ d.original_name }}</button></p>
              </template>
              <form v-else class="mt-3" @submit.prevent="respond(r)">
                <label class="label" :for="`ans-${r.id}`">Your answer</label>
                <textarea :id="`ans-${r.id}`" v-model="answers[r.id]" class="field min-h-20" />
                <label class="label mt-2" :for="`files-${r.id}`">Documents (PDF, JPG or PNG, up to 5 MB each, max 3)</label>
                <input :id="`files-${r.id}`" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" class="text-sm" @change="(e) => (files[r.id] = [...e.target.files].slice(0, 3))" />
                <p class="hint">Files are stored privately and seen only by the IsokoHub recruitment team.</p>
                <button class="btn btn-primary btn-sm mt-2" :disabled="busy">Send</button>
              </form>
            </div>
          </template>

          <div class="mt-5 rounded-lg border border-line p-4">
            <h3 class="font-semibold">Application details</h3>
            <dl class="mt-3 grid gap-3 text-sm sm:grid-cols-2">
              <div><dt class="text-xs text-muted">Legal name (applicant-declared)</dt><dd>{{ a.application_data?.legalName || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Account identity at submission</dt><dd>{{ accountAtSubmission(a.application_data) }}</dd></div>
              <div><dt class="text-xs text-muted">Phone</dt><dd>{{ a.application_data?.phone || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Alternative phone</dt><dd>{{ a.application_data?.alternativePhone || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Country</dt><dd>{{ a.application_data?.country || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">City or location</dt><dd>{{ a.application_data?.city || unavailable }}</dd></div>
              <div v-if="a.application_data?.location"><dt class="text-xs text-muted">Legacy location (not separated)</dt><dd>{{ a.application_data.location }}</dd></div>
              <div><dt class="text-xs text-muted">Employment status</dt><dd>{{ a.application_data?.employmentStatus || unavailable }}<template v-if="a.application_data?.employmentStatusOther"> — {{ a.application_data.employmentStatusOther }}</template></dd></div>
              <div><dt class="text-xs text-muted">Highest qualification</dt><dd>{{ a.application_data?.education?.level || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Institution</dt><dd>{{ a.application_data?.education?.institution || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Field of study</dt><dd>{{ a.application_data?.education?.fieldOfStudy || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Graduation year</dt><dd>{{ a.application_data?.education?.graduationYear || unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Relevant experience</dt><dd>{{ a.application_data?.experience?.years != null ? `${a.application_data.experience.years} years` : unavailable }}</dd></div>
              <div><dt class="text-xs text-muted">Available from</dt><dd>{{ availabilityAtSubmission(a.application_data) }}</dd></div>
            </dl>
            <p class="mt-3 whitespace-pre-line text-sm"><strong>Experience summary:</strong> {{ a.application_data?.experience?.summary || unavailable }}</p>
            <p class="mt-1 text-sm"><strong>Professional and technical skills:</strong> {{ a.application_data?.skills?.join(", ") || unavailable }}</p>
            <p class="mt-1 text-sm"><strong>Personal strengths:</strong> {{ a.application_data?.softSkills?.join(", ") || unavailable }}</p>
            <div class="mt-3 text-sm">
              <strong>Profile and portfolio links:</strong>
              <ul class="mt-1 space-y-1">
                <li v-for="link in a.application_data?.profileLinks || []" :key="link"><a class="link break-all" :href="link" target="_blank" rel="noopener noreferrer">{{ link }}</a></li>
                <li v-if="!a.application_data?.profileLinks?.length" class="text-muted">{{ unavailable }}</li>
              </ul>
            </div>
            <div class="mt-3 text-sm"><strong>Application statement:</strong><p class="mt-1 whitespace-pre-line">{{ a.cover_letter || unavailable }}</p></div>
          </div>
          <div v-if="a.documents.length" class="mt-5 rounded-lg border border-line p-4">
            <h3 class="font-semibold">Your application files</h3>
            <p v-for="d in a.documents" :key="d.id" class="mt-1 text-sm">
              <span class="mr-2 text-xs uppercase text-muted">{{ d.kind.replace("_", " ").toLowerCase() }}</span>
              <strong v-if="d.requirement_label">{{ d.requirement_label }}: </strong>
              <strong v-else-if="d.category">{{ d.category.replaceAll("_", " ").toLowerCase() }}: </strong>
              <button class="link" @click="download(d)">{{ d.original_name }}</button>
            </p>
          </div>

          <div v-for="i in a.interviews" :key="i.id" class="mt-5 rounded-lg border border-line p-4 text-sm">
            <p class="font-semibold">{{ i.kind === "ASSESSMENT" ? "Assessment" : "Interview" }} · {{ when(i.scheduled_at) }} · {{ i.duration_minutes }} min <span class="text-muted">({{ i.status.toLowerCase() }})</span></p>
            <p v-if="i.location" class="text-ink-2">{{ i.location }}</p>
            <p v-if="i.instructions" class="mt-1 whitespace-pre-line text-ink-2">{{ i.instructions }}</p>
            <p v-if="i.submitted_at" class="mt-2 text-ink-2">Submitted {{ when(i.submitted_at) }}.</p>
            <form v-else-if="i.kind === 'ASSESSMENT' && i.status === 'SCHEDULED'" class="mt-3" @submit.prevent="submitAssessment(i)">
              <label class="label" :for="`sub-${i.id}`">Your answer</label>
              <textarea :id="`sub-${i.id}`" v-model="submission[i.id]" class="field min-h-32" />
              <button class="btn btn-primary btn-sm mt-2" :disabled="busy">Submit assessment</button>
            </form>
          </div>

          <h3 class="mt-6 text-sm font-semibold">Timeline</h3>
          <ol class="mt-2 space-y-1.5 text-sm">
            <li v-for="e in a.events" :key="e.id" class="flex gap-2"><span class="shrink-0 text-xs text-muted">{{ when(e.created_at) }}</span><span>{{ e.message }}</span></li>
          </ol>
          <button v-if="WITHDRAWABLE.includes(a.status)" class="btn btn-ghost btn-sm mt-6 text-danger" @click="withdraw">Withdraw application</button>
        </section>
        <p v-else class="text-sm text-muted">Choose an application.</p>
      </div>
    </template>

    <form v-else class="card mt-6 max-w-2xl space-y-4 p-5" @submit.prevent="saveProfile">
      <p v-if="account" class="text-sm text-ink-2">Applying as <strong>{{ account.name }}</strong> ({{ account.email }}){{ account.emailVerified ? "" : " — confirm your email before applying" }}.</p>
      <div><label class="label" for="p-head">Headline</label><input id="p-head" v-model="profile.headline" class="field" maxlength="140" placeholder="e.g. Customer service specialist" /></div>
      <div class="grid gap-4 sm:grid-cols-2">
        <div><label class="label" for="p-phone">Phone</label><input id="p-phone" v-model="profile.phone" class="field" maxlength="30" /></div>
        <div><label class="label" for="p-loc">Location</label><input id="p-loc" v-model="profile.location" class="field" maxlength="120" /></div>
      </div>
      <div><label class="label" for="p-sum">About you</label><textarea id="p-sum" v-model="profile.summary" class="field min-h-28" maxlength="3000" /></div>
      <div><label class="label" for="p-links">Links (one per line, https://…)</label><textarea id="p-links" v-model="profile.links" class="field min-h-16" /></div>
      <button class="btn btn-primary">Save profile</button>
    </form>
  </div>
</template>
