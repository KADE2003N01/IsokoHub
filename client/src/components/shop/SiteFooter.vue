<script setup>
// Footer of the public marketplace (ShopLayout).
// Brand: the existing <Logo light /> (the established version for dark backgrounds)
// on the brand navy #193B50 with the brand orange/amber #F4A340 accent, both from
// src/assets/brand/BRAND.md. It stays navy in light and dark mode.
//
// Honesty rules:
// - An item with `to` is a link to a page that exists.
// - An item without `to` is a planned page: shown as greyed text marked "Soon",
//   never as a link. Give it a `to` once the page exists.
// - No newsletter form or social icons until a backend / official accounts exist.
// - Categories are the marketplace sectors (lib/marketplace.js), busiest first, using the
//   live business list; each links to /shops filtered to that sector.
import { computed, onMounted } from "vue";
import { RouterLink } from "vue-router";
import { useMarketplace } from "../../composables/useMarketplace.js";
import { useAuthStore } from "../../stores/auth.js";
import Logo from "../ui/Logo.vue";

const auth = useAuthStore();
const year = new Date().getFullYear();

const market = useMarketplace();
onMounted(() => market.load()); // failures leave the fixed sector order; "All categories" still works

const soon = (label) => ({ label });

const sections = computed(() => {
  const explore = {
    title: "Explore marketplace",
    items: [
      { label: "Explore shops", to: { name: "shops" } },
      { label: "Browse categories", to: { name: "categories" } },
      { label: "New shops", to: { name: "shops", query: { sort: "new" } } },
      { label: "Shop all products", to: { name: "products" } },
      { label: "Most ordered", to: { name: "products", query: { sort: "popular" } } },
      soon("Special offers"),
    ],
  };
  const byCategory = {
    title: "Shop by category",
    items: [
      ...market.sectorsByCount.value.slice(0, 5).map((s) => ({ label: s.label, to: { name: "shops", query: { sector: s.key } } })),
      { label: "All categories", to: { name: "categories" } },
    ],
  };
  // "Become a vendor" is the brand button, so it isn't repeated in this list.
  // The "#sell" pitch on the home page is only rendered for visitors.
  const sell = {
    title: "Sell on IsokoHub",
    items: auth.isVendor
      ? [
          { label: "Vendor dashboard", to: { name: "vendor-home" } },
          { label: "Incoming orders", to: { name: "vendor-orders" } },
          { label: "Manage your items", to: { name: "vendor-menu" } },
          soon("Vendor guidelines"),
          soon("Vendor support"),
        ]
      : [
          ...(auth.isAuthenticated
            ? []
            : [
                { label: "Vendor sign in", to: { name: "login", query: { redirect: "/vendor" } } },
                { label: "Vendor benefits", to: { path: "/", hash: "#sell" } },
              ]),
          { label: "How selling works", to: { name: "about", hash: "#how-it-works" } },
          soon("Vendor guidelines"),
          soon("Vendor support"),
        ],
  };
  // Customer pages need a customer sign-in; the router sends visitors to log in first.
  const support = {
    title: "Customer support",
    items: [
      ...(auth.isVendor
        ? []
        : [
            { label: "My account", to: { name: "account" } },
            { label: "My orders & tracking", to: { name: "orders" } },
            { label: "Saved shops", to: { name: "saved" } },
          ]),
      { label: "Help & support", to: auth.isVendor ? { name: "vendor-support" } : { name: "support" } },
      soon("Help & FAQs"),
      { label: "Careers at IsokoHub", to: { name: "careers" } },
      soon("Returns & refunds"),
      // Entry point only: the page itself grants nothing.
      { label: "Admin Portal", to: { name: "admin-login" } },
    ],
  };
  return [explore, byCategory, sell, support];
});

const legal = [
  { label: "Privacy & your data", to: { name: "about", hash: "#your-data" } },
  soon("Terms & conditions"),
  soon("Cookie policy"),
  soon("Vendor agreement"),
];
</script>

