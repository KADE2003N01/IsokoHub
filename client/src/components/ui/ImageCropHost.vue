<script setup>
// The one window opened by cropImage() (lib/imageCrop.js).
import { defineAsyncComponent } from "vue";
import { cropState } from "../../lib/imageCrop.js";
// Loaded only the first time someone picks a photo, not with every page.
const ImageCropper = defineAsyncComponent(() => import("./ImageCropper.vue"));

function finish(file) {
  const s = cropState.value;
  cropState.value = null;
  s?.resolve(file);
}
</script>

<template>
  <ImageCropper v-if="cropState" :file="cropState.file" v-bind="cropState.options" @cancel="finish(null)" @save="finish" />
</template>
