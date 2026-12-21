<script setup>
// DESIGN PREVIEW ONLY: the proposed Vendor Workspace layout (plan 3.1, 3.2, 4.1).
// Not the real VendorLayout: no API calls, no stores, no sign-in. Sample data only.
import { ref, computed, watch, onMounted, onBeforeUnmount } from "vue";
import { useRoute } from "vue-router";
import {
  Menu as MenuIcon, X, Bell, ExternalLink, LogOut, Volume2, LayoutDashboard, ReceiptText, Package, BadgePercent, Star,
  Settings, BarChart3, Users, History, LifeBuoy, UserRound, MoreHorizontal, Pause, Circle, SlidersHorizontal, ChevronDown,
  AlertTriangle, ShieldAlert, Megaphone, Repeat, PanelLeftClose, PanelLeftOpen,
} from "lucide-vue-next";
import Logo from "../components/ui/Logo.vue";
import PvSwitch from "./ui/PvSwitch.vue";
import { pv, biz, can, isOwner, resetPreview, done } from "./store.js";
import { confirmDialog } from "../composables/useConfirm.js";
import "./preview.css";

const route = useRoute();
const base = "/design-preview/vendor";
const drawer = ref(false);
const bell = ref(false);
const controls = ref(false);
const collapsed = ref(false);
const sound = ref(true);
const ribbon = ref(null);
const ribbonH = ref(30);
let ro;
onMounted(() => {
  ro = new ResizeObserver(() => (ribbonH.value = ribbon.value?.offsetHeight || 30));
  ribbon.value && ro.observe(ribbon.value);
});
onBeforeUnmount(() => ro?.disconnect());
const width = ref(window.innerWidth);
const onResize = () => (width.value = window.innerWidth);
window.addEventListener("resize", onResize);
onBeforeUnmount(() => window.removeEventListener("resize", onResize));
// Icons-only rail from 1024 px when collapsed, and always between 1024 and 1279 px.
const rail = computed(() => width.value >= 1024 && (collapsed.value || width.value < 1280));

// The preview keeps the light theme so the brand colours are judged as designed.
let hadDark = false;
onMounted(() => {
  hadDark = document.documentElement.classList.contains("dark");
  document.documentElement.classList.remove("dark");
  document.documentElement.classList.add("pv-active");
});
onBeforeUnmount(() => {
  document.documentElement.classList.remove("pv-active");
  if (hadDark) document.documentElement.classList.add("dark");
});

watch(() => route.fullPath, () => {
  drawer.value = false;
  bell.value = false;
});

const newOrders = computed(() => biz.value.orders.filter((o) => o.status === "NEW").length);
const unreplied = computed(() => biz.value.reviews.filter((r) => !r.reply && !r.hidden).length);
const unread = computed(() => biz.value.notifications.filter((n) => n.unread).length);
const active = computed(() => biz.value.orders.filter((o) => ["ACCEPTED", "PREPARING", "READY"].includes(o.status)).length);

const groups = computed(() =>
  [
    { label: "Today", items: [
      { to: base, label: "Today", icon: LayoutDashboard, exact: true, show: can("stats.view") },
      { to: `${base}/orders`, label: "Orders", icon: ReceiptText, badge: newOrders.value, hot: true, show: can("orders.view", "orders.manage") },
    ] },
    { label: "Catalogue", items: [
      { to: `${base}/items`, label: "Items", icon: Package, show: can("menu.manage", "orders.manage") },
      { to: `${base}/promotions`, label: "Promotions", icon: BadgePercent, show: can("promos.manage") },
    ] },
    { label: "Shop", items: [
      { to: `${base}/reviews`, label: "Reviews", icon: Star, badge: unreplied.value, show: can("reviews.reply") },
      { to: `${base}/settings`, label: "Shop settings", icon: Settings, show: can("profile.manage") },
    ] },
    { label: "Business", items: [
      { label: "Reports", icon: BarChart3, planned: "Phase 2", show: can("stats.view") },
      { to: `${base}/team`, label: "Team", icon: Users, show: isOwner.value },
      { label: "Activity", icon: History, planned: "Phase 2", show: isOwner.value },
    ] },
    { label: "Help", items: [
      { to: `${base}/support`, label: "Support", icon: LifeBuoy, show: true },
      { to: `${base}/account`, label: "My account", icon: UserRound, show: true },
    ] },
  ]
    .map((g) => ({ ...g, items: g.items.filter((i) => i.show) }))
    .filter((g) => g.items.length),
);

