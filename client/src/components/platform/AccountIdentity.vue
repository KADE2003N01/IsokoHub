<script setup>
// One account's identity, always in the same order:
//   Name · Account ID · Email · Status · Joined
// The internal database number (#id) is deliberately never shown.
import { stamp } from "../../lib/format.js";
import Badge from "./Badge.vue";

defineProps({
  name: { type: String, default: "" },
  accountId: { type: String, default: "" },
  email: { type: String, default: "" },
  status: { type: String, default: "" },
  joined: { type: [String, Date], default: null },
  /** "lg" for a page header, "sm" for cards, lists and drawers. */
  size: { type: String, default: "sm" },
});

const date = (d) => (d ? stamp(d) : "");
</script>

<template>
  <div class="min-w-0">
    <component :is="size === 'lg' ? 'h1' : 'p'" class="truncate" :class="size === 'lg' ? 'display text-2xl font-semibold' : 'font-semibold'">{{ name }}</component>
    <p v-if="accountId" class="font-mono text-xs text-muted" :class="size === 'lg' && 'mt-0.5'">Account ID: <span class="font-semibold text-ink">{{ accountId }}</span></p>
    <p v-if="email" class="truncate text-ink-2" :class="size === 'lg' ? 'text-sm' : 'text-xs'">{{ email }}</p>
    <div v-if="status || $slots.default" class="flex flex-wrap gap-1.5" :class="size === 'lg' ? 'mt-2' : 'mt-1'">
      <Badge v-if="status" :value="status" />
      <slot />
    </div>
    <p v-if="joined" class="text-xs text-muted" :class="size === 'lg' ? 'mt-2' : 'mt-1'">Joined {{ date(joined) }}</p>
  </div>
</template>
