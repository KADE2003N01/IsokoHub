<script setup>
// Landing page for business staff whose permissions don't include the overview (stats).
import { computed } from "vue";
import { useShopStore } from "../../stores/shop.js";

const shop = useShopStore();
const PAGES = [
  { to: "/vendor/orders", label: "Orders", perm: ["orders.view", "orders.manage"] },
  { to: "/vendor/menu", label: "Items", perm: ["menu.manage"] },
  { to: "/vendor/reviews", label: "Reviews", perm: ["reviews.reply"] },
  { to: "/vendor/promotions", label: "Promotions", perm: ["promos.manage"] },
  { to: "/vendor/settings", label: "Shop settings", perm: ["profile.manage"] },
];
const pages = computed(() => PAGES.filter((p) => shop.can(...p.perm)));
</script>

<template>
  <div class="card p-6">
    <p class="text-sm text-ink-2">You're working in <strong>{{ shop.profile?.shop_name }}</strong><template v-if="shop.isStaff"> as a team member</template>. Choose what to work on:</p>
    <div class="mt-4 flex flex-wrap gap-2">
      <RouterLink v-for="p in pages" :key="p.to" :to="p.to" class="btn btn-outline">{{ p.label }}</RouterLink>
    </div>
    <p v-if="!pages.length" class="mt-4 text-sm text-muted">The owner hasn't given you any permissions yet.</p>
  </div>
</template>
