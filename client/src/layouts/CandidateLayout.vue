<script setup>
// The Candidate Portal workspace (/candidate/*): sidebar navigation (a drawer on small
// screens), the signed-in person's identity, and the page. Used by CANDIDATE accounts and by
// customers and vendors for their own job applications (their roles are unchanged).
import { ref, computed, watch, onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import { LayoutDashboard, BriefcaseBusiness, FileText, UserRound, Bell, Settings, LogOut, Menu as MenuIcon, X, Store, LifeBuoy } from "lucide-vue-next";
import { useAuthStore } from "../stores/auth.js";
import { useCartStore } from "../stores/cart.js";
import Logo from "../components/ui/Logo.vue";
import ThemeToggle from "../components/ui/ThemeToggle.vue";
import UserRef from "../components/ui/UserRef.vue";
import { assetUrl } from "../lib/urls.js";
import { initials } from "../lib/format.js";
import { useCandidatePortal, loadApplications, resetCandidatePortal } from "../composables/useCandidatePortal.js";

const auth = useAuthStore();
const cart = useCartStore();
const route = useRoute();
const router = useRouter();
const drawer = ref(false);
const { unread, needsAction } = useCandidatePortal();

onMounted(loadApplications);
watch(() => route.fullPath, () => (drawer.value = false));

const nav = computed(() => [
  { to: "/candidate", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { to: "/candidate/vacancies", label: "Available vacancies", icon: BriefcaseBusiness },
  { to: "/candidate/applications", label: "My applications", icon: FileText, badge: needsAction.value, hot: true },
  { to: "/candidate/profile", label: "My profile", icon: UserRound },
  { to: "/candidate/notifications", label: "Notifications", icon: Bell, badge: unread.value },
  { to: "/candidate/settings", label: "Account settings", icon: Settings },
]);
const isActive = (item) => (item.exact ? route.path === item.to : route.path.startsWith(item.to));
const title = computed(() => route.meta.title || "Candidate Portal");

function logout() {
  resetCandidatePortal();
  auth.logout();
  cart.clear();
  router.push("/login");
}
</script>

<template>
  <div class="min-h-screen bg-paper">
    <!-- Small screens: top bar with the menu button; the identity lives in the drawer. -->
    <header class="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-side-line bg-side px-4 text-side-ink lg:hidden">
      <button class="-ml-2 rounded-md p-2 hover:bg-white/10" aria-label="Open menu" :aria-expanded="drawer" @click="drawer = true">
        <MenuIcon class="h-5 w-5" />
      </button>
      <RouterLink to="/candidate" class="min-w-0" aria-label="Candidate Portal dashboard"><Logo light /></RouterLink>
      <RouterLink to="/candidate/notifications" class="relative rounded-md p-2 hover:bg-white/10" :aria-label="unread ? `Notifications, ${unread} unread` : 'Notifications'">
        <Bell class="h-5 w-5" />
        <span v-if="unread" class="num absolute right-0.5 top-0.5 min-w-[1.1rem] rounded-full bg-[#F4A340] px-1 text-center text-[0.65rem] font-bold leading-[1.1rem] text-[#193B50]">{{ unread }}</span>
      </RouterLink>
    </header>

    <Transition name="fade">
      <div v-if="drawer" class="fixed inset-0 z-40 bg-black/50 lg:hidden" @click="drawer = false" />
    </Transition>

    <aside
      class="fixed inset-y-0 left-0 z-50 flex w-64 flex-col bg-side text-side-ink transition-[transform,visibility] duration-200 lg:translate-x-0"
      :class="drawer ? 'translate-x-0' : '-translate-x-full max-lg:invisible'"
      aria-label="Candidate Portal"
    >
      <div class="flex items-center justify-between px-5 pb-4 pt-5">
        <RouterLink to="/candidate" aria-label="Candidate Portal dashboard"><Logo light /></RouterLink>
        <button class="rounded-md p-1.5 text-side-ink/75 hover:bg-white/10 lg:hidden" aria-label="Close menu" @click="drawer = false">
          <X class="h-4 w-4" />
        </button>
      </div>

      <!-- Who is signed in -->
      <RouterLink to="/candidate/profile" class="mx-3 flex items-center gap-3 rounded-lg border border-side-line bg-side-panel p-3 hover:bg-white/5">
        <span class="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#159B83] text-sm font-semibold text-white">
          <img v-if="auth.user?.avatar_url" :src="assetUrl(auth.user.avatar_url)" alt="" class="h-full w-full object-cover object-center" />
          <template v-else>{{ initials(auth.user?.name || "") }}</template>
        </span>
        <span class="min-w-0">
          <span class="block truncate text-sm font-semibold">{{ auth.user?.name }}</span>
          <span class="block truncate text-xs text-[#5fd3bd]">{{ auth.user?.email }}</span>
        </span>
      </RouterLink>

      <nav class="mt-5 flex-1 space-y-0.5 overflow-y-auto px-3" aria-label="Candidate Portal pages">
        <p class="px-3 pb-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-side-ink/70">Candidate Portal</p>
        <RouterLink
          v-for="item in nav"
          :key="item.to"
          :to="item.to"
          class="flex items-center gap-3 rounded-md px-3 py-2 text-sm transition"
          :class="isActive(item) ? 'bg-side-ink font-semibold text-side' : 'text-side-ink/80 hover:bg-white/5 hover:text-side-ink'"
          :aria-current="isActive(item) ? 'page' : undefined"
        >
          <component :is="item.icon" class="h-4 w-4 shrink-0" aria-hidden="true" />
          <span class="flex-1">{{ item.label }}</span>
          <span
            v-if="item.badge"
            class="num min-w-[1.4rem] rounded px-1.5 text-center text-xs font-bold leading-5"
            :class="item.hot ? 'bg-[#F4A340] text-[#193B50]' : isActive(item) ? 'bg-side text-side-ink' : 'bg-white/15 text-side-ink'"
          >{{ item.badge }}</span>
        </RouterLink>
      </nav>

      <div class="border-t border-side-line p-3">
        <!-- Help & support pages exist for customers (/support) and vendors (/vendor/support) only. -->
        <RouterLink v-if="auth.isCustomer || auth.isVendor" :to="auth.isVendor ? '/vendor/support' : '/support'" class="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-side-ink/80 hover:bg-white/5 hover:text-side-ink"><LifeBuoy class="h-4 w-4" aria-hidden="true" /> Help &amp; support</RouterLink>
        <!-- Customers and vendors keep their marketplace access; candidates have none. -->
        <RouterLink v-if="auth.isVendor" to="/vendor" class="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-side-ink/80 hover:bg-white/5 hover:text-side-ink"><Store class="h-4 w-4" aria-hidden="true" /> Back to my workspace</RouterLink>
        <RouterLink v-else-if="auth.isCustomer" to="/" class="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-side-ink/80 hover:bg-white/5 hover:text-side-ink"><Store class="h-4 w-4" aria-hidden="true" /> Back to the marketplace</RouterLink>
        <ThemeToggle label class="rounded-md text-side-ink/85 hover:bg-white/5" />
        <button class="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm text-side-ink/80 hover:bg-white/5 hover:text-side-ink" @click="logout"><LogOut class="h-4 w-4" aria-hidden="true" /> Log out</button>
      </div>
    </aside>

    <div class="lg:pl-64">
      <!-- Large screens: page title and identity across the top. -->
      <div class="hidden items-center justify-between gap-4 border-b border-line bg-card px-8 py-3 lg:flex">
        <p class="text-sm text-muted">Candidate Portal · <span class="font-medium text-ink">{{ title }}</span></p>
        <div class="flex items-center gap-3">
          <RouterLink to="/candidate/notifications" class="relative rounded-md p-2 text-ink-2 hover:bg-paper-2" :aria-label="unread ? `Notifications, ${unread} unread` : 'Notifications'">
            <Bell class="h-5 w-5" />
            <span v-if="unread" class="num absolute right-0.5 top-0.5 min-w-[1.1rem] rounded-full bg-[#F4A340] px-1 text-center text-[0.65rem] font-bold leading-[1.1rem] text-[#193B50]">{{ unread }}</span>
          </RouterLink>
          <div class="text-right text-xs leading-tight">
            <p class="font-semibold text-ink">{{ auth.user?.name }}</p>
            <p class="text-[#159B83]">{{ auth.user?.email }}</p>
            <UserRef v-if="auth.user?.user_ref" :value="auth.user.user_ref" />
          </div>
        </div>
      </div>
      <main class="mx-auto min-w-0 max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:px-8 lg:pt-8">
        <RouterView />
      </main>
    </div>
  </div>
</template>
