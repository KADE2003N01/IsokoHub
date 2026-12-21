<script setup>
// DESIGN PREVIEW ONLY: Reviews (plan 4.5). Sample reviews; replies are kept in this tab only.
import { ref, computed } from "vue";
import { Flag, EyeOff, MessageSquareReply, Image as ImageIcon, StarOff } from "lucide-vue-next";
import { biz, done, notSaved } from "../store.js";
import { confirmDialog } from "../../composables/useConfirm.js";
import PvTag from "../ui/PvTag.vue";
import PvState from "../ui/PvState.vue";

const filter = ref("All");
const FILTERS = ["All", "Needs reply", "With photos", "3★ or less", "Hidden by IsokoHub"];
const list = computed(() =>
  biz.value.reviews.filter((r) => ({
    All: !r.hidden,
    "Needs reply": !r.reply && !r.hidden,
    "With photos": r.photos > 0 && !r.hidden,
    "3★ or less": r.stars <= 3 && !r.hidden,
    "Hidden by IsokoHub": r.hidden,
  })[filter.value]),
);
const publicCount = computed(() => biz.value.kpi.reviews);
const hiddenCount = computed(() => biz.value.reviews.filter((r) => r.hidden).length);
const dist = [62, 24, 8, 3, 3];

const drafts = ref({});
const editingId = ref(null);
function startReply(r) {
  drafts.value[r.id] = r.reply || "";
  editingId.value = r.id;
}
function saveReply(r) {
  r.reply = drafts.value[r.id].trim();
  editingId.value = null;
  done("Reply published");
}
async function removeReply(r) {
  if (await confirmDialog({ title: "Remove your reply?", body: "Customers will no longer see it. You can write a new one later.", confirmLabel: "Remove reply", danger: true })) {
    r.reply = "";
    done("Reply removed");
  }
}
</script>

<template>
  <PvState empty-title="No reviews yet" empty-text="Customers can review an order once it's completed. Reviews and your replies appear on your shop page." :empty-icon="StarOff">
    <section class="grid gap-4 rounded-2xl border border-line bg-card p-4 sm:grid-cols-[auto_1fr] sm:p-5">
      <div class="text-center sm:pr-6 sm:text-left">
        <p class="display text-5xl font-extrabold text-[#193B50]">{{ biz.kpi.rating }}</p>
        <p class="text-lg text-[#8A5A12]" aria-hidden="true">★★★★★</p>
        <p class="text-sm text-ink-2">{{ publicCount }} public reviews</p>
        <p class="text-xs text-muted">{{ hiddenCount }} hidden by IsokoHub (not counted)</p>
      </div>
      <ul class="space-y-1.5 self-center" aria-label="Rating breakdown">
        <li v-for="(p, i) in dist" :key="i" class="flex items-center gap-2 text-sm">
          <span class="num w-6 text-right">{{ 5 - i }}★</span>
          <span class="h-2.5 flex-1 overflow-hidden rounded-full bg-[#EEF1EE]"><span class="block h-full rounded-full bg-[#159B83]" :style="{ width: `${p}%` }" /></span>
          <span class="num w-10 text-right text-muted">{{ p }}%</span>
        </li>
      </ul>
    </section>

    <div class="no-scrollbar mt-4 flex gap-2 overflow-x-auto" role="group" aria-label="Filter reviews">
      <button v-for="f in FILTERS" :key="f" class="chip shrink-0" :class="filter === f && 'chip-on'" :aria-pressed="filter === f" @click="filter = f">{{ f }}</button>
    </div>

    <p v-if="!list.length" class="mt-4 rounded-2xl border border-dashed border-line-2 bg-card px-4 py-8 text-center text-sm text-muted">No reviews match this filter.</p>
    <ul class="mt-4 space-y-3">
      <li v-for="r in list" :key="r.id" class="rounded-2xl border bg-card p-4 sm:p-5" :class="r.hidden ? 'border-dashed border-line-2' : 'border-line'">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span class="font-bold text-[#8A5A12]" :aria-label="`${r.stars} out of 5 stars`">{{ "★".repeat(r.stars) }}<span class="text-line-2">{{ "★".repeat(5 - r.stars) }}</span></span>
          <strong>{{ r.name }}</strong><span class="text-muted">· {{ r.when }} · <span class="font-mono">{{ r.code }}</span></span>
          <PvTag v-if="r.hidden" tone="muted" :icon="EyeOff">Hidden by IsokoHub · not counted</PvTag>
          <PvTag v-else-if="!r.reply" tone="new">Needs reply</PvTag>
        </div>
        <p class="mt-0.5 text-xs text-muted">{{ r.item }}</p>
        <p class="mt-2 text-[0.95rem] leading-relaxed">{{ r.text }}</p>
        <p v-if="r.photos" class="mt-2 flex gap-2"><span v-for="i in r.photos" :key="i" class="inline-flex h-14 w-14 items-center justify-center rounded-lg bg-[#E4EDF3] text-[#193B50]"><ImageIcon class="h-5 w-5" aria-label="Customer photo" /></span></p>

        <div v-if="editingId === r.id" class="mt-3">
          <label class="label" :for="`rp-${r.id}`">Your public reply</label>
          <textarea :id="`rp-${r.id}`" v-model="drafts[r.id]" rows="3" class="field" maxlength="500" placeholder="Thank the customer or explain what you'll change." />
          <div class="mt-2 flex justify-end gap-2"><button class="btn btn-ghost btn-sm" @click="editingId = null">Cancel</button><button class="btn btn-primary btn-sm" :disabled="!drafts[r.id]?.trim()" @click="saveReply(r)">Publish reply</button></div>
        </div>
        <div v-else-if="r.reply" class="mt-3 rounded-xl border-l-4 border-[#159B83] bg-[#F1F7F5] px-3 py-2">
          <p class="text-xs font-bold text-[#0B5D4F]">Your reply</p>
          <p class="text-sm">{{ r.reply }}</p>
          <p class="mt-1 flex gap-3 text-sm"><button class="font-semibold text-[#193B50] hover:underline" @click="startReply(r)">Edit</button><button class="font-semibold text-danger hover:underline" @click="removeReply(r)">Remove</button></p>
        </div>
        <div v-if="!r.hidden && editingId !== r.id" class="mt-3 flex flex-wrap gap-2">
          <button v-if="!r.reply" class="btn btn-primary btn-sm" @click="startReply(r)"><MessageSquareReply class="h-4 w-4" /> Reply publicly</button>
          <button class="btn btn-ghost btn-sm" @click="notSaved('Opens Support prefilled with category Report a review and the order code.')"><Flag class="h-4 w-4" /> Report to IsokoHub</button>
        </div>
      </li>
    </ul>
    <p class="mt-4 text-center text-sm text-muted">50 reviews per page · "Load more" on phones (Phase 2)</p>
  </PvState>
</template>
