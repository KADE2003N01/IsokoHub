<script setup>
// /candidate/profile: the editable candidate profile (photo, name, headline, phone, location,
// about, links) and, read-only, the education, experience, skills and CV from the person's
// latest application (applications stay the source of truth; nothing is copied or stored).
import { ref, computed, onMounted } from "vue";
import api, { errMsg } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { useToast } from "../../composables/useToast.js";
import { assetUrl } from "../../lib/urls.js";
import { initials, when, appRef } from "../../lib/format.js";
import AvatarCropper from "../../components/ui/AvatarCropper.vue";
import { readStoredFile, downloadStoredFile } from "../../composables/useStoredFile.js";
import { useCandidatePortal } from "../../composables/useCandidatePortal.js";

const auth = useAuthStore();
const toast = useToast();
const { applications, loadApplications } = useCandidatePortal();

// ── Editable profile ──
const profile = ref({ headline: "", phone: "", location: "", summary: "", links: "" });
const account = ref(null);
const displayName = ref(auth.user?.name || "");
const savingProfile = ref(false);
const latest = ref(null);
onMounted(async () => {
  try {
    const { data } = await api.get("/careers/me/profile");
    account.value = data.account;
    displayName.value = data.account.name || "";
    if (data.profile) profile.value = { headline: data.profile.headline || "", phone: data.profile.phone || "", location: data.profile.location || "", summary: data.profile.summary || "", links: (data.profile.links || []).join("\n") };
  } catch (e) {
    toast.error(errMsg(e));
  }
  await loadApplications();
  const first = applications.value?.[0];
  if (first) api.get(`/careers/me/applications/${first.id}`).then(({ data }) => (latest.value = data.application)).catch(() => null);
});
async function saveProfile() {
  if (displayName.value.trim().length < 2) return toast.error("Enter your name.");
  savingProfile.value = true;
  try {
    // The account name (shown in menus) and the candidate profile are saved together.
    if (displayName.value.trim() !== auth.user.name) await auth.updateMe({ name: displayName.value.trim(), phone: auth.user.phone || null });
    await api.put("/careers/me/profile", { ...profile.value, links: profile.value.links.split(/\s+/).filter(Boolean) });
    toast.success("Your profile is saved.");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    savingProfile.value = false;
  }
}

// ── Photo ──
const photoBusy = ref(false);
const cropFile = ref(null);
function pickPhoto(e) {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return toast.error("Choose a JPG, PNG or WebP photo.");
  if (file.size > 4 * 1024 * 1024) return toast.error("The photo must be 4 MB or smaller.");
  cropFile.value = file;
}
async function savePhoto(cropped) {
  photoBusy.value = true;
  try {
    await auth.setAvatar(cropped);
    cropFile.value = null;
    toast.success("Your photo is updated.");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    photoBusy.value = false;
  }
}
async function dropPhoto() {
  photoBusy.value = true;
  try {
    await auth.removeAvatar();
    toast.success("Photo removed.");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    photoBusy.value = false;
  }
}

// ── From the latest application (read-only) ──
const data = computed(() => latest.value?.application_data || null);
const cv = computed(() => latest.value?.documents?.find((d) => d.kind === "CV") || null);
const EMPLOYMENT = { EMPLOYED: "Employed", SELF_EMPLOYED: "Self-employed", STUDENT: "Student", UNEMPLOYED: "Unemployed", OTHER: "Other" };
const cvPath = () => `/careers/me/applications/${latest.value.id}/documents/${cv.value.id}`;
async function readCv() {
  try {
    await readStoredFile(api, cvPath());
  } catch (e) {
    toast.error(e.message, "Can't open the document");
  }
}
async function downloadCv() {
  try {
    await downloadStoredFile(api, cvPath(), cv.value.original_name);
  } catch (e) {
    toast.error(e.message, "Can't download the document");
  }
}
</script>

