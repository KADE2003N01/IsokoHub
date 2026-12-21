<script setup>
// DESIGN PREVIEW ONLY: entry page listing every screen of the Vendor Workspace exploration.
import { onMounted, onBeforeUnmount } from "vue";
import Logo from "../../components/ui/Logo.vue";
import { LayoutDashboard, ReceiptText, Package, Star, BadgePercent, Settings, Users, LifeBuoy, UserRound, Layers, Eye } from "lucide-vue-next";
import "../preview.css";

onMounted(() => document.documentElement.classList.add("pv-active"));
onBeforeUnmount(() => document.documentElement.classList.remove("pv-active"));

const b = "/design-preview/vendor";
const screens = [
  { to: b, label: "Today (Overview)", icon: LayoutDashboard, text: "Needs attention, four defined money figures, live queue, focusable chart." },
  { to: `${b}/orders`, label: "Orders", icon: ReceiptText, text: "Board with filters, order drawer, cancel and cash dialogs, history with pagination." },
  { to: `${b}/items`, label: "Items", icon: Package, text: "Filters, sort, bulk actions, item editor with Details, Photos, Stock and Visibility." },
  { to: `${b}/reviews`, label: "Reviews", icon: Star, text: "Rating breakdown, filters, public replies, hidden reviews marked." },
  { to: `${b}/promotions`, label: "Promotions", icon: BadgePercent, text: "Discount codes with live preview, shop announcement." },
  { to: `${b}/settings`, label: "Shop settings", icon: Settings, text: "Profile, photos and slideshow, weekly hours, private shop preview." },
  { to: `${b}/settings?tab=preview`, label: "Private shop preview", icon: Eye, text: "What a pending shop's owner sees before approval (B-33)." },
  { to: `${b}/team`, label: "Team", icon: Users, text: "Members, invitations, presets and permission descriptions." },
  { to: `${b}/support`, label: "Support", icon: LifeBuoy, text: "Case list and conversation; on phones the conversation is its own screen." },
  { to: `${b}/account`, label: "My account", icon: UserRound, text: "Profile, sign-in and two-step sign-in, notification preferences." },
  { to: `${b}/states`, label: "Dialogs & states", icon: Layers, text: "Confirmations, notices, loading, empty and error states, status tags." },
];
</script>

<template>
  <div class="min-h-screen bg-[#F6F7F4]">
    <header class="bg-[#193B50] text-white">
      <div class="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <Logo light />
        <p class="mt-6 inline-block rounded bg-[#F4A340] px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-[#193B50]">Design preview</p>
        <h1 class="display mt-2 text-3xl font-extrabold sm:text-4xl">Vendor Workspace: visual exploration</h1>
        <p class="mt-2 max-w-2xl text-white/85">Real Vue screens inside the IsokoHub app, filled with clearly invented sample data. Nothing is saved and nothing is sent to IsokoHub. Use the bar at the top of each screen to switch business type, view as owner or staff, and show empty, loading or error states.</p>
      </div>
    </header>
    <main class="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="s in screens" :key="s.to">
          <RouterLink :to="s.to" class="flex h-full gap-3 rounded-2xl border border-line bg-white p-4 transition hover:border-[#159B83] hover:shadow-md">
            <span class="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E4EDF3] text-[#193B50]"><component :is="s.icon" class="h-5 w-5" aria-hidden="true" /></span>
            <span><span class="block font-bold text-[#193B50]">{{ s.label }}</span><span class="mt-0.5 block text-sm text-ink-2">{{ s.text }}</span></span>
          </RouterLink>
        </li>
      </ul>
      <section class="mt-8 rounded-2xl border border-line bg-white p-5 text-sm text-ink-2">
        <h2 class="font-bold text-[#193B50]">Sizes to try</h2>
        <p class="mt-1">Desktop 1440 and 1280 px (menu expanded), 1024–1279 px (icon rail with the open/paused word), tablet 768 px (menu drawer), phones 390 and 360 px (bottom navigation, one board column at a time, full-screen editors).</p>
        <p class="mt-2">Sample businesses: a hardware store (products), a beauty studio (services, waiting for approval) and a bakery (food). They are not IsokoHub demo shops and no demo account is used.</p>
      </section>
    </main>
  </div>
</template>
