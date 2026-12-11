<script setup>
// /careers/:id (?invite=… for invite-only roles): the vacancy details only. After reading, the
// applicant chooses "Complete application", which opens the form on its own page
// (/careers/:id/apply, ApplyView.vue).
import { stamp } from "../../lib/format.js";
import { ref, onMounted, computed, nextTick } from "vue";
import { useRoute, useRouter } from "vue-router";
import api, { errMsg } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { useToast } from "../../composables/useToast.js";
import { fileSize } from "../../lib/careers.js";
import { readStoredFile, downloadStoredFile } from "../../composables/useStoredFile.js";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const toast = useToast();
const invite = computed(() => (route.query.invite ? String(route.query.invite) : ""));
const vacancy = ref(null);
const error = ref("");

onMounted(async () => {
  try {
    vacancy.value = (await api.get(`/careers/vacancies/${route.params.id}`, { params: invite.value ? { invite: invite.value } : {} })).data.vacancy;
    // "Apply now" from the list links to #apply ("Ready to apply?"), below the details.
    if (route.hash === "#apply") {
      await nextTick();
      document.getElementById("apply")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch (e) {
    error.value = e.response?.status === 404 ? "This vacancy isn't open (it may have closed, or the invitation link has expired)." : errMsg(e);
  }
});
const canApply = computed(() => auth.isAuthenticated && ["CUSTOMER", "VENDOR", "CANDIDATE"].includes(auth.user?.role));
// The same page serves /careers/:id (public) and /candidate/vacancies/:id (Candidate Portal).
const inPortal = computed(() => route.path.startsWith("/candidate"));
const listPath = computed(() => (inPortal.value ? "/candidate/vacancies" : "/careers"));
const applyRoute = computed(() => ({ name: inPortal.value ? "candidate-vacancy-apply" : "vacancy-apply", params: { id: route.params.id }, query: invite.value ? { invite: invite.value } : {} }));
const applyPath = computed(() => router.resolve(applyRoute.value).fullPath);

// Vacancy documents: Read opens a new tab; Download saves the file.
const docPath = (a) => `/careers/vacancies/${vacancy.value.id}/attachments/${a.id}${invite.value ? `?invite=${encodeURIComponent(invite.value)}` : ""}`;
async function readDoc(a) {
  try {
    await readStoredFile(api, docPath(a));
  } catch (e) {
    toast.error(e.message, "Can't open the document");
  }
}
async function downloadDoc(a) {
  try {
    await downloadStoredFile(api, docPath(a), a.original_name);
  } catch (e) {
    toast.error(e.message, "Can't download the document");
  }
}
const type = (t) => ({ EMPLOYEE: "Employee", CONTRACTOR: "Contractor", VOLUNTEER: "Volunteer" })[t] || t;
</script>

<template>
  <div :class="inPortal ? '' : 'mx-auto max-w-7xl px-4 py-10 sm:px-6'">
    <RouterLink :to="listPath" class="link text-sm">← All positions</RouterLink>
    <p v-if="error" class="mt-6 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>
    <div v-else-if="!vacancy" class="skeleton mt-6 h-64 rounded-xl" />
    <div v-else-if="vacancy.state === 'ARCHIVED'" class="mt-6 rounded-xl border border-line bg-card px-6 py-10 text-center">
      <h1 class="display text-2xl font-semibold">{{ vacancy.title }}</h1>
      <p class="mt-2 text-ink-2">This position is no longer available and isn't accepting applications.</p>
      <RouterLink :to="listPath" class="btn btn-outline mt-5">See current positions</RouterLink>
    </div>
    <template v-else>
      <div class="mt-4">
        <div class="min-w-0">
          <h1 class="display text-3xl font-semibold sm:text-4xl">{{ vacancy.title }}</h1>
          <p class="mt-2 text-sm text-muted">{{ type(vacancy.employment_type) }}<template v-if="vacancy.location"> · {{ vacancy.location }}</template><template v-if="vacancy.deadline"> · apply by {{ stamp(vacancy.deadline) }}</template><template v-if="vacancy.visibility === 'INVITE_ONLY'"> · personal invitation</template></p>
        </div>
      </div>

      <div class="mt-6 grid gap-8 lg:grid-cols-3">
        <article class="min-w-0 lg:col-span-2">
          <p class="text-lg text-ink-2">{{ vacancy.summary }}</p>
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
        </article>

        <aside class="space-y-4 lg:sticky lg:top-40 lg:self-start">
          <section v-if="vacancy.attachments?.length" aria-labelledby="docs-h">
            <h2 id="docs-h" class="font-semibold">Documents</h2>
            <ul class="mt-2 divide-y divide-line rounded-xl border border-line bg-card">
              <li v-for="a in vacancy.attachments" :key="a.id" class="px-4 py-3">
                <span class="block font-medium">{{ a.title }}</span>
                <span v-if="a.description" class="block text-sm text-ink-2">{{ a.description }}</span>
                <span class="block text-xs text-muted">{{ a.original_name }}<template v-if="a.size_bytes"> · {{ fileSize(a.size_bytes) }}</template></span>
                <span class="mt-2 flex gap-2">
                  <button type="button" class="btn btn-sm bg-[#193B50] text-white hover:brightness-110" :aria-label="`Read ${a.title} in a new tab`" @click="readDoc(a)">Read</button>
                  <button type="button" class="btn btn-outline btn-sm" :aria-label="`Download ${a.title}`" @click="downloadDoc(a)">Download</button>
                </span>
              </li>
            </ul>
          </section>
        </aside>
      </div>

      <section v-if="vacancy.state === 'UPCOMING'" class="card mt-8 p-5">
        <h2 class="font-semibold">Applications open soon</h2>
        <p class="mt-1 text-sm text-ink-2">You can apply from <strong>{{ stamp(vacancy.applications_open_at) }}</strong>. Read the details now and come back then.</p>
      </section>
      <section v-else-if="vacancy.state === 'CLOSED'" class="card mt-8 p-5">
        <h2 class="font-semibold">Applications are closed</h2>
        <p class="mt-1 text-sm text-ink-2">This position no longer accepts applications. If you already applied, follow your application in <RouterLink to="/candidate/applications" class="link">My applications</RouterLink>.</p>
      </section>
      <section v-else id="apply" class="card mt-8 scroll-mt-40 p-5 sm:p-7">
        <h2 class="display text-xl font-semibold">Ready to apply?</h2>
        <p class="mt-1 text-sm text-ink-2">The application opens on its own page, in four short steps (about 15 minutes):</p>
        <ol class="mt-3 grid gap-2 text-sm sm:grid-cols-4">
          <li v-for="(t, i) in ['About you', 'Education and experience', 'Documents: ID or passport, CV, a certificate or reference', 'A 300–500 word statement, then submit']" :key="t" class="flex items-start gap-2 rounded-lg border border-line p-2.5">
            <span class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#193B50] text-xs font-bold text-white">{{ i + 1 }}</span><span>{{ t }}</span>
          </li>
        </ol>
        <template v-if="!auth.isAuthenticated">
          <p class="mt-4 text-sm text-ink-2">First sign in with your customer or vendor account, or create a candidate account. You'll follow your application in the Candidate Portal.</p>
          <div class="mt-3 flex flex-wrap gap-2">
            <RouterLink :to="{ name: 'login', query: { redirect: applyPath } }" class="btn btn-primary">Sign in to apply</RouterLink>
            <RouterLink :to="{ name: 'candidate-register', query: { redirect: applyPath } }" class="btn btn-outline">Create candidate account</RouterLink>
          </div>
        </template>
        <p v-else-if="!canApply" class="mt-4 text-sm text-ink-2">Use a customer, vendor or candidate account to apply.</p>
        <RouterLink v-else :to="applyRoute" class="btn mt-4 bg-[#159B83] text-white hover:bg-[#12866f]">Complete application →</RouterLink>
      </section>
    </template>
  </div>
</template>
