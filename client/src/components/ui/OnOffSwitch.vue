<script setup>
// The one IsokoHub on/off switch, used wherever something is turned ON or OFF. Its look is the
// vendor's "Accepting orders" switch: a slate track with a white knob (right = on), grey when off.
//
//   variant="panel": the full-width bar from the vendor sidebar (text on the left, switch on
//                    the right, the whole bar turns slate when on).
//   variant="inline": just the switch, with optional text beside it (rows, tables, forms).
//   tone="dark":     for the dark sidebar.
//
// It never changes the value itself: it emits update:modelValue with the new value. Use v-model
// for an instant change, or :model-value + @update:model-value to confirm or save first (the
// switch then moves only when the parent updates the value).
//
// Not for selecting rows, agreeing to something, or choosing several options: those stay checkboxes.
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  label: { type: String, default: "" }, // visible text; with onText/offText the text follows the state
  onText: { type: String, default: "" },
  offText: { type: String, default: "" },
  ariaLabel: { type: String, default: "" }, // needed when there is no visible text
  disabled: { type: Boolean, default: false },
  variant: { type: String, default: "inline" }, // inline | panel
  tone: { type: String, default: "light" }, // light | dark
  title: { type: String, default: "" },
});
const emit = defineEmits(["update:modelValue"]);

const text = () => (props.modelValue ? props.onText || props.label : props.offText || props.label);
function flip() {
  if (!props.disabled) emit("update:modelValue", !props.modelValue);
}
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="modelValue ? 'true' : 'false'"
    :aria-label="ariaLabel || undefined"
    :title="title || undefined"
    :disabled="disabled"
    class="disabled:cursor-not-allowed disabled:opacity-60"
    :class="variant === 'panel'
      ? ['flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm font-semibold transition',
         modelValue ? 'bg-forest-2 text-white enabled:hover:bg-forest'
         : tone === 'dark' ? 'bg-side-line text-side-ink enabled:hover:bg-white/10' : 'bg-line text-ink enabled:hover:bg-line-2']
      : ['inline-flex shrink-0 items-center gap-2 text-sm', tone === 'dark' ? 'text-side-ink/85' : 'text-ink']"
    @click.stop="flip"
  >
    <span v-if="variant === 'panel' && text()" class="flex min-w-0 items-center gap-2">
      <span class="h-2 w-2 shrink-0 rounded-full" :class="modelValue ? 'bg-white' : 'bg-line-2'" aria-hidden="true" />
      <span class="truncate">{{ text() }}</span>
    </span>
    <span v-else-if="text()">{{ text() }}</span>
    <span class="relative h-5 w-9 shrink-0 rounded-full transition-colors" :class="modelValue ? 'bg-forest-2' : 'bg-[#777777]'" aria-hidden="true">
      <span class="absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-all" :class="modelValue ? 'left-[18px]' : 'left-0.5'" />
    </span>
  </button>
</template>