<template>
  <div>
    <p class="text-xs font-semibold uppercase tracking-wide text-[#159B83]">My profile</p>
    <h1 class="display mt-1 text-2xl font-semibold sm:text-3xl">Your candidate profile</h1>
    <p class="mt-1 text-sm text-ink-2">Set this up once: it pre-fills your applications and helps the team recognise you.</p>

    <div class="mt-6 grid gap-6 lg:grid-cols-5">
      <form class="card min-w-0 space-y-4 p-5 sm:p-6 lg:col-span-3" @submit.prevent="saveProfile">
        <h2 class="display text-lg font-semibold">Personal information</h2>
        <div class="flex flex-wrap items-center gap-4">
          <div class="h-20 w-20 shrink-0 overflow-hidden rounded-full bg-[#193B50] text-white">
            <img v-if="auth.user.avatar_url" :src="assetUrl(auth.user.avatar_url)" alt="Your profile photo" class="h-full w-full object-cover object-center" />
            <span v-else class="flex h-full w-full items-center justify-center text-xl font-semibold">{{ initials(auth.user.name) }}</span>
          </div>
          <div>
            <div class="flex flex-wrap gap-2">
              <label class="btn btn-outline btn-sm cursor-pointer" :class="photoBusy && 'pointer-events-none opacity-60'">
                {{ photoBusy ? "Uploading…" : auth.user.avatar_url ? "Change photo" : "Add a photo" }}
                <input type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" :disabled="photoBusy" @change="pickPhoto" />
              </label>
              <button v-if="auth.user.avatar_url" type="button" class="btn btn-ghost btn-sm" :disabled="photoBusy" @click="dropPhoto">Remove</button>
            </div>
            <p class="hint">Optional. JPG, PNG or WebP, up to 4 MB. You can centre and zoom it before saving.</p>
          </div>
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <div><label class="label" for="p-name">Your name</label><input id="p-name" v-model="displayName" class="field" maxlength="80" autocomplete="name" placeholder="e.g. Uwase Marie Claire" /></div>
          <div>
            <p class="label">Email</p>
            <p class="flex min-h-10 items-center break-all text-[#159B83]">{{ account?.email || auth.user.email }}</p>
            <p v-if="account && !account.emailVerified" class="hint text-danger">Confirm your email before applying.</p>
          </div>
        </div>
        <div><label class="label" for="p-head">Headline</label><input id="p-head" v-model="profile.headline" class="field" maxlength="140" placeholder="e.g. Customer service specialist" /></div>
        <div class="grid gap-4 sm:grid-cols-2">
          <div><label class="label" for="p-phone">Phone</label><input id="p-phone" v-model="profile.phone" class="field" type="tel" maxlength="30" placeholder="e.g. +250 788 123 456" /></div>
          <div><label class="label" for="p-loc">Location</label><input id="p-loc" v-model="profile.location" class="field" maxlength="120" placeholder="e.g. Kigali, Gasabo" /></div>
        </div>
        <div><label class="label" for="p-sum">About you</label><textarea id="p-sum" v-model="profile.summary" class="field min-h-28" maxlength="3000" placeholder="A few lines about your experience and what you're looking for." /></div>
        <div><label class="label" for="p-links">Links (one per line, https://…)</label><textarea id="p-links" v-model="profile.links" class="field min-h-16" placeholder="https://linkedin.com/in/your-name" /></div>
        <button class="btn btn-primary" :disabled="savingProfile">{{ savingProfile ? "Saving…" : "Save profile" }}</button>
      </form>

      <section class="card min-w-0 space-y-4 p-5 sm:p-6 lg:col-span-2" aria-labelledby="latest-h">
        <div>
          <h2 id="latest-h" class="display text-lg font-semibold">Education, experience and CV</h2>
          <p class="text-xs text-muted">Read-only, from your latest application<template v-if="latest"> ({{ appRef(latest.id) }}, {{ latest.vacancy.title }}, {{ when(latest.submitted_at) }})</template>. Each application keeps its own details.</p>
        </div>
        <div v-if="applications && !applications.length" class="rounded-lg border border-dashed border-line-3 p-4 text-sm text-ink-2">
          Nothing yet. These details come from your applications.
          <RouterLink to="/candidate/vacancies" class="link">Browse vacancies</RouterLink>
        </div>
        <div v-else-if="!latest" class="skeleton h-48 rounded-lg" />
        <template v-else>
          <dl class="grid gap-3 text-sm">
            <div><dt class="text-xs text-muted">Employment status</dt><dd>{{ EMPLOYMENT[data?.employmentStatus] || data?.employmentStatus || "—" }}</dd></div>
            <div><dt class="text-xs text-muted">Education</dt><dd>{{ [data?.education?.level, data?.education?.fieldOfStudy, data?.education?.institution, data?.education?.graduationYear].filter(Boolean).join(" · ") || "—" }}</dd></div>
            <div><dt class="text-xs text-muted">Relevant experience</dt><dd>{{ data?.experience?.years != null ? `${data.experience.years} years` : "—" }}</dd></div>
            <div><dt class="text-xs text-muted">Experience summary</dt><dd class="whitespace-pre-line [overflow-wrap:anywhere]">{{ data?.experience?.summary || "—" }}</dd></div>
            <div><dt class="text-xs text-muted">Role-related skills</dt><dd>{{ data?.skills?.join(", ") || "—" }}</dd></div>
            <div><dt class="text-xs text-muted">Personal strengths</dt><dd>{{ data?.softSkills?.join(", ") || "—" }}</dd></div>
          </dl>
          <div v-if="cv" class="rounded-lg border border-line p-3 text-sm">
            <p class="text-xs text-muted">CV</p>
            <p class="truncate" :title="cv.original_name">{{ cv.original_name }}</p>
            <span class="mt-2 flex gap-2">
              <button type="button" class="btn btn-sm bg-[#193B50] text-white hover:brightness-110" @click="readCv">Read</button>
              <button type="button" class="btn btn-outline btn-sm" @click="downloadCv">Download</button>
            </span>
          </div>
          <RouterLink :to="`/candidate/applications/${latest.id}`" class="text-sm font-semibold text-[#159B83] hover:underline">Open this application</RouterLink>
        </template>
      </section>
    </div>
    <AvatarCropper :file="cropFile" :busy="photoBusy" @cancel="cropFile = null" @save="savePhoto" />
  </div>
</template>
