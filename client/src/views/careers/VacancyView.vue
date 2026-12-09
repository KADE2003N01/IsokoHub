<script setup>
// /careers/:id (?invite=… for invite-only roles) — vacancy details and the application form.
import { ref, onMounted, computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import api, { errMsg, errCode } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const invite = computed(() => (route.query.invite ? String(route.query.invite) : ""));
const vacancy = ref(null);
const error = ref("");
const cover = ref("");
const busy = ref(false);
const formError = ref("");
onMounted(async () => {
  try {
    vacancy.value = (await api.get(`/careers/vacancies/${route.params.id}`, { params: invite.value ? { invite: invite.value } : {} })).data.vacancy;
  } catch (e) {
    error.value = e.response?.status === 404 ? "This vacancy isn't open (it may have closed, or the invitation link has expired)." : errMsg(e);
  }
});
const canApply = computed(() => auth.isAuthenticated && ["CUSTOMER", "VENDOR"].includes(auth.user?.role));
async function apply() {
  formError.value = "";
  if (cover.value.trim().length < 30) return (formError.value = "Tell us a little more (at least 30 characters).");
  busy.value = true;
  try {
    const { data } = await api.post(`/careers/vacancies/${route.params.id}/apply`, { coverLetter: cover.value, ...(invite.value && { inviteToken: invite.value }) });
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
    <template v-else>
      <h1 class="display mt-4 text-3xl font-semibold">{{ vacancy.title }}</h1>
      <p class="mt-2 text-sm text-muted">{{ type(vacancy.employment_type) }}<template v-if="vacancy.location"> · {{ vacancy.location }}</template><template v-if="vacancy.deadline"> · apply by {{ new Date(vacancy.deadline).toLocaleDateString() }}</template><template v-if="vacancy.visibility === 'INVITE_ONLY'"> · personal invitation</template></p>
      <p class="mt-5 text-lg text-ink-2">{{ vacancy.summary }}</p>
      <h2 class="mt-6 font-semibold">About the role</h2>
      <p class="mt-2 whitespace-pre-line text-ink-2">{{ vacancy.description }}</p>
      <template v-if="vacancy.requirements">
        <h2 class="mt-6 font-semibold">What we're looking for</h2>
        <p class="mt-2 whitespace-pre-line text-ink-2">{{ vacancy.requirements }}</p>
      </template>

      <section class="card mt-8 p-5">
        <h2 class="font-semibold">Apply</h2>
        <template v-if="!auth.isAuthenticated">
          <p class="mt-1 text-sm text-ink-2">Sign in or create an IsokoHub account to apply. You'll follow your application in the Candidate Portal.</p>
          <div class="mt-3 flex gap-2">
            <RouterLink :to="{ name: 'login', query: { redirect: route.fullPath } }" class="btn btn-primary">Sign in</RouterLink>
            <RouterLink :to="{ name: 'register', query: { redirect: route.fullPath } }" class="btn btn-outline">Create account</RouterLink>
          </div>
        </template>
        <p v-else-if="!canApply" class="mt-1 text-sm text-ink-2">Use a customer or vendor account to apply.</p>
        <form v-else class="mt-3" @submit.prevent="apply">
          <label class="label" for="cover">Why are you a good fit?</label>
          <textarea id="cover" v-model="cover" class="field min-h-40" maxlength="6000" />
          <p class="hint">Applying shares your name and this letter with the IsokoHub recruitment team. It gives no access to IsokoHub systems.</p>
          <p v-if="formError" class="mt-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">{{ formError }}</p>
          <button class="btn btn-primary mt-3" :disabled="busy">{{ busy ? "Sending…" : "Submit application" }}</button>
        </form>
      </section>
    </template>
  </div>
</template>
