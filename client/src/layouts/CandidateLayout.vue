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
const title = computed(() => route.meta.title || "Dashboard");

function logout() {
  resetCandidatePortal();
  auth.logout();
  cart.clear();
  router.push("/login");
}
</script>

<template>
  <div class="min-h-screen bg-paper">
    <!-- Small screens: menu, logo, notifications and who is signed in. -->
    <header class="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-side-line bg-side px-4 text-side-ink lg:hidden">
      <button class="-ml-2 rounded-md p-2 hover:bg-white/10" aria-label="Open menu" :aria-expanded="drawer" @click="drawer = true">
        <MenuIcon class="h-5 w-5" />
      </button>
      <RouterLink to="/candidate" class="min-w-0" aria-label="Dashboard"><Logo light /></RouterLink>
      <span class="flex items-center gap-1">
        <RouterLink to="/candidate/notifications" class="relative rounded-md p-2 hover:bg-white/10" :aria-label="unread ? `Notifications, ${unread} unread` : 'Notifications'">
          <Bell class="h-5 w-5" />
          <span v-if="unread" class="num absolute right-0.5 top-0.5 min-w-[1.1rem] rounded-full bg-[#F4A340] px-1 text-center text-[0.65rem] font-bold leading-[1.1rem] text-[#193B50]">{{ unread }}</span>
        </RouterLink>
        <RouterLink to="/candidate/profile" class="rounded-full" :aria-label="`My profile (${auth.user?.name || ''})`">
          <span class="flex h-8 w-8 items-center justify-center overflow-hidden rounded-full bg-[#159B83] text-xs font-semibold text-white">
            <img v-if="auth.user?.avatar_url" :src="assetUrl(auth.user.avatar_url)" alt="" class="h-full w-full object-cover object-center" />
            <template v-else>{{ initials(auth.user?.name || "") }}</template>
          </span>
        </RouterLink>
      </span>
    </header>

    <Transition name="fade">
      <div v-if="drawer" class="fixed inset-0 z-40 bg-black/50 lg:hidden" @click="drawer = false" />
    </Transition>

    <!-- Sidebar: icons only on large screens until hovered; a drawer on small screens. -->
    <aside
      class="rail fixed inset-y-0 left-0 z-50 flex w-64 flex-col bg-side text-side-ink transition-[transform,visibility] duration-200 lg:translate-x-0"
      :class="drawer ? 'translate-x-0' : '-translate-x-full max-lg:invisible'"
      aria-label="Candidate Portal"
    >
      <div class="flex items-center justify-between px-5 pb-4 pt-5">
        <RouterLink to="/candidate" aria-label="Dashboard"><Logo light /></RouterLink>
        <button class="rounded-md p-1.5 text-side-ink/75 hover:bg-white/10 lg:hidden" aria-label="Close menu" @click="drawer = false">
          <X class="h-4 w-4" />
        </button>
      </div>

      <nav class="mt-2 flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden px-3" aria-label="Candidate Portal pages">
        <RouterLink
          v-for="item in nav"
          :key="item.to"
          :to="item.to"
          class="relative flex items-center gap-3 rounded-md px-4 py-2.5 text-sm transition"
          :class="isActive(item) ? 'bg-side-ink font-semibold text-side' : 'text-side-ink/80 hover:bg-white/5 hover:text-side-ink'"
          :aria-current="isActive(item) ? 'page' : undefined"
        >
          <component :is="item.icon" class="h-4 w-4 shrink-0" aria-hidden="true" />
          <span class="rail-label flex-1">{{ item.label }}</span>
          <span
            v-if="item.badge"
            class="rail-badge num min-w-[1.4rem] rounded px-1.5 text-center text-xs font-bold leading-5"
            :class="item.hot ? 'bg-[#F4A340] text-[#193B50]' : isActive(item) ? 'bg-side text-side-ink' : 'bg-white/15 text-side-ink'"
          >{{ item.badge }}</span>
        </RouterLink>
      </nav>

      <div class="space-y-0.5 border-t border-side-line p-3">
        <!-- Help & support pages exist for customers (/support) and vendors (/vendor/support) only. -->
        <RouterLink v-if="auth.isCustomer || auth.isVendor" :to="auth.isVendor ? '/vendor/support' : '/support'" class="flex items-center gap-3 rounded-md px-4 py-2 text-sm text-side-ink/80 hover:bg-white/5 hover:text-side-ink"><LifeBuoy class="h-4 w-4 shrink-0" aria-hidden="true" /> <span class="rail-label">Help &amp; support</span></RouterLink>
        <!-- Customers and vendors keep their marketplace access; candidates have none. -->
        <RouterLink v-if="auth.isVendor" to="/vendor" class="flex items-center gap-3 rounded-md px-4 py-2 text-sm text-side-ink/80 hover:bg-white/5 hover:text-side-ink"><Store class="h-4 w-4 shrink-0" aria-hidden="true" /> <span class="rail-label">Back to my workspace</span></RouterLink>
        <RouterLink v-else-if="auth.isCustomer" to="/" class="flex items-center gap-3 rounded-md px-4 py-2 text-sm text-side-ink/80 hover:bg-white/5 hover:text-side-ink"><Store class="h-4 w-4 shrink-0" aria-hidden="true" /> <span class="rail-label">Back to the marketplace</span></RouterLink>
        <ThemeToggle rail class="rounded-md !px-4 text-side-ink/85 hover:bg-white/5" />
        <button class="flex w-full items-center gap-3 rounded-md px-4 py-2 text-left text-sm text-side-ink/80 hover:bg-white/5 hover:text-side-ink" @click="logout"><LogOut class="h-4 w-4 shrink-0" aria-hidden="true" /> <span class="rail-label">Sign out</span></button>
      </div>
    </aside>

    <div class="rail-offset">
      <!-- Large screens: page title on the left; notifications and who is signed in on the right. -->
      <div class="hidden items-center justify-between gap-4 border-b border-line bg-card px-8 py-3 lg:flex">
        <p class="text-lg font-semibold text-ink">{{ title }}</p>
        <div class="flex items-center gap-2">
          <RouterLink to="/candidate/notifications" class="relative rounded-md p-2 text-ink-2 hover:bg-paper-2" :aria-label="unread ? `Notifications, ${unread} unread` : 'Notifications'">
            <Bell class="h-5 w-5" />
            <span v-if="unread" class="num absolute right-0.5 top-0.5 min-w-[1.1rem] rounded-full bg-[#F4A340] px-1 text-center text-[0.65rem] font-bold leading-[1.1rem] text-[#193B50]">{{ unread }}</span>
          </RouterLink>
          <RouterLink to="/candidate/profile" class="flex items-center gap-2.5 rounded-full py-1 pl-1 pr-3 hover:bg-paper-2" aria-label="My profile">
            <span class="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#159B83] text-sm font-semibold text-white">
              <img v-if="auth.user?.avatar_url" :src="assetUrl(auth.user.avatar_url)" alt="" class="h-full w-full object-cover object-center" />
              <template v-else>{{ initials(auth.user?.name || "") }}</template>
            </span>
            <span class="max-w-[14rem] truncate text-sm font-semibold text-ink">{{ auth.user?.name }}</span>
          </RouterLink>
        </div>
      </div>
      <main class="mx-auto min-w-0 max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:px-8 lg:pt-8">
        <RouterView />
      </main>
    </div>
  </div>
</template>
