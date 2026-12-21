<script setup>
import { ref, computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../stores/auth.js";
import { useShopStore } from "../stores/shop.js";
import { useToast } from "../composables/useToast.js";
import { usePolling } from "../composables/usePolling.js";
import { useLive } from "../composables/useLive.js";
import api, { errMsg } from "../composables/useApi.js";
import Logo from "../components/ui/Logo.vue";
import ThemeToggle from "../components/ui/ThemeToggle.vue";
import { Menu as MenuIcon, X, ExternalLink, LogOut, LayoutDashboard, ReceiptText, Package, Star, BadgePercent, Settings, Users, LifeBuoy, Volume2, UserRound } from "lucide-vue-next";
import { migrateKey } from "../lib/storage.js";

const auth = useAuthStore();
const shop = useShopStore();
const toast = useToast();
const route = useRoute();
const router = useRouter();

const drawer = ref(false);
const toggling = ref(false);
const unreplied = ref(0);
let lastCount = null;
migrateKey("isoko-chime"); // moves an existing cb-chime setting across once
const sound = ref((localStorage.getItem("isoko-chime") ?? localStorage.getItem("cb-chime")) !== "off");
watch(sound, (v) => {
  try {
    localStorage.setItem("isoko-chime", v ? "on" : "off");
  } catch {
    /* ignore */
  }
});
function chime() {
  if (!sound.value) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [880, 1175].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.18 + 0.35);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.18);
      o.stop(ctx.currentTime + i * 0.18 + 0.4);
    });
  } catch {
    /* audio unavailable */
  }
}

watch(() => route.fullPath, () => (drawer.value = false));

// Staff see only the pages their business permissions open; the owner sees everything.
const nav = computed(() =>
  [
    { to: "/vendor", label: "Overview", icon: LayoutDashboard, exact: true, perm: ["stats.view"] },
    { to: "/vendor/orders", label: "Orders", icon: ReceiptText, badge: shop.newOrders, hot: true, perm: ["orders.view", "orders.manage"] },
    { to: "/vendor/menu", label: "Items", icon: Package, perm: ["menu.manage"] },
    { to: "/vendor/reviews", label: "Reviews", icon: Star, badge: unreplied.value, perm: ["reviews.reply"] },
    { to: "/vendor/promotions", label: "Promotions", icon: BadgePercent, perm: ["promos.manage"] },
    { to: "/vendor/settings", label: "Shop settings", icon: Settings, perm: ["profile.manage"] },
    { to: "/vendor/team", label: "Team", icon: Users, owner: true },
    { to: "/vendor/support", label: "Support", icon: LifeBuoy, perm: [] },
    { to: "/vendor/account", label: "My account", icon: UserRound, perm: [] },
  ].filter((i) => (i.owner ? !shop.isStaff : !i.perm.length || shop.can(...i.perm))),
);

// The marketplace application (owner only): pending, rejected or suspended businesses are hidden.
const application = ref(null);
async function loadApplication() {
  if (shop.isStaff) return;
  try {
    application.value = (await api.get("/vendor/application")).data.application;
  } catch {
    /* banner is optional */
  }
}
loadApplication();
const resubmitting = ref(false);
async function resubmit() {
  resubmitting.value = true;
  try {
    toast.success((await api.post("/vendor/application/resubmit")).data.message);
    await loadApplication();
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    resubmitting.value = false;
  }
}
function leaveBusiness() {
  shop.actAs("");
  router.push({ name: "my-businesses" });
}


function isActive(item) {
  return item.exact ? route.path === item.to : route.path.startsWith(item.to);
}

function setTitle(n) {
  const base = document.title.replace(/^\(\d+\)\s*/, "");
  document.title = n > 0 ? `(${n}) ${base}` : base;
}

async function pollOrders() {
  if (!shop.can("orders.view", "orders.manage")) return;
  try {
    // one cheap request for both sidebar badges
    const { data } = await api.get("/vendor/badges");
    const n = data.new_orders;
    if (lastCount !== null && n > lastCount) {
      toast.info(n - lastCount > 1 ? `${n - lastCount} new orders are waiting on the board.` : "A new order is waiting on the board.", "New order", { duration: 12000 });
      chime();
    }
    lastCount = n;
    shop.newOrders = n;
    unreplied.value = data.unreplied;
    setTitle(n);
  } catch {
    /* silent; next tick retries */
  }
}
useLive(["order.created", "order.updated"], pollOrders);
usePolling(pollOrders, 60000); // fallback if the live connection drops
watch(() => route.path, pollOrders);
router.afterEach(() => setTitle(shop.newOrders));

