<script setup>
// A portal section whose backend isn't built yet, or one this account may not use.
// Shows an honest state: no invented data, no buttons the server can't enforce.
import { computed } from "vue";
import { useRoute } from "vue-router";
import { Lock, Clock } from "lucide-vue-next";
import { usePlatformStore } from "../../stores/platform.js";
import { sectionByKey, visibleSections } from "../../lib/platformNav.js";

const route = useRoute();
const platform = usePlatformStore();
const section = computed(() => sectionByKey(route.meta.section));
const allowed = computed(() => visibleSections(platform.me).some((s) => s.key === route.meta.section));
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
</script>

<template>
  <div v-if="section" class="mx-auto max-w-xl py-10 text-center">
    <template v-if="!allowed">
      <span class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-danger-soft text-danger"><Lock class="h-6 w-6" aria-hidden="true" /></span>
      <h1 class="display mt-4 text-2xl font-semibold">You don't have access to {{ section.label.toLowerCase() }}</h1>
      <p class="mt-2 text-ink-2">
        {{ section.ownerOnly ? "This section belongs to the platform owner only." : "Your permissions don't include this section. The platform owner can change that." }}
      </p>
    </template>
    <template v-else>
      <span class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#159B83]/10 text-[#159B83]"><Clock class="h-6 w-6" aria-hidden="true" /></span>
      <h1 class="display mt-4 text-2xl font-semibold">{{ section.label }}</h1>
      <p class="mt-2 text-ink-2">
        {{ section.note || "This section isn't available yet. It will show real platform data once its backend is built and approved." }}
      </p>
      <p class="mt-1 text-sm text-muted">Planned for stage {{ section.stage }}.</p>
    </template>
    <RouterLink :to="base" class="link mt-6 inline-block text-sm">Back to the overview</RouterLink>
  </div>
</template>
