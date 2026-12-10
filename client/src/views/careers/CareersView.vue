<script setup>
// /careers — public vacancies. Applicants can use a restricted candidate account or an
// existing customer/vendor account; applications grant no access to IsokoHub systems.
// Open vacancies come first, then upcoming ones (not accepting applications yet), then ones
// that closed recently. Archived vacancies are not listed.
import { ref, computed, onMounted } from "vue";
import api, { errMsg } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { VACANCY_STATES, employmentType } from "../../lib/careers.js";

const auth = useAuthStore();
const vacancies = ref(null);
const error = ref("");
const q = ref("");
const state = ref("");
const type = ref("");
async function load() {
  error.value = "";
  vacancies.value = null;
  try {
    vacancies.value = (await api.get("/careers/vacancies")).data.vacancies;
  } catch (e) {
    error.value = errMsg(e);
  }
}
onMounted(load);

const types = computed(() => [...new Set((vacancies.value || []).map((v) => v.employment_type))]);
const shown = computed(() => {
  const s = q.value.trim().toLowerCase();
  return (vacancies.value || []).filter(
    (v) =>
      (!state.value || v.state === state.value) &&
      (!type.value || v.employment_type === type.value) &&
      (!s || [v.title, v.summary, v.department, v.location].some((x) => (x || "").toLowerCase().includes(s))),
  );
});
const groups = computed(() => ["OPEN", "UPCOMING", "CLOSED"].map((k) => [k, shown.value.filter((v) => v.state === k)]).filter(([, l]) => l.length));
const openCount = computed(() => (vacancies.value || []).filter((v) => v.state === "OPEN").length);
</script>

<template>
  <div class="mx-auto max-w-4xl px-4 py-10 sm:px-6">
    <p class="eyebrow">Careers</p>
    <h1 class="display mt-1 text-3xl font-semibold sm:text-4xl">Work with IsokoHub</h1>
    <p class="mt-3 max-w-2xl text-ink-2">Help us run the marketplace: support, business verification, operations and more. Create a restricted candidate account to apply, then follow your application in the Candidate Portal.</p>
    <RouterLink v-if="auth.isAuthenticated" to="/careers/portal" class="btn btn-outline mt-5">My applications</RouterLink>
    <RouterLink v-else to="/careers/register" class="btn btn-primary mt-5">Create candidate account</RouterLink>

    <div v-if="error" class="mt-8 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }} <button class="link ml-2" @click="load">Try again</button></div>
    <div v-else-if="!vacancies" class="mt-8 space-y-3" aria-busy="true"><div v-for="i in 3" :key="i" class="skeleton h-28 rounded-xl" /></div>
    <p v-else-if="!vacancies.length" class="mt-8 rounded-xl border border-dashed border-line-3 px-6 py-12 text-center text-ink-2">There are no open positions right now. Check back later.</p>
    <template v-else>
      <div class="mt-8 flex flex-wrap gap-2">
        <input v-model="q" type="search" class="field max-w-xs" placeholder="Search roles, teams or places" aria-label="Search vacancies" />
        <select v-model="state" class="field w-auto" aria-label="Status">
          <option value="">Any status</option>
          <option v-for="k in ['OPEN', 'UPCOMING', 'CLOSED']" :key="k" :value="k">{{ VACANCY_STATES[k].label }}</option>
        </select>
        <select v-if="types.length > 1" v-model="type" class="field w-auto" aria-label="Type of work">
          <option value="">Any type</option>
          <option v-for="t in types" :key="t" :value="t">{{ employmentType(t) }}</option>
        </select>
      </div>
      <p class="mt-3 text-sm text-muted">{{ openCount }} open {{ openCount === 1 ? "position" : "positions" }}</p>

      <p v-if="!shown.length" class="mt-6 rounded-xl border border-dashed border-line-3 px-6 py-10 text-center text-ink-2">No vacancies match. <button class="link" @click="(q = ''), (state = ''), (type = '')">Clear filters</button></p>
      <section v-for="[k, list] in groups" :key="k" class="mt-8">
        <h2 class="eyebrow mb-3">{{ VACANCY_STATES[k].heading }} <span class="num">· {{ list.length }}</span></h2>
        <ul class="space-y-3">
          <li v-for="v in list" :key="v.id">
            <RouterLink :to="`/careers/${v.id}`" class="card block p-5 transition-shadow hover:shadow-[var(--shadow-pop)]" :class="k === 'CLOSED' && 'opacity-75'">
              <div class="flex flex-wrap items-start justify-between gap-2">
                <h3 class="text-lg font-semibold">{{ v.title }}</h3>
                <span class="tag" :class="VACANCY_STATES[k].cls">{{ VACANCY_STATES[k].label }}</span>
              </div>
              <p class="mt-1 text-sm text-ink-2">{{ v.summary }}</p>
              <p class="mt-2 text-xs text-muted">
                {{ employmentType(v.employment_type) }}<template v-if="v.department"> · {{ v.department }}</template><template v-if="v.location"> · {{ v.location }}</template>
                <template v-if="k === 'UPCOMING' && v.applications_open_at"> · applications open {{ new Date(v.applications_open_at).toLocaleDateString() }}</template>
                <template v-else-if="k === 'OPEN' && v.deadline"> · apply by {{ new Date(v.deadline).toLocaleDateString() }}</template>
                <template v-if="v.attachments?.length"> · {{ v.attachments.length }} document{{ v.attachments.length === 1 ? "" : "s" }}</template>
              </p>
            </RouterLink>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>
