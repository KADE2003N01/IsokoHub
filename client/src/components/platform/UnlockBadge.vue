<script setup>
// Top-bar label while any kind of sensitive action is unlocked (one two-factor check unlocks
// one kind for the set time). Lists what is unlocked and until when, with "Lock now" for when
// you step away. Hidden when nothing is unlocked. The server enforces every unlock; this only
// shows and ends them.
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import { LockOpen, Lock } from "lucide-vue-next";
import { usePlatformStore } from "../../stores/platform.js";
import { useToast } from "../../composables/useToast.js";
import { clock } from "../../lib/format.js";
import { platformError } from "../../lib/platformActions.js";
import { usePopover } from "../../composables/usePopover.js";

const platform = usePlatformStore();
const toast = useToast();
const root = ref(null);
const { open, toggle } = usePopover(root); // closes on a press outside, Esc, a page change, or when another menu opens
const busy = ref(false);
const now = ref(Date.now());
let timer;
onMounted(() => (timer = setInterval(() => (now.value = Date.now()), 30_000)));
onBeforeUnmount(() => clearInterval(timer));

const active = computed(() => platform.unlocks.filter((u) => new Date(u.until).getTime() > now.value));
const soonest = computed(() => active.value[0]?.until);

async function lockNow() {
  busy.value = true;
  try {
    await platform.lock();
    open.value = false;
    toast.success("Locked. Sensitive actions will ask for two-factor again.");
  } catch (e) {
    toast.error(platformError(e));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div v-if="active.length" ref="root" class="relative">
    <button
      type="button"
      class="inline-flex items-center gap-1.5 rounded-full border border-[#F4A340]/60 bg-[#F4A340]/15 px-3 py-1.5 text-xs font-semibold text-[#8a4d06] hover:bg-[#F4A340]/25"
      :aria-expanded="open"
      @click="toggle"
    >
      <LockOpen class="h-3.5 w-3.5" aria-hidden="true" />
      <span class="hidden sm:inline">Unlocked: {{ active.length }} · until {{ clock(soonest) }}</span>
      <span class="sm:hidden">{{ active.length }}</span>
    </button>
    <div v-if="open" class="absolute right-0 z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-card p-4 text-sm shadow-lg" role="dialog" aria-label="Unlocked actions">
      <p class="font-semibold">Unlocked without asking again</p>
      <ul class="mt-2 divide-y divide-line">
        <li v-for="u in active" :key="u.kind" class="flex items-start justify-between gap-3 py-2">
          <span class="text-ink-2">{{ u.label }}</span>
          <span class="shrink-0 text-xs text-muted">until {{ clock(u.until) }}</span>
        </li>
      </ul>
      <p class="mt-2 text-xs leading-relaxed text-muted">Other kinds of action still ask for two-factor. Deleting accounts, revoking administrators, resetting two-factor, your password and security keys always ask.</p>
      <button type="button" class="btn mt-3 w-full bg-[#193B50] text-white hover:bg-[#12303f]" :disabled="busy" @click="lockNow">
        <Lock class="h-4 w-4" aria-hidden="true" /> {{ busy ? "Locking…" : "Lock now" }}
      </button>
      <p class="mt-2 text-center text-xs text-muted">Leaving your computer? Lock first.</p>
    </div>
  </div>
</template>
