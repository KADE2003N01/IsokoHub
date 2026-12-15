<script setup>
// One icon-only action button with a tooltip on hover AND keyboard focus (never needed on
// touch: phones get the ⋯ menu with icons and text instead). The name is always available
// to screen readers through aria-label.
// action: { kind, label?, danger?, disabled?, hint? (why it's disabled), to? (a link), run? }
// `labelled`: icon AND name in a normal button (page-level and workflow actions, where the
// words matter). Rows in tables use the icon-only form through RowActions.
import { computed, ref } from "vue";
import { actionLook } from "../../lib/actionIcons.js";

const props = defineProps({ action: { type: Object, required: true }, labelled: Boolean });
const emit = defineEmits(["click"]);
const look = computed(() => actionLook(props.action));
const tip = computed(() => (props.action.disabled && props.action.hint ? `${look.value.label}: ${props.action.hint}` : look.value.label));

// The tooltip is drawn on <body> so a table's scroll box can't cut it off.
const el = ref(null);
const pos = ref(null);
function show() {
  if (props.labelled && !(props.action.disabled && props.action.hint)) return; // the name is already on it
  const r = el.value?.$el?.getBoundingClientRect?.() || el.value?.getBoundingClientRect?.();
  if (!r) return;
  const above = r.top > 44;
  pos.value = { left: Math.min(Math.max(r.left + r.width / 2, 70), window.innerWidth - 70), top: above ? r.top - 8 : r.bottom + 8, above };
}
const hide = () => (pos.value = null);
function click(e) {
  hide();
  if (props.action.disabled) return e.preventDefault();
  props.action.run?.(e);
  emit("click", e);
}
</script>

<template>
  <component
    :is="action.to && !action.disabled ? 'RouterLink' : 'button'"
    ref="el"
    :to="action.to && !action.disabled ? action.to : undefined"
    :type="action.to ? undefined : 'button'"
    :class="labelled ? ['btn btn-sm abl', look.danger ? 'abl-danger' : 'btn-outline'] : ['ab', look.danger ? 'ab-danger' : '']"
    :aria-label="labelled ? undefined : tip"
    :aria-description="labelled && action.disabled && action.hint ? action.hint : undefined"
    :aria-disabled="action.disabled || undefined"
    @mouseenter="show"
    @mouseleave="hide"
    @focus="show"
    @blur="hide"
    @click="click"
  >
    <template v-if="labelled">
      <component :is="look.icon" v-if="look.icon" class="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{{ look.label }}</span>
    </template>
    <component :is="look.icon" v-else-if="look.icon" class="h-[18px] w-[18px]" aria-hidden="true" />
    <span v-else class="px-1 text-xs font-semibold">{{ look.label }}</span>
  </component>
  <Teleport to="body">
    <span
      v-if="pos"
      role="tooltip"
      class="pointer-events-none fixed z-[75] max-w-[14rem] -translate-x-1/2 rounded-md bg-[#193B50] px-2 py-1 text-center text-xs font-medium text-white shadow-lg"
      :class="pos.above ? '-translate-y-full' : ''"
      :style="{ left: `${pos.left}px`, top: `${pos.top}px` }"
    >{{ tip }}</span>
  </Teleport>
</template>
