<script setup>
// A fixed place on a public page where the Owner/admins can put photos, videos and text
// (Admin Portal → Website → Page content). Renders nothing at all when the spot is empty.
import { computed } from "vue";
import { spotBlocks } from "../../lib/pageContent.js";
import PageBlocks from "./PageBlocks.vue";

const props = defineProps({ spot: { type: String, required: true } });
const blocks = computed(() => spotBlocks(props.spot));
</script>

<template>
  <section v-if="blocks.length" class="page-spot" :data-spot="spot">
    <PageBlocks :blocks="blocks" />
  </section>
</template>
