<script setup>
// The IsokoHub standard for a security requirement in the Admin Portal (agreed design, Part B):
//   - a real, labelled checkbox (never a toggle switch): CHECKED = the requirement applies;
//   - a short description under the label, linked to the checkbox for screen readers;
//   - changing it only changes the page's staged value: the page saves with an explicit
//     "Save" (and its own confirmation); this component never talks to the server;
//   - "Changed, not saved" shows while the staged value differs from the saved one.
// The checkbox is never the security boundary: the server checks every save.
import { computed, useId } from "vue";

const props = defineProps({
  label: { type: String, required: true },
  description: { type: String, default: "" },
  /** The value the server has now (for the "not saved" marker). */
  saved: { type: Boolean, default: null },
  disabled: Boolean,
});
const model = defineModel({ type: Boolean, required: true });
const id = useId();
const pending = computed(() => props.saved !== null && model.value !== props.saved);
</script>

<template>
  <div class="rounded-lg border p-4 transition-colors" :class="pending ? 'border-[#F4A340] bg-[#F4A340]/5' : 'border-line'">
    <div class="flex items-start gap-3">
      <input
        :id="`${id}-box`"
        v-model="model"
        type="checkbox"
        class="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-[#159B83] disabled:cursor-not-allowed"
        :disabled="disabled"
        :aria-describedby="description || $slots.default ? `${id}-desc` : undefined"
      />
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <label :for="`${id}-box`" class="cursor-pointer font-medium leading-snug">{{ label }}</label>
          <span v-if="pending" class="rounded-full bg-[#F4A340]/15 px-2 py-0.5 text-xs font-semibold text-[#8a5a12]" role="status">Changed, not saved</span>
        </div>
        <div :id="`${id}-desc`" class="mt-1 text-sm text-ink-2">
          <p v-if="description">{{ description }}</p>
          <slot />
        </div>
      </div>
    </div>
  </div>
</template>
