<script setup>
// /candidate/notifications: recruitment updates for the signed-in person's own applications
// (the candidate-facing timeline messages: received, under review, requests, interviews,
// offers, decisions), newest first, plus newly announced vacancies.
import { ref, computed, onMounted } from "vue";
import { Bell, CheckCheck, BriefcaseBusiness } from "lucide-vue-next";
import api, { errMsg } from "../../composables/useApi.js";
import { useToast } from "../../composables/useToast.js";
import { when } from "../../lib/format.js";
import { loadApplications } from "../../composables/useCandidatePortal.js";

const toast = useToast();
const items = ref(null);
const unread = ref(0);
const error = ref("");
const show = ref("all");
const notices = ref([]);
const marking = ref(false);

async function load() {
  try {
    const { data } = await api.get("/careers/me/notifications");
    items.value = data.notifications;
    unread.value = data.unread;
  } catch (e) {
    error.value = errMsg(e);
  }
}
onMounted(() => {
  load();
  api.get("/careers/notices").then(({ data }) => (notices.value = data.notices || [])).catch(() => null);
});
const shown = computed(() => (items.value || []).filter((n) => show.value === "all" || !n.read));

async function markAll() {
  marking.value = true;
  try {
    await api.post("/careers/me/notifications/read");
    await load();
    loadApplications();
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    marking.value = false;
  }
}
</script>

<template>
  <div>
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p class="text-xs font-semibold uppercase tracking-wide text-[#159B83]">Notifications</p>
        <h1 class="display mt-1 text-2xl font-semibold sm:text-3xl">Recruitment updates</h1>
        <p class="mt-1 text-sm text-ink-2">Every change to your applications appears here, and we email you important ones.</p>
      </div>
      <button v-if="unread" type="button" class="btn btn-outline btn-sm inline-flex items-center gap-1.5" :disabled="marking" @click="markAll"><CheckCheck class="h-4 w-4" aria-hidden="true" /> Mark all as read</button>
    </div>

    <div class="mt-5 flex gap-2" role="tablist" aria-label="Show">
      <button v-for="t in [{ k: 'all', l: 'All' }, { k: 'unread', l: `Unread${unread ? ` (${unread})` : ''}` }]" :key="t.k" type="button" role="tab" :aria-selected="show === t.k" class="rounded-full border px-3 py-1.5 text-sm" :class="show === t.k ? 'border-[#193B50] bg-[#193B50] text-white' : 'border-line bg-card text-ink-2 hover:bg-paper-2'" @click="show = t.k">{{ t.l }}</button>
    </div>

    <div class="mt-5 grid gap-6 lg:grid-cols-3">
      <section class="min-w-0 lg:col-span-2" aria-label="Application updates">
        <p v-if="error" class="rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ error }}</p>
        <div v-else-if="!items" class="space-y-2"><div v-for="n in 4" :key="n" class="skeleton h-16 rounded-xl" /></div>
        <div v-else-if="!shown.length" class="rounded-xl border border-dashed border-line-3 px-6 py-12 text-center text-sm text-ink-2">
          <Bell class="mx-auto h-6 w-6 text-muted" aria-hidden="true" />
          <p class="mt-2">{{ show === "unread" ? "You're all caught up." : "No updates yet. They'll appear here once you apply." }}</p>
        </div>
        <ul v-else class="divide-y divide-line rounded-xl border border-line bg-card">
          <li v-for="n in shown" :key="n.id">
            <RouterLink :to="`/candidate/applications/${n.applicationId}`" class="flex gap-3 p-4 hover:bg-paper-2" :class="!n.read && 'bg-[#F4A340]/5'">
              <span class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" :class="n.read ? 'bg-line' : 'bg-[#F4A340]'" :aria-label="n.read ? 'Read' : 'Unread'" />
              <span class="min-w-0">
                <span class="block text-sm [overflow-wrap:anywhere]" :class="!n.read && 'font-semibold'">{{ n.message }}</span>
                <span class="block text-xs text-muted">{{ n.vacancy.title }} · {{ when(n.createdAt) }}</span>
              </span>
            </RouterLink>
          </li>
        </ul>
      </section>

      <aside class="min-w-0">
        <section class="rounded-xl border border-line bg-card p-5" aria-labelledby="ann-h">
          <h2 id="ann-h" class="font-semibold">Vacancy announcements</h2>
          <p v-if="!notices.length" class="mt-2 text-sm text-ink-2">No new announcements.</p>
          <ul v-else class="mt-3 space-y-2">
            <li v-for="v in notices" :key="v.id">
              <RouterLink :to="`/candidate/vacancies/${v.id}`" class="flex items-start gap-2 rounded-lg p-2 text-sm hover:bg-paper-2">
                <BriefcaseBusiness class="mt-0.5 h-4 w-4 shrink-0 text-[#159B83]" aria-hidden="true" />
                <span class="min-w-0"><span class="block font-medium">{{ v.title }}</span><span class="block text-xs text-muted">{{ v.state === "UPCOMING" ? "Opens soon" : "Open now" }} · announced {{ when(v.announced_at) }}</span></span>
              </RouterLink>
            </li>
          </ul>
        </section>
      </aside>
    </div>
  </div>
</template>
