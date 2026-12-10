<script setup>
// /careers/:id/apply (?invite=… for invite-only roles): the application form on its own page,
// in four short steps. The vacancy details live on /careers/:id; the applicant comes here after
// choosing "Complete application". Required fields mirror the server
// (server/src/recruitment/applicationValidation.js), including the fields that depend on the
// employment status, the ID document, the contact channel and the 300–500 word statement.
import { ref, onMounted, computed, nextTick } from "vue";
import { useRoute, useRouter } from "vue-router";
import api, { errMsg, errCode } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { useToast } from "../../composables/useToast.js";
import FilePick from "../../components/ui/FilePick.vue";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const toast = useToast();
const invite = computed(() => (route.query.invite ? String(route.query.invite) : ""));
// The same page serves /careers/:id/apply and /candidate/vacancies/:id/apply (Candidate Portal).
const inPortal = computed(() => route.path.startsWith("/candidate"));
const backTo = computed(() => ({ name: inPortal.value ? "candidate-vacancy" : "vacancy", params: { id: route.params.id }, query: invite.value ? { invite: invite.value } : {} }));
const vacancy = ref(null);
const error = ref("");
const cover = ref("");
const application = ref({
  legalName: "",
  idNumber: "",
  phone: "",
  alternativePhone: "",
  contactChannels: [],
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
const idFile = ref(null);
const cvFile = ref(null);
const supportingFiles = ref({});
const optionalDocuments = ref([{ category: "ACADEMIC_CERTIFICATE", file: null }]);
const optionalDocumentCategories = [
  { value: "ACADEMIC_CERTIFICATE", label: "Academic certificate" },
  { value: "PROFESSIONAL_CERTIFICATE", label: "Professional certificate" },
  { value: "REFERENCE", label: "Reference material" },
  { value: "PORTFOLIO", label: "Portfolio" },
  { value: "OTHER", label: "Other relevant document" },
];
const busy = ref(false);
const formError = ref("");
const tried = ref(false);
const today = new Date().toISOString().slice(0, 10);
const thisYear = new Date().getFullYear();
const canApply = computed(() => auth.isAuthenticated && ["CUSTOMER", "VENDOR", "CANDIDATE"].includes(auth.user?.role));

onMounted(async () => {
  try {
    vacancy.value = (await api.get(`/careers/vacancies/${route.params.id}`, { params: invite.value ? { invite: invite.value } : {} })).data.vacancy;
    if (canApply.value) {
      const { data } = await api.get("/careers/me/profile").catch(() => ({ data: null }));
      if (data) {
        application.value.phone = data.profile?.phone || data.account.phone || "";
        application.value.profileLinks = (data.profile?.links || []).join("\n");
        if (data.profile?.location) application.value.city = data.profile.location;
      }
    }
  } catch (e) {
    error.value = e.response?.status === 404 ? "This vacancy isn't open (it may have closed, or the invitation link has expired)." : errMsg(e);
  }
});
const requiredDocuments = computed(() => vacancy.value?.document_requirements || []);

// ── Steps ──
const STEPS = [
  { title: "About you", hint: "Your legal name and ID number, phone, and how we should contact you." },
  { title: "Education and experience", hint: "Your current status, studies, experience, skills and availability." },
  { title: "Documents", hint: "Your ID or passport, your CV and at least one supporting document (PDF, JPG or PNG, up to 5 MB)." },
  { title: "Statement and submit", hint: "Write 300–500 words about why you fit the role, check your answers and send." },
];
const step = ref(0);

// Which fields the chosen employment status makes mandatory (same lists as the server).
const status = computed(() => application.value.employmentStatus);
const needsInstitution = computed(() => ["EMPLOYED", "SELF_EMPLOYED", "STUDENT"].includes(status.value));
const needsGraduationYear = computed(() => ["STUDENT", "EMPLOYED"].includes(status.value));
const needsExperienceYears = computed(() => ["STUDENT", "EMPLOYED", "SELF_EMPLOYED"].includes(status.value));
const institutionHint = computed(() => ({ STUDENT: "Your school or university", EMPLOYED: "Where you studied", SELF_EMPLOYED: "Where you studied" })[status.value] || "Where you studied (optional for your status)");
const needsDate = computed(() => !(vacancy.value?.allow_immediate_availability && application.value.availableImmediately));

// Application statement: 300–500 words.
const MIN_WORDS = 300;
const MAX_WORDS = 500;
// Links don't count as words (same rule as the server), so pasting a URL can't fill the statement.
const LINKS = /(?:https?:\/\/|www\.)[^\s]*?(?=(?:https?:\/\/|www\.)|\s|$)/gi;
const words = computed(() => (cover.value.replace(LINKS, " ").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length);
const wordsOk = computed(() => words.value >= MIN_WORDS && words.value <= MAX_WORDS);

function addOptionalDocument() {
  if (optionalDocuments.value.length < 5) optionalDocuments.value.push({ category: "REFERENCE", file: null });
}
const supportingCount = computed(() => Object.values(supportingFiles.value).filter(Boolean).length + optionalDocuments.value.filter((d) => d.file).length);
const listOf = (text) => text.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);

/** The first problem on a step ("" when the step is complete). */
function problemOn(n) {
  const a = application.value;
  if (n === 0) {
    if (a.legalName.trim().length < 2) return "Enter your full legal name exactly as it appears on your ID.";
    if (a.idNumber.replace(/[^A-Za-z0-9]/g, "").length < 5) return "Enter your national ID or passport number.";
    if (!a.phone.trim()) return "Enter your phone number.";
    if (!a.contactChannels.length) return "Choose how we should contact you first: phone, email or both.";
    if (!a.country.trim() || !a.city.trim()) return "Enter your current country and city.";
  }
  if (n === 1) {
    if (!a.employmentStatus) return "Choose your current employment status.";
    if (a.employmentStatus === "OTHER" && !a.employmentStatusOther.trim()) return "Explain your employment status.";
    if (!a.educationLevel.trim()) return "Enter your highest education level.";
    if (needsInstitution.value && !a.institution.trim()) return "Enter your institution.";
    if (!a.fieldOfStudy.trim()) return "Enter your field of study.";
    if (needsGraduationYear.value && !String(a.graduationYear).trim()) return "Enter your graduation year (or expected year).";
    if (needsExperienceYears.value && String(a.experienceYears).trim() === "") return "Enter your years of relevant experience (0 if none yet).";
    if (a.experienceSummary.trim().length < 2) return "Describe your relevant experience.";
    if (!listOf(a.skills).length) return "Add at least one role-related skill.";
    if (!listOf(a.softSkills).length) return "Add at least one personal strength.";
    if (needsDate.value && !a.availableFrom) return "Choose the date you can start.";
  }
  if (n === 2) {
    if (!idFile.value) return "Upload a photo or scan of your national ID or passport.";
    if (!cvFile.value) return "Upload your CV.";
    if (requiredDocuments.value.some((r) => !supportingFiles.value[r.id])) return "Upload one file for every required supporting document.";
    if (optionalDocuments.value.some((d) => !d.file)) return "Upload a file for each supporting document row, or remove the empty row.";
    if (!supportingCount.value) return "Add at least one supporting document (for example a certificate or a reference).";
  }
  if (n === 3) {
    if (!wordsOk.value) return `The application statement must be ${MIN_WORDS} to ${MAX_WORDS} words (now ${words.value}).`;
    if (!a.declaration) return "Confirm that your application details are accurate.";
  }
  return "";
}
const done = (n) => n < step.value && !problemOn(n);

async function goTo(n) {
  // Moving forward needs the current step complete; going back is always allowed.
  if (n > step.value) {
    for (let s = step.value; s < n; s++) {
      const p = problemOn(s);
      if (p) {
        step.value = s;
        tried.value = true;
        formError.value = p;
        return;
      }
    }
  }
  step.value = n;
  tried.value = false;
  formError.value = "";
  await nextTick();
  document.getElementById("apply-top")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function apply() {
  for (let s = 0; s < STEPS.length; s++) {
    const p = problemOn(s);
    if (p) {
      step.value = s;
      tried.value = true;
      formError.value = p;
      return;
    }
  }
  busy.value = true;
  formError.value = "";
  try {
    const a = application.value;
    const form = new FormData();
    form.append("coverLetter", cover.value);
    form.append("applicationData", JSON.stringify({
      ...a,
      skills: listOf(a.skills),
      softSkills: listOf(a.softSkills),
      profileLinks: a.profileLinks.split(/\r?\n/).map((link) => link.trim()).filter(Boolean),
      experienceYears: String(a.experienceYears).trim() === "" ? "" : Number(a.experienceYears),
      graduationYear: String(a.graduationYear).trim() === "" ? "" : Number(a.graduationYear),
      declaration: a.declaration,
    }));
    form.append("id_document", idFile.value);
    form.append("cv", cvFile.value);
    for (const requirement of requiredDocuments.value) form.append(`requirement_${requirement.id}`, supportingFiles.value[requirement.id]);
    for (const document of optionalDocuments.value) form.append(`optional_${document.category}`, document.file);
    if (invite.value) form.append("inviteToken", invite.value);
    const { data } = await api.post(`/careers/vacancies/${route.params.id}/apply`, form);
    toast.success(`We sent a confirmation to ${auth.user.email}. Track its status here at any time.`, "Application sent to the IsokoHub team");
    router.push(`/candidate/applications/${data.application.id}`);
  } catch (e) {
    formError.value = errCode(e) === "EMAIL_NOT_VERIFIED" ? "Confirm your email address first (check your inbox), then apply." : errMsg(e);
  } finally {
    busy.value = false;
  }
}

const miss = (bad) => tried.value && bad;
const STATUS_LABEL = { EMPLOYED: "Employed", SELF_EMPLOYED: "Self-employed", STUDENT: "Student (internship)", UNEMPLOYED: "Unemployed", OTHER: "Other" };
const fileCount = computed(() => [idFile.value, cvFile.value].filter(Boolean).length + supportingCount.value);
</script>

<template>
  <div :class="inPortal ? 'mx-auto max-w-4xl' : 'mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-10'">
    <RouterLink :to="backTo" class="link text-sm">← Back to the job details</RouterLink>
    <p v-if="error" class="mt-6 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>
    <div v-else-if="!vacancy" class="skeleton mt-6 h-64 rounded-xl" />
    <div v-else-if="vacancy.state !== 'OPEN'" class="card mt-6 p-6 text-center">
      <h1 class="display text-2xl font-semibold">{{ vacancy.title }}</h1>
      <p class="mt-2 text-ink-2">This position isn't accepting applications right now.</p>
      <RouterLink :to="backTo" class="btn btn-outline mt-4">See the job details</RouterLink>
    </div>
    <div v-else-if="!canApply" class="card mt-6 p-6">
      <p class="text-ink-2">Use a customer, vendor or candidate account to apply.</p>
    </div>

    <template v-else>
      <header id="apply-top" class="mt-4 scroll-mt-24">
        <p class="text-xs font-semibold uppercase tracking-wide text-[#159B83]">Application</p>
        <h1 class="display mt-1 text-2xl font-semibold sm:text-3xl">{{ vacancy.title }}</h1>
        <p class="mt-1 text-sm text-ink-2">Applying as <strong>{{ auth.user.name }}</strong> · <span class="text-[#159B83]">{{ auth.user.email }}</span></p>
      </header>

      <!-- How to complete it: the four steps, also used to move between them. -->
      <section class="mt-6 rounded-xl border border-line bg-card p-4 sm:p-5" aria-label="How to complete your application">
        <h2 class="text-sm font-semibold">How to complete your application</h2>
        <ol class="mt-3 grid gap-2 sm:grid-cols-4">
          <li v-for="(s, i) in STEPS" :key="s.title">
            <button
              type="button"
              class="flex w-full items-start gap-2 rounded-lg border p-2.5 text-left text-sm transition-colors"
              :class="i === step ? 'border-[#159B83] bg-[#159B83]/10' : 'border-line hover:bg-paper-2'"
              :aria-current="i === step ? 'step' : undefined"
              @click="goTo(i)"
            >
              <span
                class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold"
                :class="done(i) ? 'bg-[#159B83] text-white' : i === step ? 'bg-[#193B50] text-white' : 'bg-paper-2 text-ink-2'"
              >{{ done(i) ? "✓" : i + 1 }}</span>
              <span class="min-w-0 font-medium leading-tight">{{ s.title }}</span>
            </button>
          </li>
        </ol>
        <p class="mt-3 text-sm text-ink-2"><strong>Step {{ step + 1 }} of {{ STEPS.length }}:</strong> {{ STEPS[step].hint }} Fields marked <span class="text-danger">*</span> are required.</p>
      </section>

      <form class="card mt-4 p-5 sm:p-7" novalidate @submit.prevent="step === STEPS.length - 1 ? apply() : goTo(step + 1)">
        <!-- Step 1: About you -->
        <div v-show="step === 0">
          <h2 class="display text-xl font-semibold">1. About you</h2>
          <div class="mt-4 grid gap-4 sm:grid-cols-2">
            <div><label class="label" for="app-legal-name">Full legal name (as on your ID) <span class="text-danger" aria-hidden="true">*</span></label><input id="app-legal-name" v-model="application.legalName" class="field" :class="miss(application.legalName.trim().length < 2) && 'border-danger'" autocomplete="name" maxlength="120" placeholder="e.g. Uwase Marie Claire" /></div>
            <div><label class="label" for="app-id">National ID or passport number <span class="text-danger" aria-hidden="true">*</span></label><input id="app-id" v-model="application.idNumber" class="field" :class="miss(application.idNumber.replace(/[^A-Za-z0-9]/g, '').length < 5) && 'border-danger'" autocomplete="off" maxlength="30" placeholder="e.g. 1 1998 8 0012345 0 12" /><p class="hint">The name must match this ID. Seen only by recruitment reviewers.</p></div>
            <div><label class="label" for="app-phone">Phone number <span class="text-danger" aria-hidden="true">*</span></label><input id="app-phone" v-model="application.phone" class="field" :class="miss(!application.phone.trim()) && 'border-danger'" type="tel" autocomplete="tel" maxlength="30" placeholder="e.g. +250 788 123 456" /></div>
            <div><label class="label" for="app-alt-phone">Alternative phone <span class="font-normal text-muted">(optional)</span></label><input id="app-alt-phone" v-model="application.alternativePhone" class="field" type="tel" autocomplete="tel" maxlength="30" placeholder="e.g. +250 722 000 000" /></div>
            <fieldset class="sm:col-span-2">
              <legend class="label">Contact me first by <span class="text-danger" aria-hidden="true">*</span> <span class="font-normal text-muted">(choose one or both)</span></legend>
              <div class="flex flex-wrap gap-2">
                <label class="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm has-[:checked]:border-[#159B83] has-[:checked]:bg-[#159B83]/10" :class="miss(!application.contactChannels.length) ? 'border-danger' : 'border-line'"><input v-model="application.contactChannels" type="checkbox" value="PHONE" /> Phone <span class="text-muted">{{ application.phone || "(number above)" }}</span></label>
                <label class="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm has-[:checked]:border-[#159B83] has-[:checked]:bg-[#159B83]/10" :class="miss(!application.contactChannels.length) ? 'border-danger' : 'border-line'"><input v-model="application.contactChannels" type="checkbox" value="EMAIL" /> Email <span class="break-all text-[#159B83]">{{ auth.user.email }}</span></label>
              </div>
            </fieldset>
            <div><label class="label" for="app-country">Current country <span class="text-danger" aria-hidden="true">*</span></label><input id="app-country" v-model="application.country" class="field" :class="miss(!application.country.trim()) && 'border-danger'" autocomplete="country-name" maxlength="80" placeholder="e.g. Rwanda" /></div>
            <div><label class="label" for="app-city">Current city or location <span class="text-danger" aria-hidden="true">*</span></label><input id="app-city" v-model="application.city" class="field" :class="miss(!application.city.trim()) && 'border-danger'" autocomplete="address-level2" maxlength="120" placeholder="e.g. Kigali, Gasabo" /></div>
          </div>
        </div>

        <!-- Step 2: Education and experience -->
        <div v-show="step === 1">
          <h2 class="display text-xl font-semibold">2. Education and experience</h2>
          <div class="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label class="label" for="app-employment-status">Current employment status <span class="text-danger" aria-hidden="true">*</span></label>
              <select id="app-employment-status" v-model="application.employmentStatus" class="field" :class="miss(!application.employmentStatus) && 'border-danger'">
                <option value="" disabled>Select your status</option>
                <option v-for="(label, key) in STATUS_LABEL" :key="key" :value="key">{{ label }}</option>
              </select>
            </div>
            <div v-if="application.employmentStatus === 'OTHER'"><label class="label" for="app-employment-other">Please explain <span class="text-danger" aria-hidden="true">*</span></label><input id="app-employment-other" v-model="application.employmentStatusOther" class="field" :class="miss(!application.employmentStatusOther.trim()) && 'border-danger'" maxlength="300" placeholder="e.g. Volunteering, career break" /></div>
            <div><label class="label" for="app-education">Highest education level <span class="text-danger" aria-hidden="true">*</span></label><input id="app-education" v-model="application.educationLevel" class="field" :class="miss(!application.educationLevel.trim()) && 'border-danger'" maxlength="80" placeholder="e.g. Bachelor's degree, A2, Diploma" /></div>
            <div><label class="label" for="app-institution">Institution <span v-if="needsInstitution" class="text-danger" aria-hidden="true">*</span><span v-else class="font-normal text-muted">(optional)</span></label><input id="app-institution" v-model="application.institution" class="field" :class="miss(needsInstitution && !application.institution.trim()) && 'border-danger'" maxlength="160" :placeholder="`e.g. University of Rwanda · ${institutionHint}`" /></div>
            <div><label class="label" for="app-field">Field of study <span class="text-danger" aria-hidden="true">*</span></label><input id="app-field" v-model="application.fieldOfStudy" class="field" :class="miss(!application.fieldOfStudy.trim()) && 'border-danger'" maxlength="120" placeholder="e.g. Computer Science, Business" /></div>
            <div><label class="label" for="app-year">Graduation year <span v-if="needsGraduationYear" class="text-danger" aria-hidden="true">*</span><span v-else class="font-normal text-muted">(optional)</span></label><input id="app-year" v-model="application.graduationYear" type="number" class="field" :class="miss(needsGraduationYear && !String(application.graduationYear).trim()) && 'border-danger'" min="1950" :max="thisYear + 10" :placeholder="status === 'STUDENT' ? `Expected, e.g. ${thisYear + 1}` : `e.g. ${thisYear - 2}`" /></div>
            <div><label class="label" for="app-years">Relevant experience (years) <span v-if="needsExperienceYears" class="text-danger" aria-hidden="true">*</span><span v-else class="font-normal text-muted">(optional)</span></label><input id="app-years" v-model="application.experienceYears" type="number" class="field" :class="miss(needsExperienceYears && String(application.experienceYears).trim() === '') && 'border-danger'" min="0" max="60" step="0.5" placeholder="e.g. 2 (0 if none yet)" /></div>
          </div>
          <div class="mt-4"><label class="label" for="app-experience">Describe your relevant experience <span class="text-danger" aria-hidden="true">*</span></label><textarea id="app-experience" v-model="application.experienceSummary" class="field min-h-24" :class="miss(application.experienceSummary.trim().length < 2) && 'border-danger'" maxlength="3000" placeholder="Where you worked or studied, what you did and what you achieved. Internships, volunteering and school projects count." /></div>
          <div class="mt-4 grid gap-4 sm:grid-cols-2">
            <div><label class="label" for="app-skills">Role-related skills <span class="text-danger" aria-hidden="true">*</span></label><input id="app-skills" v-model="application.skills" class="field" :class="miss(!listOf(application.skills).length) && 'border-danger'" placeholder="Separate with commas, e.g. customer service, Excel" /></div>
            <div><label class="label" for="app-strengths">Personal strengths <span class="text-danger" aria-hidden="true">*</span></label><input id="app-strengths" v-model="application.softSkills" class="field" :class="miss(!listOf(application.softSkills).length) && 'border-danger'" placeholder="Separate with commas, e.g. communication, patience" /></div>
          </div>
          <div class="mt-4"><label class="label" for="app-links">Profile or portfolio links <span class="font-normal text-muted">(optional, one per line)</span></label><textarea id="app-links" v-model="application.profileLinks" class="field min-h-20" maxlength="10240" placeholder="https://linkedin.com/in/your-name" /></div>
          <div class="mt-4 grid gap-4 sm:grid-cols-2">
            <label v-if="vacancy.allow_immediate_availability" class="flex items-center gap-2 self-end text-sm"><input v-model="application.availableImmediately" type="checkbox" /><span>I am available immediately</span></label>
            <div v-if="needsDate"><label class="label" for="app-available">Available from <span class="text-danger" aria-hidden="true">*</span></label><input id="app-available" v-model="application.availableFrom" type="date" :min="today" class="field" :class="miss(!application.availableFrom) && 'border-danger'" /></div>
          </div>
        </div>

        <!-- Step 3: Documents -->
        <div v-show="step === 2">
          <h2 class="display text-xl font-semibold">3. Documents</h2>
          <p class="hint">PDF, JPG or PNG, up to 5 MB each. Stored privately. Drag a file onto a box, or use its upload button.</p>
          <div class="mt-4 space-y-4">
            <div><p class="label">National ID or passport (photo or scan) <span class="text-danger" aria-hidden="true">*</span></p><FilePick id="app-id-doc" v-model="idFile" label="Upload ID or passport" :invalid="tried" /><p class="hint">A clear photo or photocopy of the ID whose number you entered.</p></div>
            <div><p class="label">CV / résumé <span class="text-danger" aria-hidden="true">*</span></p><FilePick id="app-cv" v-model="cvFile" label="Upload CV" :invalid="tried" /></div>
            <div v-for="doc in requiredDocuments" :key="doc.id"><p class="label">{{ doc.label }} <span class="text-danger" aria-hidden="true">*</span></p><FilePick :id="`app-doc-${doc.id}`" :model-value="supportingFiles[doc.id] || null" :label="`Upload ${doc.label.toLowerCase()}`" :invalid="tried" @update:model-value="(f) => (supportingFiles[doc.id] = f)" /></div>
            <div>
              <p class="label">Supporting documents <span v-if="!requiredDocuments.length" class="text-danger" aria-hidden="true">*</span></p>
              <p class="hint">Choose the type, then add the file. Add at least one: an academic or professional certificate, a reference, or a portfolio sample.</p>
              <div v-for="(doc, index) in optionalDocuments" :key="index" class="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-line p-2">
                <select v-model="doc.category" class="field w-auto min-w-48" :aria-label="`Supporting document type ${index + 1}`">
                  <option v-for="category in optionalDocumentCategories" :key="category.value" :value="category.value">{{ category.label }}</option>
                </select>
                <FilePick v-model="doc.file" class="flex-1" :label="`Upload ${optionalDocumentCategories.find((c) => c.value === doc.category)?.label.toLowerCase()}`" :invalid="tried" />
                <button type="button" class="btn btn-ghost btn-sm" @click="optionalDocuments.splice(index, 1)">Remove</button>
              </div>
              <button v-if="optionalDocuments.length < 5" type="button" class="btn btn-outline btn-sm mt-2" @click="addOptionalDocument">+ Add another document</button>
            </div>
          </div>
        </div>

        <!-- Step 4: Statement and submit -->
        <div v-show="step === 3">
          <h2 class="display text-xl font-semibold">4. Statement and submit</h2>
          <label class="label mt-4" for="cover">Application statement <span class="text-danger" aria-hidden="true">*</span> <span class="font-normal text-muted">({{ MIN_WORDS }}–{{ MAX_WORDS }} words)</span></label>
          <textarea id="cover" v-model="cover" class="field min-h-64" :class="miss(!wordsOk) && 'border-danger'" maxlength="8000" placeholder="Explain why you want to join IsokoHub; why you are suitable for this vacancy; your relevant qualifications and experience; your professional and technical strengths; the responsibilities you can handle; and what you expect to contribute to IsokoHub." />
          <p class="mt-1 text-xs" :class="wordsOk ? 'text-[#159B83]' : words > MAX_WORDS ? 'text-danger' : 'text-muted'" aria-live="polite">
            {{ words }} / {{ MIN_WORDS }}–{{ MAX_WORDS }} words (links don't count)<template v-if="words < MIN_WORDS"> · {{ MIN_WORDS - words }} more needed</template><template v-else-if="words > MAX_WORDS"> · {{ words - MAX_WORDS }} too many</template>
          </p>

          <div class="mt-5 rounded-lg bg-paper-2 p-4 text-sm">
            <p class="font-semibold">Check before sending</p>
            <dl class="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr]">
              <dt class="text-muted">Legal name</dt><dd>{{ application.legalName || "—" }}</dd>
              <dt class="text-muted">Phone</dt><dd>{{ application.phone || "—" }}</dd>
              <dt class="text-muted">Contact first by</dt><dd>{{ application.contactChannels.map((c) => (c === "PHONE" ? "Phone" : "Email")).join(" and ") || "—" }}</dd>
              <dt class="text-muted">Status</dt><dd>{{ STATUS_LABEL[application.employmentStatus] || "—" }}</dd>
              <dt class="text-muted">Files attached</dt><dd>{{ fileCount }}</dd>
            </dl>
            <p class="mt-2 text-xs text-muted">To change something, choose its step above. Your answers are kept.</p>
          </div>

          <label class="mt-4 flex items-start gap-2 text-sm text-ink-2" :class="miss(!application.declaration) && 'text-danger'"><input v-model="application.declaration" type="checkbox" class="mt-1" /><span>I confirm that the information and documents in this application are accurate, and that my legal name matches my ID. <span class="text-danger" aria-hidden="true">*</span></span></label>
        </div>

        <p v-if="formError" class="mt-4 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">{{ formError }}</p>
        <div class="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <button v-if="step > 0" type="button" class="btn btn-outline" @click="goTo(step - 1)">← Back</button>
          <span v-else />
          <button v-if="step < STEPS.length - 1" type="submit" class="btn bg-[#159B83] text-white hover:bg-[#12866f]">Next: {{ STEPS[step + 1].title }} →</button>
          <button v-else type="submit" class="btn bg-[#159B83] text-white hover:bg-[#12866f]" :disabled="busy">{{ busy ? "Sending…" : "Submit application" }}</button>
        </div>
      </form>
    </template>
  </div>
</template>
