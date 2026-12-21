<script setup>
// One loading / empty / error wrapper for every page (plan 2.1 PageState). In the preview the
// state comes from the toolbar's "Page state" control so each page's states can be inspected.
import { pv } from "../store.js";
import { AlertTriangle, RotateCw } from "lucide-vue-next";
defineProps({ emptyTitle: String, emptyText: String, emptyIcon: Object, skeleton: { type: Number, default: 4 } });
</script>

<template>
  <div v-if="pv.state === 'loading'" aria-busy="true" aria-live="polite">
    <p class="sr-only">Loading…</p>
    <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div v-for="i in 4" :key="i" class="skeleton h-24 rounded-2xl" />
    </div>
    <div class="mt-4 space-y-3">
      <div v-for="i in skeleton" :key="i" class="skeleton h-16 rounded-xl" />
    </div>
  </div>
  <div v-else-if="pv.state === 'error'" role="alert" class="rounded-2xl border border-danger/30 bg-danger-soft p-6 text-center">
    <AlertTriangle class="mx-auto h-8 w-8 text-danger" aria-hidden="true" />
    <p class="mt-2 font-semibold text-danger">We couldn't load this page.</p>
    <p class="mt-1 text-sm text-ink-2">Check your connection and try again. Nothing you saved earlier was lost.</p>
    <button class="btn btn-outline mt-4" @click="pv.state = 'ready'"><RotateCw class="h-4 w-4" /> Retry</button>
  </div>
  <div v-else-if="pv.state === 'empty'" class="rounded-2xl border border-dashed border-line-2 bg-card px-6 py-12 text-center">
    <component :is="emptyIcon" v-if="emptyIcon" class="mx-auto h-10 w-10 text-[#159B83]" aria-hidden="true" />
    <p class="display mt-3 text-lg font-bold text-[#193B50]">{{ emptyTitle }}</p>
    <p class="mx-auto mt-1 max-w-md text-sm text-ink-2">{{ emptyText }}</p>
    <div class="mt-4 flex flex-wrap justify-center gap-2"><slot name="empty-actions" /></div>
  </div>
  <slot v-else />
</template>
