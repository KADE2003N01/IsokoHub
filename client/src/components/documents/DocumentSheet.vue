<script setup>
// A document page: toolbar (back, Download PDF, Print, extra actions) + the paper on screen, and a
// second copy of the paper teleported to <body> that is the only thing printed (see main.css,
// "Order documents"). "Download PDF" opens the browser's print window with the file name filled in:
// the reader picks "Save as PDF" (approved approach: browser print-to-PDF, no server PDFs).
import { computed, onMounted, onBeforeUnmount } from "vue";
import { Download, Printer } from "lucide-vue-next";
import DocumentPaper from "./DocumentPaper.vue";

const props = defineProps({
  title: { type: String, required: true },
  reference: { type: String, required: true },
  generatedAt: { type: [String, Date], required: true },
  status: { type: String, default: "" },
  band: { type: String, default: "" },
  watermark: { type: String, default: "" },
  filename: { type: String, required: true },
});

const paper = computed(() => ({ title: props.title, reference: props.reference, generatedAt: props.generatedAt, status: props.status, band: props.band, watermark: props.watermark }));

// Paper is always printed light, even in dark mode.
let wasDark = false;
const beforePrint = () => {
  wasDark = document.documentElement.classList.contains("dark");
  if (wasDark) document.documentElement.classList.remove("dark");
};
const afterPrint = () => {
  if (wasDark) document.documentElement.classList.add("dark");
  wasDark = false;
};
onMounted(() => {
  document.documentElement.classList.add("doc-mode");
  addEventListener("beforeprint", beforePrint);
  addEventListener("afterprint", afterPrint);
});
onBeforeUnmount(() => {
  document.documentElement.classList.remove("doc-mode");
  removeEventListener("beforeprint", beforePrint);
  removeEventListener("afterprint", afterPrint);
});

function print(asPdf) {
  const before = document.title;
  if (asPdf) document.title = props.filename; // the browser's suggested PDF file name
  window.print();
  document.title = before;
}
</script>

<template>
  <div class="mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-8">
    <div class="no-print mb-4 flex flex-wrap items-center justify-between gap-3">
      <div class="text-sm"><slot name="back" /></div>
      <div class="flex flex-wrap items-center gap-2">
        <slot name="actions" />
        <button class="btn btn-outline btn-sm" type="button" @click="print(false)"><Printer :size="16" /> Print</button>
        <button class="btn btn-primary btn-sm" type="button" data-test="download-pdf" @click="print(true)"><Download :size="16" /> Download PDF</button>
      </div>
    </div>
    <p class="no-print mb-4 text-xs text-muted">Download PDF opens your browser's print window: choose <strong>Save as PDF</strong>. You can come back and download it again at any time.</p>
    <slot name="above" />
    <DocumentPaper v-bind="paper"><slot /></DocumentPaper>
    <Teleport to="body">
      <div class="doc-print-root" aria-hidden="true"><DocumentPaper v-bind="paper"><slot /></DocumentPaper></div>
    </Teleport>
  </div>
</template>
