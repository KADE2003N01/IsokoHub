<script setup>
// A password field with a show/hide (eye) button. Hidden by default; toggling only
// changes the input type, so the typed value is never cleared. Every attribute given
// to <PasswordInput> (autocomplete, minlength, required…) goes onto the <input>.
import { ref } from "vue";

defineOptions({ inheritAttrs: false });
defineProps({ id: { type: String, required: true } });
const model = defineModel({ type: String, default: "" });
const shown = ref(false);
</script>

<template>
  <div class="relative">
    <input
      :id="id"
      v-model="model"
      v-bind="$attrs"
      :type="shown ? 'text' : 'password'"
      class="field pr-12"
      autocapitalize="off"
      autocorrect="off"
      spellcheck="false"
    />
    <!-- mousedown.prevent keeps the cursor in the field when the eye is clicked;
         keyboard users can still Tab to the button and press Space/Enter. -->
    <button
      type="button"
      class="absolute inset-y-0 right-0 flex w-12 items-center justify-center rounded-r-md text-muted transition hover:text-ink focus-visible:text-ink focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-forest-2"
      :aria-label="shown ? 'Hide password' : 'Show password'"
      :aria-pressed="shown"
      :aria-controls="id"
      :title="shown ? 'Hide password' : 'Show password'"
      @mousedown.prevent
      @click="shown = !shown"
    >
      <svg v-if="!shown" class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      <svg v-else class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-2.7 3.6M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6" />
        <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
        <path d="m2 2 20 20" />
      </svg>
    </button>
  </div>
</template>
