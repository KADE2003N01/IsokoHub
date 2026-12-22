<script setup>
// Admin Portal shell, used by both /owner (Owner Control Room) and /admin (staff workspace).
// Separate from the marketplace (ShopLayout) and the business workspace (VendorLayout):
// no shopping or vendor navigation appears here. The menu comes from the server's /me
// (role + permissions); it is display only, the server enforces every request.
import { ref, computed, watch, onMounted, onBeforeUnmount } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  LayoutDashboard, Users, Store, ShieldCheck, ShoppingBag, ReceiptText, LifeBuoy, BarChart3, Settings, ScrollText, BriefcaseBusiness,
  Bell, LogOut, Menu as MenuIcon, X, UserRound,
  LibraryBig, MonitorPlay,
} from "lucide-vue-next";
import Logo from "../components/ui/Logo.vue";
import PlatformActionHost from "../components/platform/PlatformActionHost.vue";
import { PLATFORM_ACTION_DONE } from "../lib/platformActions.js";
import UnlockBadge from "../components/platform/UnlockBadge.vue";
import { usePopover } from "../composables/usePopover.js";
import { usePlatformStore } from "../stores/platform.js";
import { menuSections } from "../lib/platformNav.js";
import { assetUrl } from "../lib/urls.js";
import platformApi from "../lib/platformApi.js";
import { when } from "../lib/format.js";

const platform = usePlatformStore();
const route = useRoute();
const router = useRouter();

const ICONS = { overview: LayoutDashboard, customers: Users, businesses: Store, admins: ShieldCheck, marketplace: ShoppingBag, orders: ReceiptText, support: LifeBuoy, analytics: BarChart3, settings: Settings, security: ScrollText, recruitment: BriefcaseBusiness, collections: LibraryBig, website: MonitorPlay };

const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const sections = computed(() => menuSections(platform.me));
const roleLabel = computed(() => (platform.isOwner ? "Platform Owner" : "Platform Admin"));
const workspace = computed(() => (platform.isOwner ? "Owner Control Room" : "Admin workspace"));
const initials = computed(() => (platform.me?.user?.name || "?").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase());

const drawer = ref(false);
// Bell and account menu: one open at a time, closed by a press outside, Esc or a page change.
const bellRoot = ref(null);
const menuRoot = ref(null);
const { open: bell, toggle: toggleBell } = usePopover(bellRoot, { onOpen: () => loadAttention({ ifOlderThan: 15_000 }) });
const { open: menu, toggle: toggleMenu } = usePopover(menuRoot);
const attentionItems = ref([]);
const attentionError = ref("");
const attentionLoading = ref(false);
let attentionTimer;
watch(() => route.fullPath, () => {
  drawer.value = false;
  backgroundCheck(60_000); // not on every page change: each check costs several database round trips
});

const linkTo = (s) => (s.path ? `${base.value}/${s.path}` : base.value);
const isActive = (s) => (s.path ? [s.path, ...(s.alsoActive || [])].some((p) => route.path.startsWith(`${base.value}/${p}`)) : route.path === base.value);

// "Needs attention" bell. Each check costs one Admin Portal request (access check + three small
// queries), so it is fetched only when useful:
//   - a couple of seconds after the portal opens (the page's own data goes first);
//   - every 2 minutes while the tab is visible; never while it is hidden;
//   - when you come back to the tab, change page or open the bell, if the list is older than
//     60 s (page/tab) or 15 s (bell);
//   - shortly after any successful action (an approval may have resolved an item).
// One request at a time. A failed background check keeps the last list and stays quiet;
// the error shows only when you open the bell or press Refresh.
let attentionAt = 0;
async function loadAttention({ ifOlderThan = 0, quiet = false } = {}) {
  if (attentionLoading.value) return;
  if (ifOlderThan && Date.now() - attentionAt < ifOlderThan) return;
  attentionAt = Date.now();
  attentionLoading.value = true;
  if (!quiet) attentionError.value = "";
  try {
    attentionItems.value = (await platformApi.get("/notifications")).data.items || [];
    attentionError.value = "";
  } catch {
    if (!quiet || bell.value) attentionError.value = "Couldn't load items needing attention.";
  } finally {
    attentionLoading.value = false;
  }
}
const backgroundCheck = (ifOlderThan = 0) => document.visibilityState === "visible" && loadAttention({ ifOlderThan, quiet: true });
function openAttention(item) {
  bell.value = false;
  router.push(`${base.value}${item.to}`);
}
const onVisible = () => backgroundCheck(60_000);
let firstCheck, afterActionCheck;
const onActionDone = () => {
  clearTimeout(afterActionCheck);
  afterActionCheck = setTimeout(() => backgroundCheck(), 1500); // several quick actions = one check
};
onMounted(() => {
  firstCheck = setTimeout(() => backgroundCheck(), 2000);
  attentionTimer = setInterval(() => backgroundCheck(), 120_000);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener(PLATFORM_ACTION_DONE, onActionDone);
});
onBeforeUnmount(() => {
  clearTimeout(firstCheck);
  clearTimeout(afterActionCheck);
  clearInterval(attentionTimer);
  document.removeEventListener("visibilitychange", onVisible);
  window.removeEventListener(PLATFORM_ACTION_DONE, onActionDone);
});

