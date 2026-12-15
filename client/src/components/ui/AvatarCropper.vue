<script setup>
// Profile photos: the shared ImageCropper with a round frame and a 512×512 result, so every
// avatar fills its round frame. Zooming out fits the whole photo inside the circle.
import ImageCropper from "./ImageCropper.vue";

defineProps({ file: { type: Object, default: null }, busy: Boolean });
const emit = defineEmits(["cancel", "save"]);
</script>

<template>
  <ImageCropper
    :file="file"
    :busy="busy"
    :aspect="1"
    round
    :out-width="512"
    :allow-original="false"
    title="Adjust your photo"
    hint="Drag the photo to position your face in the circle, then zoom in or out."
    save-label="Save photo"
    @cancel="emit('cancel')"
    @save="(f) => emit('save', f)"
  />
</template>
