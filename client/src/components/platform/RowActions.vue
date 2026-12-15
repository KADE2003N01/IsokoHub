<script setup>
// The actions of one row (or card), laid out for the screen:
//   desktop (≥ lg): EVERY action as its own icon button, no ⋯ menu
//   tablet (sm–lg): the first primary action as an icon; the rest under ⋯
//   phone  (< sm):  one ⋯ button (44×44) opening a sheet with icons and names
//   (a row with only ONE action shows that action itself, at every size)
// Which actions exist is still decided by the page (permissions and record status), exactly as
// before: pass only the actions this person may use, or { show: false } to leave one out.
// action: { kind, label?, primary?, danger?, disabled?, hint?, to?, run?, show? }
import { computed } from "vue";
import ActionButton from "./ActionButton.vue";
import ActionMenu from "./ActionMenu.vue";
import { useScreen } from "../../composables/useScreen.js";

const props = defineProps({
  actions: { type: Array, default: () => [] },
  /** the row's name, used in "More actions for …" */
  label: { type: String, default: "" },
  align: { type: String, default: "center" },
});
const screen = useScreen();
const list = computed(() => props.actions.filter((a) => a && a.show !== false));
const shown = computed(() => {
  // A single action is shown as it is, at every size: a ⋯ menu holding one item is an extra tap.
  if (list.value.length === 1) return list.value;
  if (screen.phone) return [];
  const primary = list.value.filter((a) => a.primary);
  if (screen.tablet) return primary.slice(0, 1);
  // Desktop: every action is on the row, no ⋯ (the main ones first, in the page's order).
  return [...primary, ...list.value.filter((a) => !a.primary)];
});
const rest = computed(() => list.value.filter((a) => !shown.value.includes(a)));
</script>

<template>
  <div v-if="list.length" class="flex items-center gap-1" :class="align === 'end' ? 'justify-end' : align === 'start' ? 'justify-start' : 'justify-center'">
    <ActionButton v-for="(a, i) in shown" :key="`${a.kind}-${i}`" :action="a" />
    <ActionMenu :items="rest" :label="label" />
  </div>
  <span v-else class="text-muted" aria-label="No actions">—</span>
</template>
