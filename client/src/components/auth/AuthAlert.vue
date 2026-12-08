<script setup>
// One message box for every auth page. tone: "error" | "success" | "info"
defineProps({ tone: { type: String, default: "error" } });
const tones = {
  error: "bg-danger-soft text-danger",
  success: "bg-forest-soft text-forest",
  info: "bg-paper-2 text-ink-2",
};
</script>

<template>
  <p :class="['rounded-md px-3 py-2.5 text-sm leading-relaxed', tones[tone]]" :role="tone === 'error' ? 'alert' : 'status'">
    <slot />
  </p>
</template>
