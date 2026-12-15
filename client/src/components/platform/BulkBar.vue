<script setup>
// Appears when rows are ticked: how many, the actions for all of them (slot), and Clear.
defineProps({ count: { type: Number, default: 0 } });
const emit = defineEmits(["clear"]);
</script>

<template>
  <Transition enter-from-class="translate-y-2 opacity-0" leave-to-class="translate-y-2 opacity-0" enter-active-class="transition" leave-active-class="transition">
    <div
      v-if="count"
      class="sticky top-2 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#159B83]/40 bg-[#E3F3EF] px-4 py-2.5 text-sm shadow-sm dark:bg-[#123a33]"
      role="region"
      aria-label="Actions for ticked rows"
    >
      <span class="font-semibold">{{ count }} selected</span>
      <span class="mx-1 h-4 w-px bg-line-2" aria-hidden="true" />
      <slot />
      <button type="button" class="ml-auto text-xs font-semibold text-ink-2 hover:underline" @click="emit('clear')">Clear selection</button>
    </div>
  </Transition>
</template>
