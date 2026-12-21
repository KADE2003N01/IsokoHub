<script setup>
// Tabs on desktop and tablet; a scrollable segmented control on phones.
const model = defineModel({ type: String });
defineProps({ tabs: Array, label: String });
</script>

<template>
  <div role="tablist" :aria-label="label" class="no-scrollbar -mx-1 flex gap-1 overflow-x-auto border-b border-line px-1">
    <button
      v-for="t in tabs"
      :key="t.key"
      role="tab"
      :aria-selected="model === t.key"
      class="relative -mb-px inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-3 text-sm font-semibold transition"
      :class="model === t.key ? 'border-[#159B83] text-[#193B50]' : 'border-transparent text-muted hover:text-ink'"
      @click="model = t.key"
    >
      <component :is="t.icon" v-if="t.icon" class="h-4 w-4" aria-hidden="true" />
      {{ t.label }}
      <span v-if="t.count != null" class="num rounded-full bg-[#E4EDF3] px-1.5 text-xs text-[#193B50]">{{ t.count }}</span>
      <span v-if="t.soon" class="rounded-full border border-dashed border-[#193B50]/40 px-1.5 text-[0.65rem] text-[#193B50]">{{ t.soon }}</span>
    </button>
  </div>
</template>
