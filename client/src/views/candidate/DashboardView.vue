<script setup>
// /candidate: the Candidate Portal home: status boxes, what needs the candidate's attention,
// recent activity and newly announced vacancies. Real data only (/careers/me/*, /careers/notices).
import { ref, computed, onMounted } from "vue";
import { CircleAlert, CalendarClock, Gift, Inbox, ChevronRight, BriefcaseBusiness, Send, Search, BadgeCheck, CircleX } from "lucide-vue-next";
import api from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { when } from "../../lib/format.js";
import { useCandidatePortal, GROUPS, STATUS, STATUS_TONE } from "../../composables/useCandidatePortal.js";

const auth = useAuthStore();
const { applications, loadError, loadApplications } = useCandidatePortal();
const activity = ref(null);
const vacancies = ref([]);

onMounted(() => {
  loadApplications();
  api.get("/careers/me/notifications").then(({ data }) => (activity.value = data.notifications.slice(0, 6))).catch(() => (activity.value = []));
  api.get("/careers/notices").then(({ data }) => (vacancies.value = data.notices || [])).catch(() => null);
});

const GROUP_ICON = { submitted: Send, review: Search, interview: CalendarClock, offer: Gift, appointed: BadgeCheck, closed: CircleX };
const counts = computed(() => Object.fromEntries(GROUPS.map((g) => [g.key, (applications.value || []).filter((a) => g.statuses.includes(a.status)).length])));
const attention = computed(() =>
  (applications.value || []).flatMap((a) => [
    a.attention?.offers && { id: `o${a.id}`, app: a, icon: Gift, tone: "text-[#8a5410] bg-[#F4A340]/20", text: "You have a job offer to answer." },
    a.attention?.openRequests && { id: `r${a.id}`, app: a, icon: CircleAlert, tone: "text-[#8a5410] bg-[#F4A340]/20", text: a.attention.openRequests === 1 ? "The team asked you for more information." : `The team asked you for more information (${a.attention.openRequests} requests).` },
    a.attention?.scheduled && { id: `s${a.id}`, app: a, icon: CalendarClock, tone: "text-[#0f7a67] bg-[#159B83]/12", text: a.attention.scheduled === 1 ? "You have an interview or assessment scheduled." : `You have ${a.attention.scheduled} interviews or assessments scheduled.` },
  ].filter(Boolean)),
);
const latest = computed(() => (applications.value || []).slice(0, 3));
</script>

