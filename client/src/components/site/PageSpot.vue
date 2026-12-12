<script setup>
// A fixed place on a public page where the Owner/admins can put photos, videos and text
// (Admin Portal → Website → Page content). Renders nothing at all when the spot is empty.
// In preview mode (?preview=draft, see lib/pageContent.js) it shows the editor's unpublished
// draft instead, hidden blocks faded, with Edit / Hide / Remove on each block.
import { computed } from "vue";
import { useRouter } from "vue-router";
import { spotBlocks, previewing, inWindow, changeDraftBlock, focusInEditor } from "../../lib/pageContent.js";
import { useToast } from "../../composables/useToast.js";
import PageBlocks from "./PageBlocks.vue";

const props = defineProps({ spot: { type: String, required: true } });
const blocks = computed(() => spotBlocks(props.spot));
const router = useRouter();
const toast = useToast();

function change(b, kind) {
  if (!changeDraftBlock(b.id, kind)) return toast.error("This block is no longer in the draft. Reload the preview.");
  toast.success(kind === "remove" ? "Removed from the draft. Restore it in the editor if you change your mind." : kind === "hide" ? "Hidden in the draft." : "Visible in the draft.");
}
function edit(b) {
  focusInEditor(b.id);
  // The editor tab that opened this preview selects the block; without one, open the editor here.
  const editor = window.opener && !window.opener.closed ? window.opener : null;
  if (editor) {
    editor.focus();
    toast.success("Opened in the editor tab.");
  } else router.push({ path: "/owner/website", query: { tab: "content", block: b.id } });
}
</script>

<template>
  <section v-if="blocks.length" class="page-spot" :data-spot="spot" :class="{ 'pv-spot': previewing }">
    <PageBlocks :blocks="blocks">
      <template v-if="previewing" #badge="{ block }">
        <div v-if="!block.show || !inWindow(block)" class="pointer-events-none absolute inset-0 z-10 rounded-2xl bg-white/60" />
        <div class="absolute right-2 top-2 z-20 flex flex-wrap items-center justify-end gap-1 rounded-lg bg-white/95 p-1 text-xs font-semibold text-ink shadow-md">
          <span v-if="!block.show" class="rounded bg-paper-2 px-1.5 py-1 text-muted">Hidden</span>
          <span v-else-if="!inWindow(block)" class="rounded bg-[#fdf1dc] px-1.5 py-1 text-[#b7791f]">Not showing today</span>
          <button type="button" class="rounded px-2 py-1 hover:bg-paper-2" @click.stop.prevent="edit(block)">Edit</button>
          <button type="button" class="rounded px-2 py-1 hover:bg-paper-2" @click.stop.prevent="change(block, block.show ? 'hide' : 'show')">{{ block.show ? "Hide" : "Show" }}</button>
          <button type="button" class="rounded px-2 py-1 text-danger hover:bg-danger-soft" @click.stop.prevent="change(block, 'remove')">Remove</button>
        </div>
      </template>
    </PageBlocks>
  </section>
</template>

<style scoped>
.pv-spot { outline: 2px dashed #9cc9bd; outline-offset: 6px; border-radius: 1rem; }
</style>
