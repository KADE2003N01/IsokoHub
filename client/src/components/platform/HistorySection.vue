<script setup>
// History and logs (invitation history, status history, recent runs…): kept for audits and
// investigations, not needed every day. Hidden until someone opens it; the content isn't even
// drawn (or loaded, with @open) until then. Nothing is deleted: it's one click away.
import { ref, useId } from "vue";

const props = defineProps({
  title: { type: String, required: true },
  description: { type: String, default: "" },
  /** number of records, shown next to the title when known */
  count: { type: Number, default: null },
  /** "page" for a section of a page, "panel" inside a drawer or card */
  size: { type: String, default: "page" },
});
const emit = defineEmits(["open"]);
const open = ref(false);
const id = useId();
function toggle() {
  open.value = !open.value;
  if (open.value) emit("open");
}
</script>

<template>
  <section :class="size === 'page' ? 'mt-8 rounded-xl border border-dashed border-line-2 p-4' : 'mt-5'">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0">
        <component :is="size === 'page' ? 'h2' : 'h3'" :class="size === 'page' ? 'text-lg font-semibold' : 'text-sm font-semibold'">
          {{ title }}
          <span v-if="count !== null" class="ml-1 font-normal text-muted">{{ count }}</span>
        </component>
        <p v-if="!open" class="text-xs text-muted">Kept for audits and investigations. Hidden until you need it.</p>
      </div>
      <button type="button" class="btn btn-outline btn-sm" :aria-expanded="open" :aria-controls="id" @click="toggle">
        {{ open ? "Hide" : "Show" }} {{ size === "page" ? "history" : "" }}
      </button>
    </div>
    <div v-if="open" :id="id">
      <p v-if="description" class="mt-1 text-sm text-muted">{{ description }}</p>
      <slot />
    </div>
  </section>
</template>
