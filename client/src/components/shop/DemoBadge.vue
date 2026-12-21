<script setup>
// "Demo" label for IsokoHub demo shops and their items (lib/demo.js). `overlay`: on a photo.
import { DEMO_SHOP_NOTE } from "../../lib/demo.js";

defineProps({ overlay: Boolean });
</script>

<template>
  <span
    class="tag inline-flex items-center gap-1 font-semibold uppercase tracking-wide"
    :class="overlay ? 'border border-warn bg-warn-soft text-warn shadow-sm' : 'border border-warn bg-warn-soft text-warn'"
    :title="DEMO_SHOP_NOTE"
    role="note"
    :aria-label="DEMO_SHOP_NOTE"
  >Demo</span>
</template>