async function toggleOpen() {
  toggling.value = true;
  try {
    const v = await shop.toggleOpen();
    toast.success(v.is_open ? "You're accepting orders" : "Orders paused. Customers can still browse your items.");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    toggling.value = false;
  }
}

function logout() {
  shop.actAs("");
  auth.logout();
  shop.reset();
  document.title = "IsokoHub";
  router.push("/login");
}
</script>

<template>
  <div class="min-h-screen bg-paper">
    <!-- Mobile top bar -->
    <header class="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-side-line bg-side px-4 text-side-ink lg:hidden">
      <button class="-ml-2 rounded-md p-2 hover:bg-white/10" aria-label="Open menu" @click="drawer = true">
        <MenuIcon class="h-5 w-5" />
      </button>
      <span class="truncate px-3 text-sm font-semibold">{{ shop.profile?.shop_name }}</span>
      <span class="flex items-center gap-1.5 text-xs" :class="shop.profile?.is_open ? 'text-[#d5dde5]' : 'text-line'">
        <span class="h-2 w-2 rounded-full" :class="shop.profile?.is_open ? 'bg-forest-2' : 'bg-line-2'" />
        {{ shop.profile?.is_open ? "Open" : "Paused" }}
      </span>
    </header>

    <!-- Drawer backdrop -->
    <Transition name="fade">
      <div v-if="drawer" class="fixed inset-0 z-40 bg-black/50 lg:hidden" @click="drawer = false" />
    </Transition>

    <!-- Sidebar -->
    <aside
      class="rail fixed inset-y-0 left-0 z-50 flex w-64 flex-col bg-side text-side-ink transition-[transform,visibility] duration-200 lg:translate-x-0"
      :class="drawer ? 'translate-x-0' : '-translate-x-full max-lg:invisible'"
    >
      <div class="flex items-center justify-between px-5 pb-4 pt-5">
        <Logo light />
        <button class="rounded-md p-1.5 text-side-ink/75 hover:bg-white/10 lg:hidden" aria-label="Close menu" @click="drawer = false">
          <X class="h-4 w-4" />
        </button>
      </div>

      <!-- Collapsed: just the open / paused dot. Expanded: the full shop panel. -->
      <span class="rail-only mx-auto mb-1 h-3 w-3 rounded-full" :class="shop.profile?.is_open ? 'bg-forest-2' : 'bg-line-2'" :title="shop.profile?.is_open ? 'Accepting orders' : 'Orders paused'" aria-hidden="true" />
      <div class="rail-fold mx-3 min-w-[13.5rem] rounded-lg border border-side-line bg-side-panel p-3">
        <p class="truncate text-sm font-semibold">{{ shop.profile?.shop_name }}</p>
        <p class="truncate text-xs text-side-ink/75">{{ shop.profile?.cuisine || "Shop" }} · {{ shop.profile?.fixed_hours === false ? "No fixed hours" : `${shop.profile?.opens_at}–${shop.profile?.closes_at}` }}</p>
        <button
          class="mt-3 flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm font-semibold transition"
          :class="shop.profile?.is_open ? 'bg-forest-2 text-white hover:bg-forest' : 'bg-side-line text-side-ink hover:bg-white/10'"
          :disabled="toggling || !shop.can('profile.manage')"
          @click="toggleOpen"
        >
          <span class="flex items-center gap-2">
            <span class="h-2 w-2 rounded-full" :class="shop.profile?.is_open ? 'bg-forest-2' : 'bg-line-2'" />
            {{ shop.profile?.is_open ? "Accepting orders" : "Orders paused" }}
          </span>
          <span class="relative h-5 w-9 rounded-full" :class="shop.profile?.is_open ? 'bg-forest-2' : 'bg-[#777777]'">
            <span class="absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all" :class="shop.profile?.is_open ? 'left-[18px]' : 'left-0.5'" />
          </span>
        </button>
      </div>

      <nav class="mt-5 flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden px-3">
        <p class="rail-label px-3 pb-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-side-ink/70">{{ shop.isStaff ? "Team workspace" : "Workspace" }}</p>
        <RouterLink
          v-for="item in nav"
          :key="item.to"
          :to="item.to"
          class="relative flex items-center gap-3 rounded-md px-4 py-2.5 text-sm transition"
          :class="isActive(item) ? 'bg-side-ink text-side font-semibold' : 'text-side-ink/75 hover:bg-white/5 hover:text-side-ink'"
        >
          <component :is="item.icon" class="h-4 w-4 shrink-0" aria-hidden="true" />
          <span class="rail-label flex-1">{{ item.label }}</span>
          <span
            v-if="item.badge"
            class="rail-badge num min-w-[1.4rem] rounded px-1.5 text-center text-xs font-bold leading-5"
            :class="item.hot ? 'bg-chili text-white' : isActive(item) ? 'bg-side text-side-ink' : 'bg-white/15 text-side-ink'"
          >{{ item.badge }}</span>
        </RouterLink>
      </nav>

      <div class="border-t border-side-line p-3">
        <label class="flex cursor-pointer items-center gap-3 rounded-md px-4 py-2 text-sm text-side-ink/85 hover:bg-white/5">
          <Volume2 class="h-4 w-4 shrink-0" aria-hidden="true" />
          <span class="rail-label flex-1">Sound for new orders</span>
          <input v-model="sound" type="checkbox" class="rail-label h-4 w-4 accent-[#6D8196]" />
        </label>
        <ThemeToggle rail class="rounded-md !px-4 text-side-ink/85 hover:bg-white/5" />
        <a
          v-if="shop.profile && !shop.isStaff"
          :href="`/shops/${shop.profile.id}?preview=1`"
          target="_blank"
          rel="noopener"
          class="flex items-center gap-3 rounded-md px-4 py-2 text-sm text-side-ink/75 hover:bg-white/5 hover:text-side-ink"
        >
          <ExternalLink class="h-4 w-4 shrink-0" aria-hidden="true" /> <span class="rail-label">View my shop</span>
        </a>
        <button class="mt-2 flex w-full items-center gap-3 rounded-md px-4 py-2 text-left text-sm text-side-ink/80 hover:bg-white/5 hover:text-side-ink" title="Sign out" @click="logout">
          <LogOut class="h-4 w-4 shrink-0" aria-hidden="true" /> <span class="rail-label">Sign out</span>
        </button>
      </div>
    </aside>

    <!-- Content -->
    <div class="rail-offset">
      <div class="mx-auto max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:px-8 lg:pt-8">
        <div v-if="shop.business?.demo" class="mb-4 rounded-lg border border-warn bg-warn-soft px-4 py-3 text-sm text-warn" role="note">
          <strong>This is an IsokoHub demo shop.</strong>
          <template v-if="shop.business.demo.editsEnabled"> Changes are switched on for a demonstration. Sign-in details, invitations and the shop's name, phone and location stay locked.</template>
          <template v-else> It's read-only: you can look around, but changes are switched off.</template>
          Customers' personal details are never shown here.
        </div>
        <div v-if="shop.isStaff" class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-card px-4 py-3 text-sm">
          <span>You're working in <strong>{{ shop.profile?.shop_name }}</strong> as a team member.</span>
          <button class="btn btn-ghost btn-sm" @click="leaveBusiness">Leave workspace</button>
        </div>
        <div v-else-if="application && !application.visible" class="mb-4 rounded-lg border px-4 py-3 text-sm" :class="application.status === 'REJECTED' || application.business_suspended ? 'border-danger/40 bg-danger-soft' : 'border-line bg-paper-2'">
          <template v-if="application.business_suspended">
            <strong>Your business is suspended.</strong> Customers can't see your shop. <span v-if="application.suspended_reason">Reason: {{ application.suspended_reason }}</span> Contact <RouterLink to="/vendor/support" class="hover:underline">support</RouterLink>.
          </template>
          <template v-else-if="application.status === 'PENDING'">
            <strong>Your business is waiting for IsokoHub's approval.</strong> You can set up your shop now; customers will see it once it's approved.
          </template>
          <template v-else-if="application.status === 'REJECTED'">
            <strong>Your application wasn't approved.</strong> <span v-if="application.rejection_reason">Reason: {{ application.rejection_reason }}</span>
            Fix the details in Shop settings, then
            <button class="btn btn-primary btn-sm ml-1" :disabled="resubmitting" @click="resubmit">ask for a new review</button>
          </template>
        </div>
        <div class="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p class="eyebrow">{{ shop.profile?.shop_name }}</p>
            <h1 class="display mt-1 text-3xl font-semibold">{{ route.meta.title }}</h1>
          </div>
          <div id="vendor-actions" class="flex flex-wrap items-center gap-2" />
        </div>
        <RouterView />
      </div>
    </div>
  </div>
</template>
