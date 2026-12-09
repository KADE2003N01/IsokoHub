<script setup>
// /careers — public vacancies. Applying needs an IsokoHub customer or vendor account and
// gives no access to IsokoHub systems.
import { ref, onMounted } from "vue";
import api, { errMsg } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";

const auth = useAuthStore();
const vacancies = ref(null);
const error = ref("");
onMounted(async () => {
  try {
    vacancies.value = (await api.get("/careers/vacancies")).data.vacancies;
  } catch (e) {
    error.value = errMsg(e);
  }
});
const type = (t) => ({ EMPLOYEE: "Employee", CONTRACTOR: "Contractor", VOLUNTEER: "Volunteer" })[t] || t;
</script>

<template>
  <div class="mx-auto max-w-4xl px-4 py-10 sm:px-6">
    <p class="eyebrow">Careers</p>
    <h1 class="display mt-1 text-3xl font-semibold sm:text-4xl">Work with IsokoHub</h1>
    <p class="mt-3 max-w-2xl text-ink-2">Help us run the marketplace: support, business verification, operations and more. Apply with your IsokoHub account and follow your application in the Candidate Portal.</p>
    <RouterLink v-if="auth.isAuthenticated" to="/careers/portal" class="btn btn-outline mt-5">My applications</RouterLink>

    <p v-if="error" class="mt-8 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>
    <div v-else-if="!vacancies" class="mt-8 space-y-3"><div v-for="i in 3" :key="i" class="skeleton h-28 rounded-xl" /></div>
    <p v-else-if="!vacancies.length" class="mt-8 rounded-xl border border-dashed border-line-3 px-6 py-12 text-center text-ink-2">There are no open positions right now. Check back later.</p>
    <ul v-else class="mt-8 space-y-3">
      <li v-for="v in vacancies" :key="v.id">
        <RouterLink :to="`/careers/${v.id}`" class="card block p-5 transition-shadow hover:shadow-[var(--shadow-pop)]">
          <h2 class="text-lg font-semibold">{{ v.title }}</h2>
          <p class="mt-1 text-sm text-ink-2">{{ v.summary }}</p>
          <p class="mt-2 text-xs text-muted">{{ type(v.employment_type) }}<template v-if="v.location"> · {{ v.location }}</template><template v-if="v.deadline"> · apply by {{ new Date(v.deadline).toLocaleDateString() }}</template></p>
        </RouterLink>
      </li>
    </ul>
  </div>
</template>