const phoneTabs = computed(() =>
  [
    { to: base, label: "Today", icon: LayoutDashboard, exact: true, show: can("stats.view") },
    { to: `${base}/orders`, label: "Orders", icon: ReceiptText, badge: newOrders.value, show: can("orders.view", "orders.manage") },
    { to: `${base}/items`, label: "Items", icon: Package, show: can("menu.manage", "orders.manage") },
    { to: `${base}/support`, label: "Support", icon: LifeBuoy, show: true },
  ].filter((t) => t.show),
);

function isActive(item) {
  return item.exact ? route.path === item.to : route.path.startsWith(item.to);
}

const isOpen = computed({
  get: () => pv.open[pv.key],
  set: (v) => setOpen(v),
});
async function setOpen(v) {
  if (!v && active.value > 0) {
    const ok = await confirmDialog({
      title: "Pause new orders?",
      body: `${active.value} orders are still in progress. They stay on your board and you can finish them. Customers can still browse your shop but can't place new orders.`,
      confirmLabel: "Pause new orders",
      cancelLabel: "Keep accepting",
    });
    if (!ok) return;
  }
  pv.open[pv.key] = v;
  done(v ? "You're accepting orders" : "New orders paused");
}
const canToggle = computed(() => can("profile.manage"));

// Banner queue (plan 3.2): at most two shown, the rest behind "More notices".
const banners = computed(() => {
  const b = biz.value;
  const out = [];
  if (pv.banners.suspended) out.push({ key: "suspended", tone: "danger", icon: ShieldAlert, title: "IsokoHub has suspended this business.", text: isOwner.value ? "Customers can't see your shop. Reason: documents need to be renewed. Contact Support to resolve it." : "You can view information and finish existing orders. Other changes are switched off." });
  if (pv.banners.twoFactor) out.push({ key: "2fa", tone: "warn", icon: ShieldAlert, title: "Two-step sign-in is required for business accounts.", text: "6 days left to set it up.", action: "Set up now", to: `${base}/account` });
  if (pv.banners.ordering) out.push({ key: "ordering", tone: "warn", icon: Megaphone, title: "IsokoHub has paused ordering across the marketplace.", text: "Customers can browse but can't place orders. Your shop setting is unchanged." });
  if (b.approval === "pending" && isOwner.value) out.push({ key: "pending", tone: "info", icon: AlertTriangle, title: "Your business is waiting for IsokoHub's approval.", text: "Set up your shop now. Customers will see it once it's approved.", action: "Open private preview", to: `${base}/settings?tab=preview` });
  if (!isOwner.value) out.push({ key: "staff", tone: "plain", icon: Repeat, title: `You're working in ${b.short} as a team member.`, text: "", action: "Switch business" });
  return out;
});
const showAllBanners = ref(false);
const bannerTones = {
  danger: "border-danger/40 bg-danger-soft text-ink",
  warn: "border-warn/40 bg-warn-soft text-ink",
  info: "border-[#193B50]/20 bg-[#E4EDF3] text-ink",
  plain: "border-line bg-card text-ink",
};

function markAllRead() {
  biz.value.notifications.forEach((n) => (n.unread = false));
}
const noteTarget = (n) => ({ orders: `${base}/orders`, support: `${base}/support`, items: `${base}/items` })[n.to] || base;

</script>

