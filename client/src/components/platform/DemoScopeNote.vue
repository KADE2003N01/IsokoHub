<script setup>
// Says whether the figures on this page include IsokoHub demo data, and lets the Owner include
// it on purpose. `demo` is the server's summary: { included, canInclude, shops, accounts }.
import { useDemoScope } from "../../composables/useDemoScope.js";

defineProps({ demo: Object });
const emit = defineEmits(["change"]);
const { includeDemo } = useDemoScope();
function toggle() {
  includeDemo.value = !includeDemo.value;
  emit("change");
}
</script>

<template>
  <div v-if="demo && (demo.shops || demo.included)" class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-xs" :class="demo.included ? 'border-warn bg-warn-soft text-warn' : 'border-line bg-paper-2 text-ink-2'" role="note">
    <span v-if="demo.included"><strong>Demo data included.</strong> These figures include {{ demo.shops }} IsokoHub demo shop{{ demo.shops === 1 ? "" : "s" }}: not genuine marketplace activity.</span>
    <span v-else>Genuine marketplace only: {{ demo.shops }} IsokoHub demo shop{{ demo.shops === 1 ? "" : "s" }} and {{ demo.accounts }} demo account{{ demo.accounts === 1 ? "" : "s" }} are left out.</span>
    <button v-if="demo.canInclude" type="button" class="font-semibold underline underline-offset-2" @click="toggle">{{ demo.included ? "Show genuine only" : "Include demo data" }}</button>
  </div>
</template>
