<script setup>
// A money figure with its definition (plan 11.3). The definition is reachable by hover,
// keyboard focus and tap; "simulated" figures carry a visible marker, not only a colour.
import { ref } from "vue";
import { Info } from "lucide-vue-next";
defineProps({ label: String, value: String, definition: String, note: String, simulated: Boolean, tone: { type: String, default: "plain" } });
const show = ref(false);
</script>

<template>
  <div class="rounded-2xl border p-4" :class="tone === 'navy' ? 'border-[#193B50] bg-[#193B50] text-white' : 'border-line bg-card'">
    <div class="flex items-center justify-between gap-2">
      <p class="text-sm font-semibold" :class="tone === 'navy' ? 'text-white/85' : 'text-ink-2'">{{ label }}</p>
      <span class="relative">
        <button
          class="inline-flex h-8 w-8 items-center justify-center rounded-full [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
          :class="tone === 'navy' ? 'text-white/80 hover:bg-white/10' : 'text-muted hover:bg-paper-2'"
          :aria-label="`What ${label} means`"
          :aria-expanded="show"
          @click="show = !show"
          @blur="show = false"
          @mouseenter="show = true"
          @mouseleave="show = false"
        >
          <Info class="h-4 w-4" />
        </button>
        <span v-if="show" role="tooltip" class="absolute right-0 top-9 z-20 w-60 rounded-lg bg-[#0b1d28] px-3 py-2 text-xs font-medium leading-relaxed text-white shadow-lg">{{ definition }}</span>
      </span>
    </div>
    <p class="num display mt-1 text-lg font-bold tracking-tight sm:text-2xl">{{ value }}</p>
    <p v-if="note" class="mt-1 text-xs" :class="tone === 'navy' ? 'text-white/80' : 'text-muted'">{{ note }}</p>
    <p v-if="simulated" class="mt-2 inline-flex rounded-full border border-dashed border-warn px-2 py-0.5 text-[0.7rem] font-semibold text-warn">Simulated · not money received</p>
  </div>
</template>
