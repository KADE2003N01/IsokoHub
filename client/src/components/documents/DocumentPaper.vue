<script setup>
// The paper of every IsokoHub document: header (type, reference, generation time, status), an
// optional "simulated" band and watermark, the body, and the not-an-EBM-invoice footer.
import { kigali } from "../../lib/documents.js";
defineProps({
  title: { type: String, required: true },
  reference: { type: String, required: true }, // order reference, or the period for a report
  generatedAt: { type: [String, Date], required: true },
  status: { type: String, default: "" },
  band: { type: String, default: "" }, // e.g. "SIMULATED — no money was moved"
  watermark: { type: String, default: "" },
});
</script>

<template>
  <article class="relative overflow-hidden rounded-xl border border-line bg-card p-5 text-ink sm:p-10 print:rounded-none print:border-0 print:p-0">
    <div v-if="watermark" class="doc-watermark" aria-hidden="true">{{ watermark }}</div>
    <header class="relative flex flex-wrap items-start justify-between gap-4 border-b-2 border-ink pb-4">
      <div>
        <p class="text-xl font-bold tracking-tight">IsokoHub</p>
        <p class="text-xs text-muted">Local shops and businesses · Rwanda</p>
      </div>
      <div class="text-left sm:text-right">
        <h1 class="text-2xl font-bold" data-test="doc-title">{{ title }}</h1>
        <p class="font-mono text-sm font-semibold" data-test="doc-ref">{{ reference }}</p>
        <p v-if="status" class="text-sm">Status: <span class="font-semibold" data-test="doc-status">{{ status }}</span></p>
        <p class="text-xs text-muted">Generated {{ kigali(generatedAt) }} (Kigali time)</p>
      </div>
    </header>
    <p v-if="band" class="doc-keep relative mt-4 rounded-md border-2 border-brand-orange bg-honey-soft px-4 py-2 text-center text-sm font-bold uppercase tracking-wide text-[#8a4d06]" data-test="doc-band">{{ band }}</p>
    <div class="relative mt-6 space-y-6 text-sm"><slot /></div>
    <footer class="doc-keep relative mt-8 border-t border-line pt-3 text-xs text-muted">
      <p class="font-semibold text-ink-2" data-test="doc-not-ebm">This document is a record from IsokoHub. It is not an EBM tax invoice.</p>
      <p class="mt-0.5">{{ title }} · {{ reference }} · Generated {{ kigali(generatedAt) }} (Kigali time)</p>
    </footer>
  </article>
</template>
