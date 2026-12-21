// Admin Portal: whether figures include IsokoHub demo data (the 50 demo shops and their accounts).
// The server leaves demo data out by default and honours includeDemo only for the Owner; this
// keeps the Owner's choice for the browser tab (sessionStorage), never across sessions.
import { ref, watch } from "vue";

const KEY = "isokohub.includeDemo";
const read = () => {
  try {
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};
const includeDemo = ref(read());
watch(includeDemo, (v) => {
  try {
    if (v) sessionStorage.setItem(KEY, "1");
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode: keep it in memory only */
  }
});

export function useDemoScope() {
  /** Query parameters to send: nothing unless the Owner chose to include demo data. */
  const demoParams = () => (includeDemo.value ? { includeDemo: 1 } : {});
  return { includeDemo, demoParams };
}
