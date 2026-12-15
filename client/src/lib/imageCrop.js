// Ask the person to adjust an image before it is uploaded, from anywhere:
//   const file = await cropImage(picked, { aspect: 16 / 9, title: "Adjust the cover" });
//   if (!file) return; // cancelled
// Options are ImageCropper's props (aspect, round, outWidth, title, hint, saveLabel, ratios,
// allowOriginal). One <ImageCropHost> (in App.vue) shows the window.
import { shallowRef } from "vue";

export const cropState = shallowRef(null);

export function cropImage(file, options = {}) {
  cropState.value?.resolve(null);
  if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) return Promise.resolve(file || null); // only photos are adjusted
  return new Promise((resolve) => {
    cropState.value = { file, options, resolve };
  });
}

/** Frame shapes offered where an image may be shown in more than one shape. */
export const COMMON_RATIOS = [
  { label: "Original", value: null },
  { label: "Square", value: 1 },
  { label: "4:3", value: 4 / 3 },
  { label: "16:9", value: 16 / 9 },
];