<template>
  <div>
    <p class="text-xs font-semibold uppercase tracking-wide text-[#159B83]">Dashboard</p>
    <h1 class="display mt-1 text-2xl font-semibold sm:text-3xl">Welcome, {{ auth.firstName }}</h1>
    <p class="mt-1 text-sm text-ink-2">Follow your applications, answer the recruitment team and find new openings, all in one place.</p>
    <p v-if="auth.user && auth.user.email_verified === false" class="mt-4 rounded-lg border border-[#F4A340]/50 bg-[#F4A340]/10 px-4 py-3 text-sm">Confirm your email address before applying. Check your inbox for the code, or open <RouterLink to="/candidate/settings" class="link">Account settings</RouterLink>.</p>

    <p v-if="loadError" class="mt-6 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ loadError }}</p>

    <!-- Status boxes -->
    <section class="mt-6" aria-labelledby="status-h">
      <h2 id="status-h" class="sr-only">Applications by status</h2>
      <div v-if="!applications" class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"><div v-for="n in 6" :key="n" class="skeleton h-[4.5rem] rounded-xl" /></div>
      <div v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <RouterLink
          v-for="g in GROUPS"
          :key="g.key"
          :to="{ path: '/candidate/applications', query: { status: g.key } }"
          class="group flex items-center gap-4 rounded-xl border border-line bg-card px-4 py-3.5 transition hover:border-[#159B83] hover:shadow-sm"
        >
          <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg" :class="counts[g.key] ? 'bg-[#159B83]/12 text-[#0f7a67] dark:text-[#5fd3bd]' : 'bg-paper-2 text-muted'">
            <component :is="GROUP_ICON[g.key]" class="h-5 w-5" aria-hidden="true" />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-semibold">{{ g.label }}</span>
            <span class="block truncate text-xs text-muted">{{ g.hint }}</span>
          </span>
          <span class="num text-2xl font-bold" :class="counts[g.key] ? 'text-[#193B50] dark:text-white' : 'text-muted'">{{ counts[g.key] }}</span>
        </RouterLink>
      </div>
    </section>

    <div class="mt-6 grid gap-6 lg:grid-cols-3">
      <div class="min-w-0 space-y-6 lg:col-span-2">
        <!-- Needs your attention -->
        <section class="rounded-xl border border-line bg-card p-5" aria-labelledby="att-h">
          <h2 id="att-h" class="font-semibold">Needs your attention</h2>
          <div v-if="!applications" class="skeleton mt-3 h-16 rounded-lg" />
          <p v-else-if="!attention.length" class="mt-2 text-sm text-ink-2">Nothing to do right now. We'll show requests, interviews and offers here as soon as the team sends them.</p>
          <ul v-else class="mt-3 divide-y divide-line">
            <li v-for="x in attention" :key="x.id">
              <RouterLink :to="`/candidate/applications/${x.app.id}`" class="flex items-center gap-3 py-3 hover:text-[#159B83]">
                <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full" :class="x.tone"><component :is="x.icon" class="h-4 w-4" aria-hidden="true" /></span>
                <span class="min-w-0 flex-1"><span class="block text-sm font-medium">{{ x.text }}</span><span class="block truncate text-xs text-muted">{{ x.app.vacancy.title }}</span></span>
                <ChevronRight class="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
              </RouterLink>
            </li>
          </ul>
        </section>

        <!-- Latest applications -->
        <section class="rounded-xl border border-line bg-card p-5" aria-labelledby="apps-h">
          <div class="flex items-center justify-between gap-2">
            <h2 id="apps-h" class="font-semibold">Your latest applications</h2>
            <RouterLink v-if="applications?.length" to="/candidate/applications" class="text-sm font-semibold text-[#159B83] hover:underline">See all</RouterLink>
          </div>
          <div v-if="!applications" class="skeleton mt-3 h-20 rounded-lg" />
          <div v-else-if="!applications.length" class="mt-3 rounded-lg border border-dashed border-line-3 px-4 py-8 text-center">
            <Inbox class="mx-auto h-6 w-6 text-muted" aria-hidden="true" />
            <p class="mt-2 text-sm text-ink-2">You haven't applied for a position yet.</p>
            <RouterLink to="/candidate/vacancies" class="btn mt-3 bg-[#159B83] text-white hover:bg-[#12866f]">Browse available vacancies</RouterLink>
          </div>
          <ul v-else class="mt-3 divide-y divide-line">
            <li v-for="a in latest" :key="a.id">
              <RouterLink :to="`/candidate/applications/${a.id}`" class="flex flex-wrap items-center justify-between gap-2 py-3 hover:text-[#159B83]">
                <span class="min-w-0"><span class="block truncate text-sm font-medium">{{ a.vacancy.title }}</span><span class="block text-xs text-muted">Applied {{ when(a.submittedAt) }}</span></span>
                <span class="tag" :class="STATUS_TONE[a.status]">{{ STATUS[a.status] || a.status }}</span>
              </RouterLink>
            </li>
          </ul>
        </section>
      </div>

      <div class="min-w-0 space-y-6">
        <!-- Recent activity -->
        <section class="rounded-xl border border-line bg-card p-5" aria-labelledby="act-h">
          <div class="flex items-center justify-between gap-2">
            <h2 id="act-h" class="font-semibold">Recent activity</h2>
            <RouterLink v-if="activity?.length" to="/candidate/notifications" class="text-sm font-semibold text-[#159B83] hover:underline">All</RouterLink>
          </div>
          <div v-if="!activity" class="skeleton mt-3 h-24 rounded-lg" />
          <p v-else-if="!activity.length" class="mt-2 text-sm text-ink-2">No activity yet.</p>
          <ol v-else class="mt-3 space-y-3">
            <li v-for="n in activity" :key="n.id" class="text-sm">
              <RouterLink :to="`/candidate/applications/${n.applicationId}`" class="block hover:text-[#159B83]">
                <span class="flex items-start gap-2"><span v-if="!n.read" class="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#F4A340]" aria-label="Unread" /><span class="[overflow-wrap:anywhere]">{{ n.message }}</span></span>
                <span class="block text-xs text-muted">{{ n.vacancy.title }} · {{ when(n.createdAt) }}</span>
              </RouterLink>
            </li>
          </ol>
        </section>

        <!-- New vacancies -->
        <section class="rounded-xl border border-line bg-card p-5" aria-labelledby="vac-h">
          <h2 id="vac-h" class="font-semibold">New openings</h2>
          <p v-if="!vacancies.length" class="mt-2 text-sm text-ink-2">No new announcements. <RouterLink to="/candidate/vacancies" class="link">See all vacancies</RouterLink></p>
          <ul v-else class="mt-3 space-y-2">
            <li v-for="v in vacancies" :key="v.id">
              <RouterLink :to="`/candidate/vacancies/${v.id}`" class="flex items-start gap-2 rounded-lg p-2 text-sm hover:bg-paper-2">
                <BriefcaseBusiness class="mt-0.5 h-4 w-4 shrink-0 text-[#159B83]" aria-hidden="true" />
                <span class="min-w-0"><span class="block font-medium">{{ v.title }}</span><span class="block text-xs text-muted">{{ v.state === "UPCOMING" ? "Opens soon" : "Open now" }}<template v-if="v.deadline"> · apply by {{ new Date(v.deadline).toLocaleDateString() }}</template></span></span>
              </RouterLink>
            </li>
          </ul>
        </section>
      </div>
    </div>
  </div>
</template>
