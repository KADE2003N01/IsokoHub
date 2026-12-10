<script setup>
// /careers/:id (?invite=… for invite-only roles) — vacancy details and the application form.
import { ref, onMounted, computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import api, { errMsg, errCode } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { VACANCY_STATES, attachmentUrl, fileSize } from "../../lib/careers.js";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const invite = computed(() => (route.query.invite ? String(route.query.invite) : ""));
const vacancy = ref(null);
const error = ref("");
const cover = ref("");
const application = ref({
  legalName: "",
  phone: "",
  alternativePhone: "",
  country: "",
  city: "",
  employmentStatus: "",
  employmentStatusOther: "",
  educationLevel: "",
  institution: "",
  fieldOfStudy: "",
  graduationYear: "",
  experienceYears: "",
  experienceSummary: "",
  skills: "",
  softSkills: "",
  profileLinks: "",
  availableFrom: "",
  availableImmediately: false,
  declaration: false,
});
const cvFile = ref(null);
const supportingFiles = ref([]);
const optionalDocuments = ref([]);
const optionalDocumentCategories = [
  { value: "REFERENCE", label: "Reference material" },
  { value: "ACADEMIC_CERTIFICATE", label: "Academic certificate" },
  { value: "PROFESSIONAL_CERTIFICATE", label: "Professional certificate" },
  { value: "PORTFOLIO", label: "Portfolio" },
  { value: "OTHER", label: "Other relevant document" },
];
const busy = ref(false);
const formError = ref("");
const today = new Date().toISOString().slice(0, 10);
onMounted(async () => {
  try {
    vacancy.value = (await api.get(`/careers/vacancies/${route.params.id}`, { params: invite.value ? { invite: invite.value } : {} })).data.vacancy;
    if (auth.isAuthenticated && ["CUSTOMER", "VENDOR", "CANDIDATE"].includes(auth.user?.role)) {
      const { data } = await api.get("/careers/me/profile").catch(() => ({ data: null }));
      if (data) {
        application.value.phone = data.profile?.phone || data.account.phone || "";
        application.value.profileLinks = (data.profile?.links || []).join("\n");
      }
    }
  } catch (e) {
    error.value = e.response?.status === 404 ? "This vacancy isn't open (it may have closed, or the invitation link has expired)." : errMsg(e);
  }
});
const canApply = computed(() => auth.isAuthenticated && ["CUSTOMER", "VENDOR", "CANDIDATE"].includes(auth.user?.role));
const requiredDocuments = computed(() => vacancy.value?.document_requirements || []);
function addOptionalDocument() {
  if (optionalDocuments.value.length < 5) optionalDocuments.value.push({ category: "REFERENCE", file: null });
}
async function apply() {
  formError.value = "";
  if (cover.value.trim().length < 30) return (formError.value = "Tell us a little more (at least 30 characters).");
  if (!cvFile.value) return (formError.value = "Upload your CV.");
  if (requiredDocuments.value.some((requirement) => !supportingFiles.value[requirement.id])) return (formError.value = "Upload one file for every required supporting document.");
  if (optionalDocuments.value.some((document) => !document.file)) return (formError.value = "Choose a file or remove each incomplete optional document row.");
  const skills = application.value.skills.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  const softSkills = application.value.softSkills.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
  if (!skills.length || !softSkills.length) return (formError.value = "Add at least one technical or role-related skill and one personal strength.");
  if (!application.value.declaration) return (formError.value = "Confirm that your application details are accurate.");
  busy.value = true;
  try {
    const form = new FormData();
    form.append("coverLetter", cover.value);
    form.append("applicationData", JSON.stringify({
      ...application.value,
      skills,
      softSkills,
      profileLinks: application.value.profileLinks.split(/\r?\n/).map((link) => link.trim()).filter(Boolean),
      experienceYears: Number(application.value.experienceYears),
      declaration: application.value.declaration,
    }));
    form.append("cv", cvFile.value);
    for (const requirement of requiredDocuments.value) {
      form.append(`requirement_${requirement.id}`, supportingFiles.value[requirement.id]);
    }
    for (const document of optionalDocuments.value) {
      form.append(`optional_${document.category}`, document.file);
    }
    if (invite.value) form.append("inviteToken", invite.value);
    const { data } = await api.post(`/careers/vacancies/${route.params.id}/apply`, form);
    router.push(`/careers/portal?application=${data.application.id}`);
  } catch (e) {
    formError.value = errCode(e) === "EMAIL_NOT_VERIFIED" ? "Confirm your email address first (check your inbox), then apply." : errMsg(e);
  } finally {
    busy.value = false;
  }
}
const type = (t) => ({ EMPLOYEE: "Employee", CONTRACTOR: "Contractor", VOLUNTEER: "Volunteer" })[t] || t;
</script>

<template>
  <div class="mx-auto max-w-3xl px-4 py-10 sm:px-6">
    <RouterLink to="/careers" class="link text-sm">← All positions</RouterLink>
    <p v-if="error" class="mt-6 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>
    <div v-else-if="!vacancy" class="skeleton mt-6 h-64 rounded-xl" />
    <div v-else-if="vacancy.state === 'ARCHIVED'" class="mt-6 rounded-xl border border-line bg-card px-6 py-10 text-center">
      <h1 class="display text-2xl font-semibold">{{ vacancy.title }}</h1>
      <p class="mt-2 text-ink-2">This position is no longer available and isn't accepting applications.</p>
      <RouterLink to="/careers" class="btn btn-outline mt-5">See current positions</RouterLink>
    </div>
    <template v-else>
      <span class="tag mt-4 inline-block" :class="VACANCY_STATES[vacancy.state]?.cls">{{ VACANCY_STATES[vacancy.state]?.label }}</span>
      <h1 class="display mt-2 text-3xl font-semibold">{{ vacancy.title }}</h1>
      <p class="mt-2 text-sm text-muted">{{ type(vacancy.employment_type) }}<template v-if="vacancy.location"> · {{ vacancy.location }}</template><template v-if="vacancy.deadline"> · apply by {{ new Date(vacancy.deadline).toLocaleDateString() }}</template><template v-if="vacancy.visibility === 'INVITE_ONLY'"> · personal invitation</template></p>
      <p class="mt-5 text-lg text-ink-2">{{ vacancy.summary }}</p>
      <p v-if="vacancy.department" class="mt-2 text-sm text-muted">{{ vacancy.department }}</p>
      <h2 class="mt-6 font-semibold">About the role</h2>
      <p class="mt-2 whitespace-pre-line text-ink-2">{{ vacancy.description }}</p>
      <template v-if="vacancy.responsibilities">
        <h2 class="mt-6 font-semibold">Responsibilities</h2>
        <p class="mt-2 whitespace-pre-line text-ink-2">{{ vacancy.responsibilities }}</p>
      </template>
      <template v-if="vacancy.requirements">
        <h2 class="mt-6 font-semibold">What we're looking for</h2>
        <p class="mt-2 whitespace-pre-line text-ink-2">{{ vacancy.requirements }}</p>
      </template>
      <template v-if="vacancy.preferred_qualifications">
        <h2 class="mt-6 font-semibold">Preferred qualifications</h2>
        <p class="mt-2 whitespace-pre-line text-ink-2">{{ vacancy.preferred_qualifications }}</p>
      </template>
      <template v-if="vacancy.experience_requirements">
        <h2 class="mt-6 font-semibold">Relevant experience</h2>
        <p class="mt-2 whitespace-pre-line text-ink-2">{{ vacancy.experience_requirements }}</p>
      </template>
      <template v-if="vacancy.skills?.length">
        <h2 class="mt-6 font-semibold">Relevant skills</h2>
        <p class="mt-2 text-ink-2">{{ vacancy.skills.join(" · ") }}</p>
      </template>

      <section v-if="vacancy.attachments?.length" class="mt-8" aria-labelledby="docs-h">
        <h2 id="docs-h" class="font-semibold">Documents</h2>
        <ul class="mt-2 divide-y divide-line rounded-xl border border-line bg-card">
          <li v-for="a in vacancy.attachments" :key="a.id" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <span class="min-w-0">
              <span class="block font-medium">{{ a.title }}</span>
              <span v-if="a.description" class="block text-sm text-ink-2">{{ a.description }}</span>
              <span class="block text-xs text-muted">{{ a.original_name }}<template v-if="a.size_bytes"> · {{ fileSize(a.size_bytes) }}</template></span>
            </span>
            <a :href="attachmentUrl(vacancy.id, a.id, invite)" class="btn btn-outline btn-sm" download>Download</a>
          </li>
        </ul>
      </section>

      <section v-if="vacancy.state === 'UPCOMING'" class="card mt-8 p-5">
        <h2 class="font-semibold">Applications open soon</h2>
        <p class="mt-1 text-sm text-ink-2">You can apply from <strong>{{ new Date(vacancy.applications_open_at).toLocaleString() }}</strong>. Read the details now and come back then.</p>
      </section>
      <section v-else-if="vacancy.state === 'CLOSED'" class="card mt-8 p-5">
        <h2 class="font-semibold">Applications are closed</h2>
        <p class="mt-1 text-sm text-ink-2">This position no longer accepts applications. If you already applied, follow your application in <RouterLink to="/careers/portal" class="link">My applications</RouterLink>.</p>
      </section>
      <section v-else class="card mt-8 p-5">
        <h2 class="font-semibold">Apply</h2>
        <template v-if="!auth.isAuthenticated">
          <p class="mt-1 text-sm text-ink-2">Sign in with an existing customer/vendor account or create a restricted candidate account. You'll follow your application in the Candidate Portal.</p>
          <div class="mt-3 flex gap-2">
            <RouterLink :to="{ name: 'login', query: { redirect: route.fullPath } }" class="btn btn-primary">Sign in</RouterLink>
            <RouterLink :to="{ name: 'candidate-register', query: { redirect: route.fullPath } }" class="btn btn-outline">Create candidate account</RouterLink>
          </div>
        </template>
        <p v-else-if="!canApply" class="mt-1 text-sm text-ink-2">Use a customer, vendor or candidate account to apply.</p>
        <form v-else class="mt-3" @submit.prevent="apply">
          <p class="text-sm text-ink-2">Applying with <strong>{{ auth.user.name }}</strong> ({{ auth.user.email }}). Recruitment data is only used to assess your application. This does not grant marketplace, business or platform access.</p>
          <h3 class="mt-5 font-semibold">Personal information</h3>
          <div class="mt-3 grid gap-3 sm:grid-cols-2">
            <div><label class="label" for="app-legal-name">Full legal name</label><input id="app-legal-name" v-model="application.legalName" class="field" autocomplete="name" required maxlength="120" /></div>
            <div><label class="label" for="app-phone">Phone number</label><input id="app-phone" v-model="application.phone" class="field" type="tel" autocomplete="tel" required maxlength="30" /></div>
            <div><label class="label" for="app-alt-phone">Alternative phone (optional)</label><input id="app-alt-phone" v-model="application.alternativePhone" class="field" type="tel" autocomplete="tel" maxlength="30" /></div>
            <div><label class="label" for="app-country">Current country</label><input id="app-country" v-model="application.country" class="field" autocomplete="country-name" required maxlength="80" /></div>
            <div><label class="label" for="app-city">Current city or location</label><input id="app-city" v-model="application.city" class="field" autocomplete="address-level2" required maxlength="120" /></div>
          </div>
          <h3 class="mt-5 font-semibold">Employment and education</h3>
          <div class="mt-3 grid gap-3 sm:grid-cols-2">
            <div>
              <label class="label" for="app-employment-status">Current employment status</label>
              <select id="app-employment-status" v-model="application.employmentStatus" class="field" required>
                <option value="" disabled>Select status</option>
                <option value="EMPLOYED">Employed</option>
                <option value="SELF_EMPLOYED">Self-employed</option>
                <option value="UNEMPLOYED">Unemployed</option>
                <option value="STUDENT">Student</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
            <div v-if="application.employmentStatus === 'OTHER'"><label class="label" for="app-employment-other">Please explain</label><input id="app-employment-other" v-model="application.employmentStatusOther" class="field" required maxlength="300" /></div>
            <div><label class="label" for="app-education">Highest education level</label><input id="app-education" v-model="application.educationLevel" class="field" required maxlength="80" /></div>
            <div><label class="label" for="app-institution">Institution</label><input id="app-institution" v-model="application.institution" class="field" required maxlength="160" /></div>
            <div><label class="label" for="app-field">Field of study</label><input id="app-field" v-model="application.fieldOfStudy" class="field" required maxlength="120" /></div>
            <div><label class="label" for="app-year">Graduation year (optional)</label><input id="app-year" v-model="application.graduationYear" type="number" class="field" min="1950" :max="new Date().getFullYear() + 10" /></div>
          </div>
          <h3 class="mt-5 font-semibold">Experience and skills</h3>
          <div class="mt-3 grid gap-3 sm:grid-cols-2">
            <div><label class="label" for="app-years">Relevant experience (years)</label><input id="app-years" v-model="application.experienceYears" type="number" class="field" min="0" max="60" step="0.5" required /></div>
          </div>
          <div class="mt-3"><label class="label" for="app-experience">Describe your relevant experience</label><textarea id="app-experience" v-model="application.experienceSummary" class="field min-h-24" maxlength="3000" required /></div>
          <div class="mt-3"><label class="label" for="app-skills">Role-related skills (separate with commas)</label><input id="app-skills" v-model="application.skills" class="field" required placeholder="e.g. customer service, Excel" /></div>
          <div class="mt-3"><label class="label" for="app-strengths">Personal strengths (separate with commas)</label><input id="app-strengths" v-model="application.softSkills" class="field" required placeholder="e.g. communication, teamwork" /></div>
          <div class="mt-3"><label class="label" for="app-links">Candidate profile or portfolio links (optional, one per line)</label><textarea id="app-links" v-model="application.profileLinks" class="field min-h-20" maxlength="10240" placeholder="https://…" /></div>
          <div class="mt-3 grid gap-3 sm:grid-cols-2">
            <div v-if="!vacancy.allow_immediate_availability"><label class="label" for="app-available">Available from</label><input id="app-available" v-model="application.availableFrom" type="date" :min="today" class="field" required /></div>
            <label v-else class="flex items-center gap-2 text-sm"><input v-model="application.availableImmediately" type="checkbox" /><span>I am available immediately</span></label>
            <div v-if="vacancy.allow_immediate_availability && !application.availableImmediately"><label class="label" for="app-available">Available from</label><input id="app-available" v-model="application.availableFrom" type="date" :min="today" class="field" required /></div>
          </div>
          <h3 class="mt-5 font-semibold">Application documents</h3>
          <div class="mt-3"><label class="label" for="app-cv">CV / résumé (required)</label><input id="app-cv" type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" class="text-sm" required @change="(e) => (cvFile = e.target.files[0] || null)" /><p class="hint">PDF, JPG or PNG, up to 5 MB. Stored privately.</p></div>
          <div v-if="requiredDocuments.length" class="mt-3 space-y-3">
            <p class="label">Required supporting documents</p>
            <div v-for="doc in requiredDocuments" :key="doc.id"><label class="label" :for="`app-doc-${doc.id}`">{{ doc.label }}</label><input :id="`app-doc-${doc.id}`" type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" class="text-sm" required @change="(e) => (supportingFiles[doc.id] = e.target.files[0] || null)" /></div>
          </div>
          <div class="mt-4">
            <p class="label">Optional supporting documents</p>
            <p class="hint">References, academic or professional certificates, portfolio samples, or other relevant documents. Profile photos are not required.</p>
            <div v-for="(doc, index) in optionalDocuments" :key="index" class="mt-2 flex flex-wrap items-center gap-2">
              <select v-model="doc.category" class="field min-w-48" :aria-label="`Optional document type ${index + 1}`">
                <option v-for="category in optionalDocumentCategories" :key="category.value" :value="category.value">{{ category.label }}</option>
              </select>
              <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" class="min-w-0 flex-1 text-sm" @change="(e) => (doc.file = e.target.files[0] || null)" />
              <button type="button" class="btn btn-ghost btn-sm" @click="optionalDocuments.splice(index, 1)">Remove</button>
            </div>
            <button v-if="optionalDocuments.length < 5" type="button" class="btn btn-outline btn-sm mt-2" @click="addOptionalDocument">Add optional document</button>
          </div>
          <label class="label mt-5" for="cover">Application statement</label>
          <textarea id="cover" v-model="cover" class="field min-h-40" maxlength="6000" required placeholder="Explain why you want to join IsokoHub; why you are suitable for this vacancy; your relevant qualifications and experience; your professional and technical strengths; the responsibilities you can handle; and what you expect to contribute to IsokoHub." />
          <p class="hint">Write at least 30 characters. Your application is shared with authorized recruitment reviewers only.</p>
          <label class="mt-4 flex items-start gap-2 text-sm text-ink-2"><input v-model="application.declaration" type="checkbox" class="mt-1" /><span>I confirm that the information and documents in this application are accurate.</span></label>
          <p v-if="formError" class="mt-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">{{ formError }}</p>
          <button class="btn btn-primary mt-3" :disabled="busy">{{ busy ? "Sending…" : "Submit application" }}</button>
        </form>
      </section>
    </template>
  </div>
</template>
