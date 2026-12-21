<script setup>
// An accessible on/off switch: role="switch", a text label, 44 px touch target.
const model = defineModel({ type: Boolean });
defineProps({ label: String, on: { type: String, default: "On" }, off: { type: String, default: "Off" }, disabled: Boolean, hideText: Boolean });
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="model"
    :aria-label="label"
    :disabled="disabled"
    class="inline-flex min-h-11 items-center gap-2 rounded-full px-1 text-sm font-semibold disabled:opacity-50"
    @click="model = !model"
  >
    <span class="relative h-6 w-11 shrink-0 rounded-full transition" :class="model ? 'bg-[#0E7A67]' : 'bg-[#8A8A8A]'">
      <span class="absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all" :class="model ? 'left-[22px]' : 'left-0.5'" />
    </span>
    <span v-if="!hideText" :class="model ? 'text-[#0B5D4F]' : 'text-muted'">{{ model ? on : off }}</span>
  </button>
</template>
