<script setup>
// /careers — public vacancies. Applicants can use a restricted candidate account or an
// existing customer/vendor account; applications grant no access to IsokoHub systems.
// Open vacancies come first, then upcoming ones (not accepting applications yet), then ones
// that closed recently. Archived vacancies are not listed.
import { ref, computed, onMounted } from "vue";
import { useRoute } from "vue-router";
import api, { errMsg } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { VACANCY_STATES, employmentType } from "../../lib/careers.js";

// The same page serves /careers (public) and /candidate/vacancies (inside the Candidate Portal).
const route = useRoute();
const inPortal = computed(() => route.path.startsWith("/candidate"));
const base = computed(() => (inPortal.value ? "/candidate/vacancies" : "/careers"));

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
  <div :class="inPortal ? '' : 'mx-auto max-w-7xl px-4 py-10 sm:px-6'">
    <template v-if="inPortal">
      <p class="text-xs font-semibold uppercase tracking-wide text-[#159B83]">Available vacancies</p>
      <h1 class="display mt-1 text-2xl font-semibold sm:text-3xl">Open positions at IsokoHub</h1>
      <p class="mt-1 text-sm text-ink-2">Read a vacancy, then choose “Complete application”. You can follow every application in My applications.</p>
    </template>
    <template v-else>
      <p class="eyebrow">Careers</p>
      <h1 class="display mt-1 text-3xl font-semibold sm:text-4xl">Work with IsokoHub</h1>
      <p class="mt-3 max-w-2xl text-ink-2">Help us run the marketplace: support, business verification, operations and more. Create a restricted candidate account to apply, then follow your application in the Candidate Portal.</p>
      <RouterLink v-if="auth.isAuthenticated" to="/candidate/applications" class="btn btn-outline mt-5">My applications</RouterLink>
      <RouterLink v-else to="/careers/register" class="btn btn-primary mt-5">Create candidate account</RouterLink>
    </template>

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
            <div class="card relative flex items-center gap-4 p-5 transition-shadow hover:shadow-[var(--shadow-pop)]" :class="k === 'CLOSED' && 'opacity-75'">
              <div class="min-w-0 flex-1">
              <h3 class="text-lg font-semibold"><RouterLink :to="`${base}/${v.id}`" class="after:absolute after:inset-0 after:rounded-[inherit] focus-visible:outline-none">{{ v.title }}</RouterLink></h3>
              <p class="mt-1 text-sm text-ink-2">{{ v.summary }}</p>
              <p class="mt-2 text-xs text-muted">
                {{ employmentType(v.employment_type) }}<template v-if="v.department"> · {{ v.department }}</template><template v-if="v.location"> · {{ v.location }}</template>
                <template v-if="k === 'UPCOMING' && v.applications_open_at"> · applications open {{ new Date(v.applications_open_at).toLocaleDateString() }}</template>
                <template v-else-if="k === 'OPEN' && v.deadline"> · apply by {{ new Date(v.deadline).toLocaleDateString() }}</template>
                <template v-if="v.attachments?.length"> · {{ v.attachments.length }} document{{ v.attachments.length === 1 ? "" : "s" }}</template>
              </p>
              </div>
              <!-- Open: a real button straight to the form (above the card-wide link); other states keep their label. -->
              <RouterLink v-if="k === 'OPEN'" :to="`${base}/${v.id}#apply`" class="relative z-10 shrink-0 self-center rounded-full bg-[#159B83] px-3.5 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-[#12866f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#159B83]">Apply now →</RouterLink>
              <span v-else class="tag shrink-0 self-center" :class="VACANCY_STATES[k].cls">{{ VACANCY_STATES[k].label }}</span>
            </div>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>
