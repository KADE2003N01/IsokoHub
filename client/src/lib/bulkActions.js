// Do the same action to several people at once (delete, suspend, reinstate…).
// One confirmation window, one reason and (when needed) one two-factor code for the whole
// group; then each person goes to the server separately, exactly as if done one by one:
// the server checks permissions for each, and each gets its own audit record with the reason.
// If two-factor runs out part-way (a fresh code is valid for 2 minutes) it is asked again.
import { ref, computed, reactive } from "vue";
import { runAction, withStepUp, platformError } from "./platformActions.js";

/**
 * @param items   the selected rows
 * @param run     (item, values) => request for ONE item
 * @param name    (item) => display name, for the results
 * Resolves null when cancelled, else { done: [...items], failed: [{ item, error }], stopped }.
 */
export function runBulk({ items, run, name = (i) => i.name, title, body, confirmLabel, danger = false, reason = true }) {
  const list = [...items];
  const names = list.slice(0, 6).map(name).join(", ") + (list.length > 6 ? ` and ${list.length - 6} more` : "");
  return runAction({
    title,
    body: `${body}\n\nSelected (${list.length}): ${names}.`,
    confirmLabel,
    danger,
    reason,
    request: async (values) => {
      const done = [];
      const failed = [];
      let stopped = false;
      for (const item of list) {
        try {
          await withStepUp(() => run(item, values));
          done.push(item);
        } catch (e) {
          if (e?.cancelled) {
            stopped = true; // two-factor was cancelled: leave the rest untouched
            break;
          }
          failed.push({ item, error: platformError(e) });
        }
      }
      return { done, failed, stopped, untouched: list.length - done.length - failed.length };
    },
  });
}

/** Shows the outcome of runBulk as toasts. `verb`: "Deleted", "Suspended"… */
export function reportBulk(toast, res, verb, name = (i) => i.name, noun = ["account", "accounts"]) {
  if (!res) return;
  if (res.done.length) toast.success(`${verb} ${res.done.length} ${res.done.length === 1 ? noun[0] : noun[1]}.`);
  if (res.failed.length) {
    const first = res.failed.slice(0, 3).map((f) => `${name(f.item)}: ${f.error}`).join(" · ");
    toast.error(`${first}${res.failed.length > 3 ? ` · and ${res.failed.length - 3} more` : ""}`, `${res.failed.length} not done`);
  }
  if (res.stopped) toast.warning(`Stopped: ${res.untouched} left unchanged because two-factor was cancelled.`);
}

/**
 * Ticked rows of a table. Ticks survive paging and searching (the bar says how many are
 * ticked), and are cleared after an action or with "Clear".
 * `rows`: () => the rows on screen; `selectable`: (row) => may it be ticked.
 */
export function useSelection(rows, { key = (r) => r.id, selectable = () => true } = {}) {
  const picked = ref(new Map());
  const pageRows = computed(() => (rows() || []).filter(selectable));
  const has = (r) => picked.value.has(key(r));
  function toggle(r) {
    const m = new Map(picked.value);
    m.has(key(r)) ? m.delete(key(r)) : m.set(key(r), r);
    picked.value = m;
  }
  const allOnPage = computed(() => pageRows.value.length > 0 && pageRows.value.every(has));
  const someOnPage = computed(() => !allOnPage.value && pageRows.value.some(has));
  function togglePage() {
    const m = new Map(picked.value);
    const on = !allOnPage.value;
    for (const r of pageRows.value) on ? m.set(key(r), r) : m.delete(key(r));
    picked.value = m;
  }
  const clear = () => (picked.value = new Map());
  return reactive({
    items: computed(() => [...picked.value.values()]),
    count: computed(() => picked.value.size),
    has,
    toggle,
    allOnPage,
    someOnPage,
    togglePage,
    clear,
  });
}
