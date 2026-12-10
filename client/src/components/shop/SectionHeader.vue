<script setup>
// Heading row for a marketplace section: title, optional subtitle, optional "see all" link.
defineProps({
  id: { type: String, default: undefined },
  title: { type: String, required: true },
  subtitle: { type: String, default: "" },
  linkLabel: { type: String, default: "" },
  linkTo: { type: [String, Object], default: null },
});
</script>

<template>
  <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
    <div class="min-w-0">
      <h2 :id="id" class="display text-[1.6rem] font-semibold leading-tight sm:text-[1.9rem]">{{ title }}</h2>
      <p v-if="subtitle" class="mt-1 text-sm text-muted">{{ subtitle }}</p>
    </div>
    <RouterLink v-if="linkTo && linkLabel" :to="linkTo" class="link shrink-0 text-sm">{{ linkLabel }} <span aria-hidden="true">→</span></RouterLink>
  </div>
</template>
