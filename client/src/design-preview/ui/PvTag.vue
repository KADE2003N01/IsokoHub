<script setup>
// One status vocabulary (plan 2.2). Colour is never the only signal: every tag has text,
// and "simulated" money gets a dashed outline as well.
defineProps({ tone: { type: String, default: "muted" }, icon: Object });
const TONES = {
  new: "border-[#F4A340] bg-[#FDEBD3] text-[#6B3F06]",
  info: "border-[#193B50]/20 bg-[#E4EDF3] text-[#193B50]",
  progress: "border-[#159B83]/35 bg-[#DDF3EE] text-[#0B5D4F]",
  ready: "border-[#0E7A67] bg-[#0E7A67] text-white",
  done: "border-black/10 bg-[#F1F1EC] text-[#4A4A4A]",
  muted: "border-black/10 bg-[#F1F1EC] text-[#4A4A4A]",
  danger: "border-danger/30 bg-danger-soft text-danger",
  warn: "border-warn/35 bg-warn-soft text-warn",
  sim: "border-dashed border-warn bg-white text-warn",
  navy: "border-[#193B50] bg-[#193B50] text-white",
};
</script>

<template>
  <span class="inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[0.72rem] font-semibold leading-5" :class="TONES[tone] || TONES.muted">
    <component :is="icon" v-if="icon" class="h-3 w-3" aria-hidden="true" />
    <slot />
  </span>
</template>
