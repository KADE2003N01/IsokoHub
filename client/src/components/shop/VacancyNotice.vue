<script setup>
// A slim announcement under the header for recently announced IsokoHub vacancies (open or
// opening soon). Dismissing hides that announcement only for this person: on the server for
// signed-in accounts (all their devices), in this browser for visitors. It never changes the
// vacancy. When the Owner re-announces a vacancy (a newer announced_at) it can show again.
import { ref, watch, computed } from "vue";
import { useRoute } from "vue-router";
import api from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { VACANCY_STATES } from "../../lib/careers.js";

const auth = useAuthStore();
const route = useRoute();
const KEY = "isoko-vacancy-notices-dismissed";
const notices = ref([]);
const busy = ref(false);

const localDismissed = () => {
  try {
    return new Set(JSON.parse(localStorage.getItem(KEY) || "[]"));
  } catch {
    return new Set();
  }
};
const noticeKey = (n) => `${n.id}:${n.announced_at}`;

async function load() {
  try {
    const { data } = await api.get("/careers/notices");
    const hidden = auth.isAuthenticated ? new Set() : localDismissed();
    notices.value = data.notices.filter((n) => !hidden.has(noticeKey(n)));
  } catch {
    notices.value = []; // an announcement is never worth an error message
  }
}
watch(() => auth.isAuthenticated, load, { immediate: true });

const current = computed(() => notices.value[0]);
// Not on the careers pages themselves, where the vacancy is already in front of them.
const shown = computed(() => current.value && !route.path.startsWith("/careers"));

async function dismiss() {
  const n = current.value;
  if (!n || busy.value) return;
  busy.value = true;
  try {
    if (auth.isAuthenticated) await api.post(`/careers/notices/${n.id}/dismiss`);
    else {
      const set = localDismissed();
      set.add(noticeKey(n));
      localStorage.setItem(KEY, JSON.stringify([...set].slice(-50)));
    }
  } catch {
    // Hide it for now anyway; it may come back on the next visit.
  } finally {
    notices.value = notices.value.filter((x) => x.id !== n.id);
    busy.value = false;
  }
}
</script>

<template>
  <aside v-if="shown" class="border-b border-[#193B50]/20 bg-[#193B50] text-white" aria-label="Job opening at IsokoHub">
    <div class="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm sm:px-6">
      <span class="rounded-full bg-[#F4A340] px-2 py-0.5 text-xs font-semibold text-[#193B50]">We're hiring</span>
      <RouterLink :to="`/careers/${current.id}`" class="min-w-0 flex-1 hover:underline">
        <strong>{{ current.title }}</strong>
        <span v-if="current.summary" class="hidden text-white/80 md:inline"> — {{ current.summary }}</span>
        <span class="text-white/70">
          · {{ VACANCY_STATES[current.state]?.label }}<template v-if="current.state === 'UPCOMING' && current.applications_open_at">, applications from {{ new Date(current.applications_open_at).toLocaleDateString() }}</template><template v-else-if="current.deadline">, apply by {{ new Date(current.deadline).toLocaleDateString() }}</template>
          · posted {{ new Date(current.announced_at).toLocaleDateString() }}
        </span>
      </RouterLink>
      <RouterLink :to="`/careers/${current.id}`" class="font-semibold text-[#F4A340] hover:underline">View role</RouterLink>
      <button type="button" class="rounded p-1 text-white/80 hover:bg-white/10 hover:text-white" :disabled="busy" aria-label="Dismiss this job announcement" @click="dismiss">✕</button>
    </div>
  </aside>
</template>
