<script setup>
// People: every account type in one place. Each tab appears only when this account may see that
// type (Customers: customers.view, Vendors: businesses.view, Candidates: recruitment.view,
// Administrators: owner only). The tab is kept in the address (?tab=) so links and Back work.
import { computed, defineAsyncComponent } from "vue";
import { useRoute, useRouter } from "vue-router";
import { usePlatformStore } from "../../../stores/platform.js";
import { peopleTabs } from "../../../lib/platformNav.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Tabs from "../../../components/platform/Tabs.vue";

const TABS = {
  customers: defineAsyncComponent(() => import("../sections/CustomersView.vue")),
  vendors: defineAsyncComponent(() => import("./VendorsTab.vue")),
  candidates: defineAsyncComponent(() => import("./CandidatesTab.vue")),
  administrators: defineAsyncComponent(() => import("../sections/AdministratorsView.vue")),
};

const platform = usePlatformStore();
const route = useRoute();
const router = useRouter();
const tabs = computed(() => peopleTabs(platform.me));
const tab = computed({
  get: () => (tabs.value.some((t) => t.key === route.query.tab) ? route.query.tab : tabs.value[0]?.key),
  set: (key) => router.replace({ query: { tab: key } }),
});
</script>

<template>
  <div>
    <PageHeader eyebrow="Accounts" title="People" description="Every account on IsokoHub, by type. Each person has one permanent Account ID. You only see the types and actions your responsibilities allow." />
    <Tabs v-model="tab" :tabs="tabs" />
    <component :is="TABS[tab]" v-if="tab" :key="tab" embedded />
  </div>
</template>
