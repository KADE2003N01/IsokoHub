<script setup>
// Shown at the bottom of the public pages while this tab previews unpublished page content.
import { previewing, exitPreview, loadPageContent } from "../../lib/pageContent.js";

function exit() {
  exitPreview();
  loadPageContent(true);
}
</script>

<template>
  <div v-if="previewing" class="fixed inset-x-0 bottom-0 z-[60] border-t-2 border-[#159B83] bg-brand-navy text-white shadow-2xl" role="region" aria-label="Preview of unpublished changes">
    <div class="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 text-sm">
      <span class="rounded bg-[#159B83] px-2 py-0.5 text-xs font-bold uppercase tracking-wide">Preview</span>
      <span class="min-w-0 flex-1 text-white/85">Unpublished changes, only in this browser. Visitors still see the published page. Hidden blocks are faded.</span>
      <RouterLink to="/owner/website?tab=content" class="font-semibold underline">Back to the editor</RouterLink>
      <button type="button" class="rounded-md border border-white/40 px-3 py-1 font-semibold hover:bg-white/10" @click="exit">Exit preview</button>
    </div>
  </div>
</template>
