<script setup>
// Website: how IsokoHub's own public pages look. Page content (blocks in fixed spots on the
// pages) and Site images (the built-in photos). Owner, or administrators with "website.manage".
// Business photos are not here: every business manages its own. The tab is kept in ?tab=.
import { computed, defineAsyncComponent } from "vue";
import { useRoute, useRouter } from "vue-router";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Tabs from "../../../components/platform/Tabs.vue";

const TABS = {
  content: defineAsyncComponent(() => import("./PageContentTab.vue")),
  images: defineAsyncComponent(() => import("./SiteImagesTab.vue")),
  admin: defineAsyncComponent(() => import("./AdminPortalContentTab.vue")),
};
const tabs = [
  { key: "content", label: "Page content" },
  { key: "images", label: "Site images" },
  { key: "admin", label: "Admin Portal" },
];
const route = useRoute();
const router = useRouter();
const tab = computed({
  get: () => (TABS[route.query.tab] ? route.query.tab : "content"),
  set: (key) => router.replace({ query: { tab: key } }),
});
</script>

<template>
  <div>
    <PageHeader eyebrow="Website" title="Website" description="IsokoHub's own public pages: the photos, videos and text placed on them, and the built-in site photos. Every change needs a reason and is recorded in the audit log." />
    <Tabs v-model="tab" :tabs="tabs" />
    <component :is="TABS[tab]" :key="tab" />
  </div>
</template>
