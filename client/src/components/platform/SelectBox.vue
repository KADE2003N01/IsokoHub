<script setup>
// A tick box for bulk selection with a full 44×44 tap area (the box itself stays small).
// <SelectBox :checked :indeterminate label="Select Jane" @toggle="…" />
// Rows that can't be ticked still show the box, greyed out, with `hint` saying why
// (e.g. "Already revoked", "This is your own account"), so no row silently lacks it.
defineProps({ checked: Boolean, indeterminate: Boolean, label: { type: String, required: true }, disabled: Boolean, hint: { type: String, default: "" } });
defineEmits(["toggle"]);
</script>

<template>
  <label
    class="inline-flex h-11 w-11 items-center justify-center rounded-lg"
    :class="disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer hover:bg-paper-2'"
    :title="disabled && hint ? `${label}: ${hint}` : label"
  >
    <input
      type="checkbox"
      class="accent-[#159B83]"
      :class="disabled ? 'cursor-not-allowed' : 'cursor-pointer'"
      :checked="!disabled && checked"
      :indeterminate="!disabled && indeterminate"
      :disabled="disabled"
      :aria-label="label"
      :aria-description="disabled && hint ? hint : undefined"
      @change="$emit('toggle')"
    />
  </label>
</template>
