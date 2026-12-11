<script setup>
// /candidate/applications (?status=<group> from the dashboard boxes): the signed-in person's own
// applications, newest first, with their real status and what needs their attention.
import { computed, onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ChevronRight, CircleAlert, CalendarClock, Gift } from "lucide-vue-next";
import { when, appRef } from "../../lib/format.js";
import { useCandidatePortal, GROUPS, STATUS, STATUS_TONE } from "../../composables/useCandidatePortal.js";

const route = useRoute();
const router = useRouter();
const { applications, loadError, loadApplications } = useCandidatePortal();
onMounted(loadApplications);

const filter = computed(() => (GROUPS.some((g) => g.key === route.query.status) ? route.query.status : "all"));
const setFilter = (key) => router.replace({ query: key === "all" ? {} : { status: key } });
const countOf = (g) => (applications.value || []).filter((a) => g.statuses.includes(a.status)).length;
const shown = computed(() => {
  const g = GROUPS.find((x) => x.key === filter.value);
  return (applications.value || []).filter((a) => !g || g.statuses.includes(a.status));
});
</script>

<template>
  <div>
    <p class="text-xs font-semibold uppercase tracking-wide text-[#159B83]">My applications</p>
    <h1 class="display mt-1 text-2xl font-semibold sm:text-3xl">Your applications</h1>
    <p class="mt-1 text-sm text-ink-2">Only you can see these. Open one to see its progress, answer requests and read your files.</p>

    <div class="mt-5 flex flex-wrap gap-2" role="tablist" aria-label="Filter by status">
      <button type="button" role="tab" :aria-selected="filter === 'all'" class="rounded-full border px-3 py-1.5 text-sm" :class="filter === 'all' ? 'border-[#193B50] bg-[#193B50] text-white' : 'border-line bg-card text-ink-2 hover:bg-paper-2'" @click="setFilter('all')">
        All <span class="num ml-1 opacity-75">{{ applications?.length ?? "" }}</span>
      </button>
      <button v-for="g in GROUPS" :key="g.key" type="button" role="tab" :aria-selected="filter === g.key" class="rounded-full border px-3 py-1.5 text-sm" :class="filter === g.key ? 'border-[#193B50] bg-[#193B50] text-white' : 'border-line bg-card text-ink-2 hover:bg-paper-2'" @click="setFilter(g.key)">
        {{ g.label }} <span class="num ml-1 opacity-75">{{ applications ? countOf(g) : "" }}</span>
      </button>
    </div>

    <p v-if="loadError" class="mt-6 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ loadError }}</p>
    <div v-else-if="!applications" class="mt-6 space-y-2"><div v-for="n in 3" :key="n" class="skeleton h-20 rounded-xl" /></div>
    <div v-else-if="!applications.length" class="mt-6 rounded-xl border border-dashed border-line-3 px-6 py-12 text-center text-ink-2">
      You haven't applied for anything yet.
      <RouterLink to="/candidate/vacancies" class="btn mx-auto mt-3 flex w-fit bg-[#159B83] text-white hover:bg-[#12866f]">Browse available vacancies</RouterLink>
    </div>
    <p v-else-if="!shown.length" class="mt-6 rounded-xl border border-dashed border-line-3 px-6 py-10 text-center text-sm text-ink-2">No applications with this status.</p>
    <ul v-else class="mt-6 space-y-3">
      <li v-for="a in shown" :key="a.id">
        <RouterLink :to="`/candidate/applications/${a.id}`" class="flex items-center gap-4 rounded-xl border border-line bg-card p-4 transition hover:border-[#159B83]">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <p class="font-semibold">{{ a.vacancy.title }}</p>
              <span class="tag" :class="STATUS_TONE[a.status]">{{ STATUS[a.status] || a.status }}</span>
              <span v-if="a.unread" class="rounded-full bg-[#F4A340] px-2 text-xs font-bold text-[#193B50]">{{ a.unread }} new</span>
            </div>
            <p class="mt-1 text-xs text-muted">Reference ID {{ appRef(a.id) }} · applied {{ when(a.submittedAt) }} · updated {{ when(a.updatedAt) }}</p>
            <p v-if="a.attention?.offers || a.attention?.openRequests || a.attention?.scheduled" class="mt-2 flex flex-wrap gap-3 text-xs font-medium">
              <span v-if="a.attention.offers" class="inline-flex items-center gap-1 text-[#8a5410]"><Gift class="h-3.5 w-3.5" aria-hidden="true" /> Offer to answer</span>
              <span v-if="a.attention.openRequests" class="inline-flex items-center gap-1 text-[#8a5410]"><CircleAlert class="h-3.5 w-3.5" aria-hidden="true" /> {{ a.attention.openRequests }} request{{ a.attention.openRequests === 1 ? "" : "s" }} to answer</span>
              <span v-if="a.attention.scheduled" class="inline-flex items-center gap-1 text-[#0f7a67]"><CalendarClock class="h-3.5 w-3.5" aria-hidden="true" /> {{ a.attention.scheduled }} scheduled</span>
            </p>
          </div>
          <ChevronRight class="h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
        </RouterLink>
      </li>
    </ul>
  </div>
</template>
