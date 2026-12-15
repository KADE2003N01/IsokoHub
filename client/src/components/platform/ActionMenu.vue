<script setup>
// The ⋯ ("More actions") menu. Each item shows its icon AND its name.
// - Mouse / desktop: a small menu under the button, kept inside the window.
// - Phones and touch screens: a sheet from the bottom of the screen, full width, rows 48px tall.
// Drawn on <body>, so tables and drawers can't cut it off. Keyboard: Enter/Space/↓ open,
// ↑/↓/Home/End move, Esc closes and returns focus to the ⋯ button.
// items: the same action objects as ActionButton ({ kind, label?, danger?, disabled?, hint?, to?, run? }).
import { computed, nextTick, onBeforeUnmount, ref, useId } from "vue";
import { useRouter } from "vue-router";
import { actionLook, ACTIONS } from "../../lib/actionIcons.js";
import { useScreen } from "../../composables/useScreen.js";

const props = defineProps({
  items: { type: Array, default: () => [] },
  /** name of the row, for screen readers: "More actions for Jane" */
  label: { type: String, default: "" },
});
const router = useRouter();
const screen = useScreen();
const id = useId();
const open = ref(false);
const btn = ref(null);
const menu = ref(null);
const pos = ref({ left: 0, top: 0 });
const sheet = computed(() => screen.phone || screen.touch);
const rows = computed(() => props.items.map((a) => ({ a, ...actionLook(a) })));
const More = ACTIONS.more.icon;

function place() {
  const r = btn.value.getBoundingClientRect();
  const w = 232;
  const h = Math.min(rows.value.length * 40 + 12, window.innerHeight - 16);
  const left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
  const below = r.bottom + 4 + h <= window.innerHeight - 8;
  pos.value = { left, top: below ? r.bottom + 4 : Math.max(8, r.top - 4 - h) };
}
async function show(focusLast = false) {
  if (!rows.value.length) return;
  if (!sheet.value) place();
  open.value = true;
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("resize", close);
  window.addEventListener("scroll", onScroll, true);
  await nextTick();
  focusItem(focusLast ? rows.value.length - 1 : 0);
}
function close(returnFocus = false) {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener("pointerdown", outside, true);
  window.removeEventListener("resize", close);
  window.removeEventListener("scroll", onScroll, true);
  if (returnFocus === true) btn.value?.focus();
}
const onScroll = (e) => { if (!menu.value?.contains(e.target)) close(); };
const outside = (e) => { if (!menu.value?.contains(e.target) && !btn.value?.contains(e.target)) close(); };
onBeforeUnmount(() => close());

const items = () => [...(menu.value?.querySelectorAll("[role=menuitem]:not([aria-disabled=true])") || [])];
function focusItem(i) {
  const list = items();
  list[(i + list.length) % list.length]?.focus();
}
function onKey(e) {
  const list = items();
  const at = list.indexOf(document.activeElement);
  if (e.key === "ArrowDown") focusItem(at + 1);
  else if (e.key === "ArrowUp") focusItem(at - 1);
  else if (e.key === "Home") focusItem(0);
  else if (e.key === "End") focusItem(list.length - 1);
  else if (e.key === "Escape") close(true);
  else if (e.key === "Tab") close();
  else return;
  e.preventDefault();
}
function choose(row) {
  if (row.a.disabled) return;
  close(true);
  if (row.a.to) router.push(row.a.to);
  else row.a.run?.();
}
</script>

<template>
  <button
    v-if="rows.length"
    ref="btn"
    type="button"
    class="ab"
    :aria-label="label ? `More actions for ${label}` : 'More actions'"
    title="More actions"
    aria-haspopup="menu"
    :aria-expanded="open"
    :aria-controls="open ? id : undefined"
    @click="open ? close() : show()"
    @keydown.down.prevent="show()"
    @keydown.up.prevent="show(true)"
  >
    <More class="h-[18px] w-[18px]" aria-hidden="true" />
  </button>
  <Teleport to="body">
    <div v-if="open && sheet" class="fixed inset-0 z-[74] bg-black/40" aria-hidden="true" />
    <div
      v-if="open"
      :id="id"
      ref="menu"
      role="menu"
      :aria-label="label ? `Actions for ${label}` : 'Actions'"
      class="fixed z-[75] overflow-y-auto border border-line bg-card text-left text-sm text-ink shadow-xl"
      :class="sheet ? 'inset-x-0 bottom-0 max-h-[75vh] rounded-t-2xl px-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2' : 'w-[232px] rounded-xl p-1.5'"
      :style="sheet ? undefined : { left: `${pos.left}px`, top: `${pos.top}px`, maxHeight: `calc(100vh - 16px)` }"
      @keydown="onKey"
    >
      <div v-if="sheet" class="mx-auto mb-2 h-1 w-10 rounded-full bg-line-2" aria-hidden="true" />
      <p v-if="sheet && label" class="truncate px-3 pb-2 text-xs font-semibold uppercase tracking-wide text-muted">{{ label }}</p>
      <button
        v-for="(r, i) in rows"
        :key="i"
        type="button"
        role="menuitem"
        tabindex="-1"
        :aria-disabled="r.a.disabled || undefined"
        class="flex w-full items-center gap-3 rounded-lg px-3 text-left outline-none focus-visible:bg-paper-2"
        :class="[sheet ? 'min-h-12 text-[0.95rem]' : 'min-h-9', r.a.disabled ? 'cursor-not-allowed opacity-50' : 'hover:bg-paper-2', r.danger ? 'text-danger' : '']"
        @click="choose(r)"
      >
        <component :is="r.icon" v-if="r.icon" class="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
        <span v-else class="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
        <span class="min-w-0 flex-1">
          <span class="block font-medium">{{ r.label }}</span>
          <span v-if="r.a.disabled && r.a.hint" class="block text-xs text-muted">{{ r.a.hint }}</span>
        </span>
      </button>
      <button v-if="sheet" type="button" class="mt-1 flex min-h-12 w-full items-center justify-center rounded-lg font-semibold text-ink-2 hover:bg-paper-2" @click="close(true)">Cancel</button>
    </div>
  </Teleport>
</template>
