<script setup>
// Shows the page of the current Admin Portal section, or an honest "no access" page when the
// account's permissions don't include it (the server would refuse the data anyway).
import { computed, defineAsyncComponent } from "vue";
import { useRoute } from "vue-router";
import { Lock } from "lucide-vue-next";
import { usePlatformStore } from "../../stores/platform.js";
import { sectionByKey, visibleSections } from "../../lib/platformNav.js";

const PAGES = {
  people: defineAsyncComponent(() => import("./people/PeopleView.vue")),
  customers: defineAsyncComponent(() => import("./sections/CustomersView.vue")),
  businesses: defineAsyncComponent(() => import("./sections/BusinessesView.vue")),
  administrators: defineAsyncComponent(() => import("./sections/AdministratorsView.vue")),
  recruitment: defineAsyncComponent(() => import("./sections/RecruitmentView.vue")),
  marketplace: defineAsyncComponent(() => import("./sections/MarketplaceView.vue")),
  orders: defineAsyncComponent(() => import("./sections/OrdersView.vue")),
  support: defineAsyncComponent(() => import("./sections/SupportView.vue")),
  analytics: defineAsyncComponent(() => import("./sections/AnalyticsView.vue")),
  settings: defineAsyncComponent(() => import("./sections/SettingsView.vue")),
  security: defineAsyncComponent(() => import("./sections/SecurityView.vue")),
  collections: defineAsyncComponent(() => import("./sections/CollectionsView.vue")),
  website: defineAsyncComponent(() => import("./sections/WebsiteView.vue")),
  // Full-page records (route meta.detail)
  business: defineAsyncComponent(() => import("./details/BusinessDetailView.vue")),
  customer: defineAsyncComponent(() => import("./details/CustomerDetailView.vue")),
  collection: defineAsyncComponent(() => import("./details/CollectionDetailView.vue")),
};

const route = useRoute();
const platform = usePlatformStore();
const section = computed(() => sectionByKey(route.meta.section));
const allowed = computed(() => visibleSections(platform.me).some((s) => s.key === route.meta.section));
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const page = computed(() => PAGES[route.meta.detail || section.value?.key]);
</script>

<template>
  <component :is="page" v-if="section && allowed && page" :key="route.fullPath.split('?')[0]" />
  <div v-else-if="section" class="mx-auto max-w-xl py-10 text-center">
    <span class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-danger-soft text-danger"><Lock class="h-6 w-6" aria-hidden="true" /></span>
    <h1 class="display mt-4 text-2xl font-semibold">You don't have access to {{ section.label.toLowerCase() }}</h1>
    <p class="mt-2 text-ink-2">{{ section.ownerOnly ? "This section belongs to the platform owner only." : "Your responsibilities don't include this section. The platform owner can change that." }}</p>
    <RouterLink :to="base" class="link mt-6 inline-block text-sm">Back to the overview</RouterLink>
  </div>
</template>
