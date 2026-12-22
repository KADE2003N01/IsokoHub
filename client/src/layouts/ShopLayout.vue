<script setup>
import { computed, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../stores/auth.js";
import { useCartStore } from "../stores/cart.js";
import Logo from "../components/ui/Logo.vue";
import CartDrawer from "../components/shop/CartDrawer.vue";
import SiteFooter from "../components/shop/SiteFooter.vue";
import VacancyNotice from "../components/shop/VacancyNotice.vue";
import GlobalSearchBar from "../components/shop/GlobalSearchBar.vue";
import { assetUrl } from "../lib/urls.js";
import ThemeToggle from "../components/ui/ThemeToggle.vue";
import { onMounted, onBeforeUnmount } from "vue";
import { on } from "../composables/useRealtime.js";
import { useToast } from "../composables/useToast.js";
import api from "../composables/useApi.js";
import { usePopover } from "../composables/usePopover.js";
import { LogOut } from "lucide-vue-next";

const toast = useToast();
let offLive = null;
// An IsokoHub-wide notice the platform owner set in Settings (e.g. planned maintenance).
const notice = ref(null);
onMounted(async () => {
  try {
    notice.value = (await api.get("/platform-notice")).data.notice || null;
  } catch {
    /* optional */
  }
});
onMounted(() => {
  offLive = on("order.updated", (o) => {
    if (!auth.isCustomer) return;
    if (o.status === "READY") {
      // Worded for how this order is received (older events carry no fulfilment: a pickup slot).
      if (o.fulfilment === "DELIVERY_ARRANGED") toast.success(`Order ${o.code} is ready. The business will deliver it at the agreed time.`, "Ready for delivery", { duration: 10000 });
      else if (o.fulfilment === "PICKUP_ARRANGED") toast.success(`Order ${o.code} is ready. Collect it at the agreed time and show your order code.`, "Ready for collection", { duration: 10000 });
      else toast.success(`Order ${o.code} is ready to collect. Show your pickup code at the shop.`, "Ready for pickup", { duration: 10000 });
      try {
        navigator.vibrate?.([200, 100, 200]);
      } catch {
        /* not supported */
      }
    } else if (o.status === "ACCEPTED") toast.info(`${o.code} was accepted. You'll get an alert when it's ready.`, "Order accepted");
    else if (o.status === "CANCELLED" && route.name !== "order") toast.warning(`${o.code} was cancelled. Open it to see why.`, "Order cancelled");
  });
});
onBeforeUnmount(() => offLive?.()); 

const auth = useAuthStore();
const cart = useCartStore();
const route = useRoute();
const router = useRouter();
// Header menus: one open at a time, closed by a press outside, Esc or a page change (usePopover).
const headerRoot = ref(null); // the ☰ menu panel sits inside the header, under the top bar
const accountRoot = ref(null);
const { open: menuOpen, toggle: toggleMenu } = usePopover(headerRoot);
const { open: accountOpen } = usePopover(accountRoot);

function logout() {
  auth.logout();
  cart.clear();
  router.push("/");
}

const links = computed(() => auth.isCandidate
  ? [{ to: "/careers", label: "Careers" }]
  : [
      { to: "/", label: "Marketplace", exact: true },
      { to: "/categories", label: "Categories" },
      { to: "/shops", label: "Shops" },
      { to: "/products", label: "Products & services" },
      // Secondary: only in the top bar from 1280px (always in the mobile menu and footer).
      { to: "/about", label: "How it works", wide: true },
      { to: "/careers", label: "Careers", wide: true },
    ]);
const isActive = (l) => (l.exact ? route.path === l.to : route.path.startsWith(l.to));
</script>

<template>
  <div class="flex min-h-screen flex-col">
    <header ref="headerRoot" class="sticky top-0 z-40 border-b border-line bg-card">
      <div class="mx-auto flex h-16 max-w-7xl items-center gap-4 px-4 sm:px-6">
        <RouterLink to="/" class="shrink-0" aria-label="IsokoHub home"><Logo /></RouterLink>

        <nav class="ml-2 hidden items-center gap-0.5 lg:flex" aria-label="Main">
          <RouterLink
            v-for="l in links"
            :key="l.to"
            :to="l.to"
            class="whitespace-nowrap rounded-md px-2.5 py-2 text-sm font-medium"
            :aria-current="isActive(l) ? 'page' : undefined"
            :class="[isActive(l) ? 'text-ink' : 'text-muted hover:text-ink', l.wide && 'hidden xl:inline-block']"
          >
            <span :class="isActive(l) && 'border-b-2 border-chili pb-[3px]'">{{ l.label }}</span>
          </RouterLink>
        </nav>

        <div class="ml-auto flex items-center gap-1">
          <template v-if="auth.isCustomer">
            <!-- Wherever the menu button (☰) shows, these live in the menu instead of the header. -->
            <RouterLink to="/orders" class="btn btn-ghost btn-sm hidden lg:inline-flex">Orders</RouterLink>
            <RouterLink to="/saved" class="btn btn-ghost btn-sm hidden lg:inline-flex">Saved</RouterLink>
          </template>

          <ThemeToggle class="text-ink-2" />

          <button
            v-if="!auth.isVendor && !auth.isCandidate"
            class="btn btn-sm relative ml-1"
            :class="cart.itemCount ? 'btn-dark' : 'btn-outline'"
            :aria-label="cart.itemCount ? `Open cart, ${cart.itemCount} ${cart.itemCount === 1 ? 'item' : 'items'}` : 'Open cart'"
            @click="cart.open = true"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 8h14l-1.2 11.1a2 2 0 0 1-2 1.9H8.2a2 2 0 0 1-2-1.9z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></svg>
            <span class="num">{{ cart.itemCount || "Cart" }}</span>
          </button>

          <div v-if="auth.isAuthenticated" ref="accountRoot" class="relative z-50 ml-1 hidden lg:block">
            <details class="group" :open="accountOpen" @toggle="accountOpen = $event.target.open">
              <summary class="flex h-8 w-8 cursor-pointer list-none items-center justify-center overflow-hidden rounded-full bg-forest text-xs font-semibold text-white" aria-label="Account menu">
                <img v-if="auth.user.avatar_url" :src="assetUrl(auth.user.avatar_url)" alt="" class="h-full w-full object-cover object-center" />
                <template v-else>{{ auth.firstName.slice(0, 1) }}</template>
              </summary>
              <div class="absolute right-0 z-50 mt-2 w-60 rounded-lg bg-card p-1.5 shadow-lg ring-1 ring-line">
                <p class="px-3 pb-2 pt-1.5 text-xs text-muted">Signed in as<br /><span class="font-semibold text-ink">{{ auth.user.name }}</span><br /><span class="break-all text-[#159B83]">{{ auth.user.email }}</span></p>
                <RouterLink v-if="auth.isVendor" to="/vendor" class="block rounded-md px-3 py-2 text-sm hover:bg-paper-2">Back to my workspace</RouterLink>
                <template v-else-if="auth.isCandidate">
                  <RouterLink to="/candidate" class="block rounded-md px-3 py-2 text-sm hover:bg-paper-2">Candidate Portal</RouterLink>
                  <RouterLink to="/candidate/applications" class="block rounded-md px-3 py-2 text-sm hover:bg-paper-2">My applications</RouterLink>
                  <RouterLink to="/candidate/profile" class="block rounded-md px-3 py-2 text-sm hover:bg-paper-2">My profile</RouterLink>
                </template>
                <template v-else>
                  <RouterLink to="/orders" class="block rounded-md px-3 py-2 text-sm hover:bg-paper-2">My orders</RouterLink>
                  <RouterLink to="/saved" class="block rounded-md px-3 py-2 text-sm hover:bg-paper-2">Saved shops</RouterLink>
                  <RouterLink to="/account" class="block rounded-md px-3 py-2 text-sm hover:bg-paper-2">Account</RouterLink>
                  <RouterLink to="/support" class="block rounded-md px-3 py-2 text-sm hover:bg-paper-2">Help &amp; support</RouterLink>
                </template>
                <RouterLink v-if="!auth.isCandidate" to="/business" class="block rounded-md px-3 py-2 text-sm hover:bg-paper-2">My businesses (staff)</RouterLink>
                <RouterLink v-if="!auth.isCandidate" to="/candidate/applications" class="block rounded-md px-3 py-2 text-sm hover:bg-paper-2">My job applications</RouterLink>
                <button class="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-danger hover:bg-danger-soft" @click="logout"><LogOut class="h-4 w-4 shrink-0" aria-hidden="true" /> Sign out</button>
              </div>
            </details>
          </div>
          <template v-else>
            <!-- Same breakpoint as the menu button: with ☰ visible, Log in / Sign up are in the menu only. -->
            <RouterLink :to="{ name: 'login', query: { redirect: route.fullPath } }" class="btn btn-ghost btn-sm hidden lg:inline-flex">Log in</RouterLink>
            <RouterLink to="/register" class="btn btn-primary btn-sm hidden lg:inline-flex">Sign up</RouterLink>
          </template>

          <button class="btn btn-ghost btn-sm px-2 lg:hidden" aria-label="Menu" :aria-expanded="menuOpen" @click="toggleMenu">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path v-if="!menuOpen" d="M4 7h16M4 12h16M4 17h16" /><path v-else d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      </div>

      <!-- Global search: part of the sticky header, so it sits right under the navigation and
           takes its own space (it never covers page content). Hidden for candidate accounts. -->
      <GlobalSearchBar v-if="!auth.isCandidate" />

      <!-- Scrolls on its own so every item is reachable on short screens; the header itself doesn't scroll. -->
      <div v-if="menuOpen" :class="auth.isCandidate ? 'max-h-[calc(100dvh-4rem)]' : 'max-h-[calc(100dvh-8rem)]'" class="overflow-y-auto overscroll-contain border-t border-line bg-paper px-4 pb-4 pt-3 lg:hidden">
        <!-- Below 1024px the avatar lives here, inside the menu, instead of in the top bar. -->
        <RouterLink v-if="auth.isAuthenticated" :to="auth.isVendor ? '/vendor' : auth.isCandidate ? '/candidate/profile' : '/account'" class="mb-2 flex items-center gap-3 rounded-lg border border-line bg-card p-3">
          <span class="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-forest text-sm font-semibold text-white">
            <img v-if="auth.user.avatar_url" :src="assetUrl(auth.user.avatar_url)" alt="" class="h-full w-full object-cover object-center" />
            <template v-else>{{ auth.firstName.slice(0, 1) }}</template>
          </span>
          <span class="min-w-0">
            <span class="block truncate font-semibold text-ink">{{ auth.user.name }}</span>
            <span class="block truncate text-sm text-[#159B83]">{{ auth.user.email }}</span>
            <span v-if="auth.user.user_ref" class="block text-xs text-muted">Account ID <span class="num">{{ auth.user.user_ref }}</span></span>
          </span>
        </RouterLink>
        <nav class="flex flex-col text-[0.95rem]">
          <RouterLink v-for="l in links" :key="l.to" :to="l.to" class="py-2.5 font-medium">{{ l.label }}</RouterLink>
          <template v-if="auth.isCustomer">
            <RouterLink to="/orders" class="py-2.5 font-medium">My orders</RouterLink>
            <RouterLink to="/saved" class="py-2.5 font-medium">Saved shops</RouterLink>
            <RouterLink to="/account" class="py-2.5 font-medium">Account</RouterLink>
            <RouterLink to="/support" class="py-2.5 font-medium">Help &amp; support</RouterLink>
          </template>
          <template v-if="auth.isAuthenticated && !auth.isCandidate">
            <RouterLink to="/business" class="py-2.5 font-medium">My businesses (staff)</RouterLink>
            <RouterLink to="/candidate/applications" class="py-2.5 font-medium">My job applications</RouterLink>
          </template>
          <template v-if="auth.isCandidate">
            <RouterLink to="/candidate" class="py-2.5 font-medium">Candidate Portal</RouterLink>
            <RouterLink to="/candidate/applications" class="py-2.5 font-medium">My applications</RouterLink>
            <RouterLink to="/candidate/profile" class="py-2.5 font-medium">My profile</RouterLink>
          </template>
          <button v-if="auth.isAuthenticated" class="flex items-center gap-2 py-2.5 text-left font-medium text-danger" @click="logout"><LogOut class="h-4 w-4 shrink-0" aria-hidden="true" /> Sign out</button>
          <div v-else class="mt-2 grid grid-cols-2 gap-2">
            <RouterLink :to="{ name: 'login', query: { redirect: route.fullPath } }" class="btn btn-outline">Log in</RouterLink>
            <RouterLink to="/register" class="btn btn-primary">Sign up</RouterLink>
          </div>
        </nav>
      </div>
      <div v-if="route.query.preview && auth.isVendor" class="bg-ink py-2 text-center text-xs text-paper">
        You're previewing the customer view. <RouterLink to="/vendor" class="hover:underline">Back to workspace</RouterLink>
      </div>
    </header>
    <VacancyNotice />

    <div v-if="notice" role="status" class="border-b border-line bg-[#F4A340]/15 px-4 py-2 text-center text-sm text-ink">{{ notice }}</div>
    <main class="flex-1">
      <slot />
    </main>

    <SiteFooter />

    <CartDrawer v-if="!auth.isCandidate" />
  </div>
</template>