<template>
  <footer class="mt-16 bg-[#193B50] text-[13px] text-white/70" aria-labelledby="footer-title">
    <h2 id="footer-title" class="sr-only">IsokoHub site links</h2>
    <div class="mx-auto max-w-7xl px-4 pb-5 pt-9 sm:px-6">
      <div class="grid gap-x-8 gap-y-7 lg:grid-cols-[1.25fr_3fr]">
        <!-- Brand -->
        <div>
          <!-- Not a link: "Explore marketplace" below already goes home. -->
          <Logo light />
          <p class="mt-3 text-[15px] font-semibold text-white">Everything you need, all in one marketplace.</p>
          <p class="mt-1 max-w-xs leading-relaxed">Discover what local shops and businesses sell, order online, and support the businesses around you.</p>
          <div class="mt-4 flex flex-wrap gap-2">
            <RouterLink to="/" class="btn btn-sm bg-[#F4A340] font-semibold text-[#193B50] hover:bg-[#f7b660] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">Explore marketplace</RouterLink>
            <RouterLink
              v-if="!auth.isAuthenticated"
              :to="{ name: 'register', query: { as: 'vendor' } }"
              class="btn btn-sm border border-white/35 text-white hover:border-[#F4A340] hover:text-[#F4A340] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F4A340]"
            >Become a vendor</RouterLink>
          </div>
        </div>

        <!-- Link sections: 4 across on tablet and desktop, 2 across on phones -->
        <div class="grid grid-cols-2 gap-x-6 gap-y-6 border-t border-white/10 pt-6 md:grid-cols-4 lg:border-0 lg:pt-0">
          <nav v-for="s in sections" :key="s.title" :aria-label="s.title">
            <p class="mb-2 text-sm font-semibold text-white">{{ s.title }}</p>
            <ul class="space-y-1">
              <li v-for="item in s.items" :key="item.label">
                <RouterLink
                  v-if="item.to"
                  :to="item.to"
                  class="inline-block py-0.5 transition-colors hover:text-[#F4A340] focus-visible:text-[#F4A340] focus-visible:underline focus-visible:outline-none"
                >{{ item.label }}</RouterLink>
                <span v-else class="inline-flex items-center gap-1.5 whitespace-nowrap py-0.5 text-white/40">
                  {{ item.label }}
                  <span class="rounded-sm border border-white/15 px-1 text-[10px] font-medium uppercase leading-4 tracking-wide">Soon</span>
                  <span class="sr-only">(not available yet)</span>
                </span>
              </li>
            </ul>
          </nav>
        </div>
      </div>

      <!-- Trust: only things the app actually does -->
      <div class="mt-7 flex flex-col gap-2 border-t border-white/10 pt-4 lg:flex-row lg:items-center lg:gap-6">
        <p class="whitespace-nowrap text-sm font-semibold text-white">Shop with confidence</p>
        <ul class="flex flex-wrap gap-x-5 gap-y-1 text-xs">
          <li class="flex items-center gap-1.5"><span class="text-[#F4A340]" aria-hidden="true">✓</span>Reviews only from customers who completed an order</li>
          <li class="flex items-center gap-1.5"><span class="text-[#F4A340]" aria-hidden="true">✓</span>Live order status</li>
          <li class="flex items-center gap-1.5"><span class="text-[#F4A340]" aria-hidden="true">✓</span>New accounts confirm their email</li>
        </ul>
      </div>

      <!-- Bottom bar -->
      <div class="mt-4 flex flex-col gap-2 border-t border-white/10 pt-4 text-xs md:flex-row md:items-center md:justify-between">
        <p class="whitespace-nowrap text-white/55">© {{ year }} IsokoHub. All rights reserved.</p>
        <ul class="flex flex-wrap gap-x-4 gap-y-1" aria-label="Legal">
          <li v-for="item in legal" :key="item.label">
            <RouterLink v-if="item.to" :to="item.to" class="transition-colors hover:text-[#F4A340] focus-visible:text-[#F4A340] focus-visible:underline focus-visible:outline-none">{{ item.label }}</RouterLink>
            <span v-else class="text-white/40">{{ item.label }} <span class="sr-only">(not available yet)</span><span aria-hidden="true">· soon</span></span>
          </li>
        </ul>
      </div>
    </div>
  </footer>
</template>