const signingOut = ref(false);
async function signOut() {
  signingOut.value = true;
  await platform.logout().catch(() => null);
  router.replace({ name: "admin-login", query: { notice: "signed-out" } });
}
</script>

<template>
  <div class="min-h-screen bg-[#f4f6f8] text-ink dark:bg-paper">
    <!-- Sidebar (desktop) / drawer (mobile) -->
    <div v-if="drawer" class="fixed inset-0 z-30 bg-black/40 lg:hidden" aria-hidden="true" @click="drawer = false" />
    <aside
      class="rail fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-side text-white transition-[transform,visibility] lg:translate-x-0"
      :class="drawer ? 'translate-x-0' : '-translate-x-full max-lg:invisible'"
      aria-label="Admin Portal"
    >
      <div class="flex items-center justify-between px-5 pb-4 pt-5">
        <Logo light />
        <button class="rounded p-1 text-white/70 hover:text-white lg:hidden" aria-label="Close menu" @click="drawer = false"><X class="h-5 w-5" /></button>
      </div>
      <div class="rail-fold mx-5 mb-4 min-w-[13.5rem] whitespace-nowrap rounded-lg bg-white/5 px-3 py-2">
        <p class="text-[0.7rem] font-semibold uppercase tracking-[0.14em] text-[#F4A340]">{{ workspace }}</p>
        <p class="mt-0.5 text-xs text-white/60">IsokoHub Admin Portal</p>
      </div>
      <nav class="flex-1 overflow-y-auto overflow-x-hidden px-3 pb-4" aria-label="Sections">
        <RouterLink
          v-for="s in sections"
          :key="s.key"
          :to="linkTo(s)"
          class="mb-0.5 flex items-center gap-3 rounded-lg px-[15px] py-2.5 text-sm transition-colors"
          :class="isActive(s) ? 'bg-[#159B83] font-semibold text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'"
          :aria-current="isActive(s) ? 'page' : undefined"
        >
          <component :is="ICONS[s.icon]" class="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
          <span class="rail-label flex-1">{{ s.label }}</span>
        </RouterLink>
      </nav>
      <div class="border-t border-white/10 px-3 pt-3">
        <RouterLink
          :to="`${base}/profile`"
          class="flex items-center gap-3 rounded-lg px-[15px] py-2.5 text-sm transition-colors"
          :class="route.path === `${base}/profile` ? 'bg-[#159B83] font-semibold text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'"
          :aria-current="route.path === `${base}/profile` ? 'page' : undefined"
        >
          <UserRound class="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
          <span class="rail-label flex-1">My profile</span>
        </RouterLink>
      </div>
      <div class="rail-fold min-w-[16rem] border-t border-white/10 px-5 py-4 text-xs text-white/50">Signed in with two-factor · session ends after 8 hours or when this tab closes</div>
    </aside>

    <!-- Main column -->
    <div class="rail-offset">
      <header class="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-line bg-card/95 px-4 backdrop-blur sm:px-6">
        <button class="rounded-md p-2 text-ink-2 hover:bg-paper-2 lg:hidden" aria-label="Open menu" @click="drawer = true"><MenuIcon class="h-5 w-5" /></button>
        <p class="min-w-0 flex-1 truncate font-semibold">{{ route.meta.title || workspace }}</p>

        <!-- Kinds of sensitive action unlocked by a two-factor check, with "Lock now" -->
        <UnlockBadge />

        <div ref="bellRoot" class="relative">
          <button class="relative rounded-md p-2 text-ink-2 hover:bg-paper-2" :aria-expanded="bell" :aria-label="attentionItems.length ? `Needs attention, ${attentionItems.length} items` : 'Needs attention'" @click="toggleBell">
            <Bell class="h-5 w-5" />
            <span v-if="attentionItems.length" class="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white">{{ attentionItems.length > 99 ? "99+" : attentionItems.length }}</span>
          </button>
          <div v-if="bell" class="absolute right-0 z-30 mt-2 max-h-[70vh] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-line bg-card p-3 text-sm shadow-lg" role="region" aria-label="Items needing attention">
            <div class="flex items-center justify-between gap-3 px-2 py-1"><p class="font-semibold">Needs attention</p><button class="act" :disabled="attentionLoading" @click="loadAttention()">Refresh</button></div>
            <p v-if="attentionError" class="m-2 rounded-md bg-danger-soft p-2 text-danger" role="alert">{{ attentionError }} <button class="font-semibold underline" @click="loadAttention()">Retry</button></p>
            <p v-else-if="attentionLoading && !attentionItems.length" class="p-3 text-ink-2">Loading…</p>
            <p v-else-if="!attentionItems.length" class="p-3 text-ink-2">Nothing needs attention right now.</p>
            <ul v-else class="mt-2 divide-y divide-line">
              <li v-for="item in attentionItems" :key="item.id">
                <button class="w-full rounded-md px-2 py-3 text-left hover:bg-paper-2" @click="openAttention(item)">
                  <span class="block font-medium">{{ item.title }}</span>
                  <span class="mt-0.5 block text-xs text-ink-2">{{ item.detail }}</span>
                  <span class="mt-1 block text-[11px] text-muted">{{ when(item.at) }} · {{ item.kind === "VENDOR_REVIEW" ? "Vendor review" : item.kind === "CANDIDATE_REVIEW" ? "Candidate review" : "Support case" }}</span>
                </button>
              </li>
            </ul>
          </div>
        </div>

        <!-- Identity + account menu -->
        <div ref="menuRoot" class="relative">
          <!-- Photo only; the name and role are in the menu it opens (and in the tooltip). -->
          <button
            class="flex items-center rounded-full p-0.5 ring-offset-2 ring-offset-card hover:ring-2 hover:ring-[#159B83]/50"
            :aria-expanded="menu"
            :aria-label="`Account menu: ${platform.me?.user?.name || ''}, ${roleLabel}`"
            :title="`${platform.me?.user?.name || ''} · ${roleLabel}`"
            @click="toggleMenu"
          >
            <span class="flex h-9 w-9 items-center justify-center overflow-hidden rounded-full bg-[#193B50] text-xs font-semibold text-white" aria-hidden="true">
              <img v-if="platform.me?.user?.avatarUrl" :src="assetUrl(platform.me.user.avatarUrl)" alt="" class="h-full w-full object-cover object-center" />
              <template v-else>{{ initials }}</template>
            </span>
          </button>
          <div v-if="menu" class="absolute right-0 z-30 mt-2 w-64 rounded-lg border border-line bg-card p-2 text-sm shadow-lg">
            <div class="px-3 py-2">
              <p class="truncate font-semibold">{{ platform.me?.user?.name }}</p>
              <p class="truncate text-xs text-muted">{{ platform.me?.user?.email }}</p>
              <p v-if="platform.me?.user?.userRef" class="mt-0.5 text-xs text-muted">Account ID: <span class="num font-semibold text-ink">{{ platform.me.user.userRef }}</span></p>
              <p class="mt-1 text-xs" :class="platform.isOwner ? 'text-[#c27716]' : 'text-[#159B83]'">{{ roleLabel }}</p>
            </div>
            <RouterLink :to="`${base}/profile`" class="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left hover:bg-paper-2"><UserRound class="h-4 w-4" /> My profile</RouterLink>
            <button class="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-danger hover:bg-paper-2" :disabled="signingOut" @click="signOut">
              <LogOut class="h-4 w-4" /> {{ signingOut ? "Signing out…" : "Sign out" }}
            </button>
          </div>
        </div>
      </header>

      <main class="mx-auto min-w-0 max-w-7xl px-4 py-8 sm:px-6">
        <RouterView />
      </main>
      <PlatformActionHost />
    </div>
  </div>
</template>
