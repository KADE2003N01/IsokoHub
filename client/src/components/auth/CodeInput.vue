<script setup>
// The 6-digit code field used by "Confirm your email" and "Reset password".
// One input (not six boxes) so pasting, phone autofill ("one-time-code") and
// screen readers all just work. Emits "complete" once 6 digits are entered.
// No maxlength on purpose: a pasted "123 456" or "123-456" is 7 characters and the
// browser would cut it before onInput could strip the separator; onInput keeps 6 digits.
const props = defineProps({
  modelValue: { type: String, default: "" },
  id: { type: String, default: "code" },
  disabled: Boolean,
});
const emit = defineEmits(["update:modelValue", "complete"]);

function onInput(event) {
  const digits = event.target.value.replace(/\D/g, "").slice(0, 6);
  event.target.value = digits; // drop letters/spaces immediately, even if the value didn't change
  emit("update:modelValue", digits);
  if (digits.length === 6 && digits !== props.modelValue) emit("complete", digits);
}
</script>

<template>
  <input
    :id="id"
    :value="modelValue"
    :disabled="disabled"
    class="field num text-center text-2xl tracking-[0.5em]"
    inputmode="numeric"
    autocomplete="one-time-code"
    pattern="\d{6}"
    placeholder="123456"
    required
    @input="onInput"
  />
</template>