<template>
  <div class="pv min-h-screen bg-[#F6F7F4] text-ink" :style="{ '--pv-top': `${ribbonH}px` }">
    <!-- Preview ribbon: always visible so the sample data can't be mistaken for a real shop. -->
    <div ref="ribbon" class="sticky top-0 z-[45] bg-[#0b1d28] text-white">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-xs sm:px-4">
        <span class="rounded bg-[#F4A340] px-1.5 py-0.5 font-bold uppercase tracking-wider text-[#193B50]">Design preview</span>
        <span class="hidden text-white/85 2xl:inline">Sample data · nothing is saved · not connected to IsokoHub</span>
        <span class="text-white/85 2xl:hidden">Sample data · nothing saved</span>
        <button class="ml-auto inline-flex min-h-9 items-center gap-1 rounded px-2 font-semibold text-white hover:bg-white/10 xl:hidden" :aria-expanded="controls" @click="controls = !controls">
          <SlidersHorizontal class="h-3.5 w-3.5" /> Preview controls <ChevronDown class="h-3.5 w-3.5 transition" :class="controls && 'rotate-180'" />
        </button>
        <div class="w-full flex-wrap items-center gap-2 pb-1 xl:ml-auto xl:flex xl:w-auto xl:pb-0" :class="controls ? 'flex' : 'hidden'">
          <label class="inline-flex items-center gap-1.5">Business
            <select v-model="pv.key" class="rounded border border-white/25 bg-[#193B50] px-1.5 py-1 text-white">
              <option value="hardware">Hardware store</option>
              <option value="beauty">Beauty studio (pending)</option>
              <option value="bakery">Bakery (food)</option>
            </select>
          </label>
          <label class="inline-flex items-center gap-1.5">View as
            <select v-model="pv.role" class="rounded border border-white/25 bg-[#193B50] px-1.5 py-1 text-white">
              <option value="owner">Owner</option>
              <option value="staff-manage">Staff: handles orders</option>
              <option value="staff-view">Staff: sees orders only</option>
            </select>
          </label>
          <label class="inline-flex items-center gap-1.5">Page state
            <select v-model="pv.state" class="rounded border border-white/25 bg-[#193B50] px-1.5 py-1 text-white">
              <option value="ready">Populated</option>
              <option value="empty">Empty</option>
              <option value="loading">Loading</option>
              <option value="error">Error</option>
            </select>
          </label>
          <RouterLink :to="`${base}/states`" class="rounded px-2 py-1 font-semibold underline-offset-2 hover:underline">Dialogs &amp; states</RouterLink>
          <RouterLink to="/design-preview" class="rounded px-2 py-1 font-semibold underline-offset-2 hover:underline">Screen index</RouterLink>
          <button class="rounded px-2 py-1 font-semibold hover:bg-white/10" @click="resetPreview(); done('Sample data reset')">Reset data</button>
        </div>
      </div>
    </div>

    <!-- Phone and tablet top bar -->
    <header class="sticky top-[var(--pv-top)] z-30 flex h-14 items-center gap-2 border-b border-white/10 bg-[#193B50] px-2 text-white lg:hidden">
      <button class="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-white/10" aria-label="Open menu" @click="drawer = true">
        <MenuIcon class="h-5 w-5" />
      </button>
      <span class="min-w-0 flex-1 truncate text-sm font-bold">{{ biz.short }}</span>
      <button
        class="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs font-bold"
        :class="isOpen ? 'bg-[#159B83] text-white' : 'bg-white/15 text-white'"
        role="switch"
        :aria-checked="isOpen"
        aria-label="Accepting orders"
        :disabled="!canToggle"
        @click="isOpen = !isOpen"
      >
        <Circle v-if="isOpen" class="h-2.5 w-2.5 fill-current" aria-hidden="true" />
        <Pause v-else class="h-3 w-3" aria-hidden="true" />
        {{ isOpen ? "Open" : "Paused" }}
      </button>
      <button class="relative inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-white/10" :aria-label="`Notifications, ${unread} unread`" @click="bell = !bell">
        <Bell class="h-5 w-5" />
        <span v-if="unread" class="num absolute right-1.5 top-1.5 min-w-[1.1rem] rounded-full bg-[#F4A340] px-1 text-center text-[0.65rem] font-bold leading-[1.1rem] text-[#193B50]">{{ unread }}</span>
      </button>
    </header>

    <Transition name="fade">
      <div v-if="drawer" class="fixed inset-0 z-40 bg-black/50 lg:hidden" @click="drawer = false" />
    </Transition>

    <!-- Sidebar: drawer below 1024 px; collapsible rail from 1024 px; expanded by default from 1280 px. -->
    <aside
      class="fixed bottom-0 left-0 top-[var(--pv-top)] z-50 flex flex-col bg-[#193B50] text-white transition-[transform,width] duration-200 lg:translate-x-0"
      :class="[drawer ? 'translate-x-0' : '-translate-x-full max-lg:invisible', rail ? 'is-rail w-[5.5rem]' : 'w-72 lg:w-64']"
      aria-label="Workspace navigation"
    >
      <div class="flex items-center justify-between px-5 pb-3 pt-4" :class="rail && 'justify-center !px-0'">
        <Logo light :compact="false" class="pv-logo" />
        <button class="inline-flex h-11 w-11 items-center justify-center rounded-full text-white/80 hover:bg-white/10 lg:hidden" aria-label="Close menu" @click="drawer = false">
          <X class="h-5 w-5" />
        </button>
      </div>

      <!-- Shop card. Collapsed rail: the status is a shape + a word, never a colour-only dot (B-07). -->
      <div class="pv-rail-only mx-auto mb-2 flex-col items-center gap-1 text-[0.65rem] font-bold uppercase tracking-wide" :title="isOpen ? 'Accepting orders' : 'New orders paused'">
        <span class="inline-flex h-7 w-7 items-center justify-center rounded-full" :class="isOpen ? 'bg-[#159B83]' : 'bg-white/15'">
          <Circle v-if="isOpen" class="h-2.5 w-2.5 fill-white text-white" aria-hidden="true" />
          <Pause v-else class="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <span>{{ isOpen ? "Open" : "Paused" }}</span>
      </div>
      <div class="pv-rail-fold mx-3 rounded-xl border border-white/15 bg-white/[0.06] px-3 py-2">
        <p class="truncate text-sm font-bold">{{ biz.short }}</p>
        <p class="truncate text-xs text-white/75">{{ biz.kind }}</p>
      </div>

      <nav class="mt-3 flex-1 overflow-y-auto px-3 pb-3">
        <div v-for="g in groups" :key="g.label" class="mb-2">
          <p class="pv-rail-label px-3 pb-1 text-[0.66rem] font-bold uppercase tracking-[0.1em] text-white/65">{{ g.label }}</p>
          <template v-for="item in g.items" :key="item.label">
            <span v-if="item.planned" class="flex min-h-9 items-center gap-3 rounded-lg px-3 text-sm text-white/55 [@media(pointer:coarse)]:min-h-11" :title="`${item.label}: planned for ${item.planned}`">
              <component :is="item.icon" class="h-[1.1rem] w-[1.1rem] shrink-0" aria-hidden="true" />
              <span class="pv-rail-label flex-1">{{ item.label }}</span>
              <span class="pv-rail-label rounded border border-dashed border-white/35 px-1.5 text-[0.62rem] font-semibold">{{ item.planned }}</span>
            </span>
            <RouterLink
              v-else
              :to="item.to"
              class="relative flex min-h-9 items-center gap-3 rounded-lg px-3 text-sm transition [@media(pointer:coarse)]:min-h-11"
              :class="isActive(item) ? 'bg-white font-bold text-[#193B50]' : 'text-white/85 hover:bg-white/10 hover:text-white'"
              :aria-current="isActive(item) ? 'page' : undefined"
              :title="item.label"
            >
              <span v-if="isActive(item)" class="absolute inset-y-2 left-0 w-1 rounded-r bg-[#159B83]" aria-hidden="true" />
              <component :is="item.icon" class="h-[1.1rem] w-[1.1rem] shrink-0" aria-hidden="true" />
              <span class="pv-rail-label flex-1">{{ item.label }}</span>
              <span
                v-if="item.badge"
                class="num pv-badge min-w-[1.4rem] rounded-full px-1.5 text-center text-xs font-bold leading-5"
                :class="item.hot ? 'bg-[#F4A340] text-[#193B50]' : isActive(item) ? 'bg-[#193B50] text-white' : 'bg-white/20 text-white'"
              >{{ item.badge }}<span class="sr-only"> new</span></span>
            </RouterLink>
          </template>
        </div>
      </nav>

      <div class="flex items-center gap-1 border-t border-white/15 p-2 text-sm" :class="rail && 'flex-col'">
        <button class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/85 hover:bg-white/10" :aria-pressed="sound" :aria-label="sound ? 'Sound for new orders: on' : 'Sound for new orders: off'" :title="sound ? 'Sound for new orders: on' : 'Sound for new orders: off'" @click="sound = !sound">
          <Volume2 class="h-[1.1rem] w-[1.1rem]" :class="!sound && 'opacity-40'" aria-hidden="true" />
        </button>
        <button class="hidden h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/85 hover:bg-white/10 lg:inline-flex" :aria-label="collapsed ? 'Expand the menu' : 'Collapse the menu'" :title="collapsed ? 'Expand the menu' : 'Collapse the menu'" @click="collapsed = !collapsed">
          <PanelLeftOpen v-if="rail" class="h-[1.1rem] w-[1.1rem]" aria-hidden="true" />
          <PanelLeftClose v-else class="h-[1.1rem] w-[1.1rem]" aria-hidden="true" />
        </button>
        <button class="flex min-h-11 flex-1 items-center gap-2 rounded-lg px-3 text-white/85 hover:bg-white/10" title="Sign out" @click="done('Signed out')">
          <LogOut class="h-[1.1rem] w-[1.1rem] shrink-0" aria-hidden="true" /> <span class="pv-rail-label">Sign out</span>
        </button>
      </div>
    </aside>

    <!-- Content -->
    <div class="pv-content pb-24 lg:pb-12" :class="rail ? 'lg:pl-[5.5rem]' : 'lg:pl-64'">
      <!-- Desktop header: shop, Open/Paused, bell, preview (plan 4.1) -->
      <div class="sticky top-[var(--pv-top)] z-20 hidden h-16 items-center gap-4 border-b border-line bg-white/95 px-6 backdrop-blur lg:flex xl:px-8">
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-bold text-[#193B50]">{{ biz.name }}</p>
          <p class="truncate text-xs text-muted">{{ biz.location }} · {{ biz.hours }}</p>
        </div>
        <div class="flex items-center gap-2 rounded-full border px-3 py-0.5" :class="isOpen ? 'border-[#159B83]/50 bg-[#DDF3EE]' : 'border-line-2 bg-[#F1F1EC]'">
          <component :is="isOpen ? Circle : Pause" class="h-3 w-3" :class="isOpen ? 'fill-[#0E7A67] text-[#0E7A67]' : 'text-ink-2'" aria-hidden="true" />
          <span class="text-sm font-bold" :class="isOpen ? 'text-[#0B5D4F]' : 'text-ink-2'">{{ isOpen ? "Accepting orders" : "New orders paused" }}</span>
          <PvSwitch v-model="isOpen" label="Accepting orders" hide-text :disabled="!canToggle" />
        </div>
        <div class="relative">
          <button class="relative inline-flex h-11 w-11 items-center justify-center rounded-full border border-line hover:bg-paper-2" :aria-label="`Notifications, ${unread} unread`" :aria-expanded="bell" @click="bell = !bell">
            <Bell class="h-5 w-5 text-[#193B50]" />
            <span v-if="unread" class="num absolute -right-0.5 -top-0.5 min-w-[1.2rem] rounded-full bg-[#F4A340] px-1 text-center text-[0.68rem] font-bold leading-[1.2rem] text-[#193B50]">{{ unread }}</span>
          </button>
        </div>
        <RouterLink v-if="isOwner" :to="`${base}/settings?tab=preview`" class="btn btn-outline btn-sm"><ExternalLink class="h-4 w-4" /> Preview my shop</RouterLink>
      </div>

      <!-- Notification panel (shared by phone and desktop) -->
      <Transition name="fade">
        <div v-if="bell" class="fixed inset-x-2 top-[calc(var(--pv-top)+3.75rem)] z-[46] max-h-[70vh] overflow-y-auto rounded-2xl border border-line bg-card shadow-2xl sm:left-auto sm:right-4 sm:w-96 lg:top-[calc(var(--pv-top)+4.25rem)]" role="dialog" aria-label="Notifications">
          <div class="flex items-center justify-between border-b border-line px-4 py-3">
            <p class="font-bold text-[#193B50]">Notifications</p>
            <div class="flex items-center gap-1">
              <button class="btn btn-ghost btn-sm" @click="markAllRead">Mark all read</button>
              <button class="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-paper-2" aria-label="Close notifications" @click="bell = false"><X class="h-4 w-4" /></button>
            </div>
          </div>
          <ul>
            <li v-for="n in biz.notifications" :key="n.id">
              <RouterLink :to="noteTarget(n)" class="flex gap-3 border-b border-line px-4 py-3 hover:bg-paper-2" @click="n.unread = false">
                <span class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" :class="n.unread ? 'bg-[#F4A340]' : 'bg-transparent'" aria-hidden="true" />
                <span class="min-w-0 flex-1">
                  <span class="block text-sm" :class="n.unread ? 'font-bold' : 'font-medium'">{{ n.text }}<span v-if="n.unread" class="sr-only"> (unread)</span></span>
                  <span class="block truncate text-xs text-muted">{{ n.sub }}</span>
                </span>
                <span class="shrink-0 text-xs text-muted">{{ n.at }}</span>
              </RouterLink>
            </li>
          </ul>
          <p class="px-4 py-3 text-xs text-muted">Shown only to people who can open what each notification is about (O-3). The in-app list arrives in Phase 4.</p>
        </div>
      </Transition>

      <main class="mx-auto max-w-7xl px-4 pt-5 sm:px-6 lg:pt-6 xl:px-8">
        <!-- Banner queue -->
        <div v-if="banners.length" class="mb-4 space-y-2">
          <div
            v-for="b in showAllBanners ? banners : banners.slice(0, 2)"
            :key="b.key"
            class="flex flex-wrap items-start gap-3 rounded-xl border px-4 py-3 text-sm"
            :class="bannerTones[b.tone]"
            role="status"
          >
            <component :is="b.icon" class="mt-0.5 h-4 w-4 shrink-0 text-[#193B50]" aria-hidden="true" />
            <p class="min-w-0 flex-1"><strong>{{ b.title }}</strong> {{ b.text }}</p>
            <RouterLink v-if="b.to" :to="b.to" class="btn btn-outline btn-sm">{{ b.action }}</RouterLink>
            <button v-else-if="b.action" class="btn btn-outline btn-sm" @click="done('Switched business')">{{ b.action }}</button>
          </div>
          <button v-if="banners.length > 2" class="text-sm font-semibold text-[#0E7A67] hover:underline" @click="showAllBanners = !showAllBanners">
            {{ showAllBanners ? "Show fewer notices" : `More notices (${banners.length - 2})` }}
          </button>
        </div>

        <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div class="min-w-0">
            <p class="eyebrow">{{ route.meta.eyebrow || biz.short }}</p>
            <h1 class="display mt-0.5 text-2xl font-extrabold tracking-tight text-[#193B50] sm:text-3xl">{{ route.meta.title }}</h1>
            <p v-if="route.meta.lede" class="mt-1 max-w-2xl text-sm text-ink-2">{{ route.meta.lede }}</p>
          </div>
          <div id="pv-actions" class="flex flex-wrap items-center gap-2" />
        </div>

        <RouterView v-slot="{ Component }">
          <component :is="Component" :key="pv.key" />
        </RouterView>
      </main>
    </div>

    <!-- Phone bottom navigation -->
    <nav class="fixed inset-x-0 bottom-0 z-30 grid border-t border-line bg-white pb-[env(safe-area-inset-bottom)] sm:hidden" :style="{ gridTemplateColumns: `repeat(${phoneTabs.length + 1}, minmax(0, 1fr))` }" aria-label="Main">
      <RouterLink
        v-for="t in phoneTabs"
        :key="t.to"
        :to="t.to"
        class="relative flex min-h-[3.5rem] flex-col items-center justify-center gap-0.5 text-[0.7rem] font-semibold"
        :class="isActive(t) ? 'text-[#193B50]' : 'text-muted'"
        :aria-current="isActive(t) ? 'page' : undefined"
      >
        <span v-if="isActive(t)" class="absolute inset-x-5 top-0 h-[3px] rounded-b bg-[#159B83]" aria-hidden="true" />
        <component :is="t.icon" class="h-5 w-5" aria-hidden="true" />
        {{ t.label }}
        <span v-if="t.badge" class="num absolute right-[22%] top-1.5 min-w-[1.1rem] rounded-full bg-[#F4A340] px-1 text-center text-[0.62rem] font-bold leading-[1.1rem] text-[#193B50]">{{ t.badge }}</span>
      </RouterLink>
      <button class="flex min-h-[3.5rem] flex-col items-center justify-center gap-0.5 text-[0.7rem] font-semibold text-muted" @click="drawer = true">
        <MoreHorizontal class="h-5 w-5" aria-hidden="true" /> More
      </button>
    </nav>
  </div>
</template>

<style scoped>
/* Icons-only rail: the open/paused state stays visible as a shape + a word, never a
   colour-only dot (B-07). */
.pv-rail-only { display: none; }
.is-rail .pv-rail-label,
.is-rail .pv-rail-fold,
.is-rail :deep(.logo-text) { display: none; }
.is-rail .pv-rail-only { display: flex; }
.is-rail nav a,
.is-rail nav span,
.is-rail label,
.is-rail button { justify-content: center; }
.is-rail .pv-badge { position: absolute; right: 0.15rem; top: 0.2rem; min-width: 1.1rem; font-size: 0.62rem; line-height: 1.1rem; }
</style>
