// Online status for the people shown in an Admin Portal table.
//   - Starts from the `presence` each list row already carries (read with the list).
//   - Refreshes the rows on screen every 30 s while the page is visible (GET /platform/presence,
//     at most 100 ids a request; the server leaves out accounts this person may not see).
//   - Turns a dot grey on its own when its online window passes without a newer status, so a
//     closed browser never stays green between refreshes.
// Server times are converted to this browser's clock on arrival, so a wrong clock doesn't matter.
import { reactive, ref, watch, onMounted, onBeforeUnmount } from "vue";
import platformApi from "../lib/platformApi.js";

const REFRESH_MS = 30_000;
const TICK_MS = 15_000;
const CHUNK = 100;

function entry(p, arrivedAt) {
  if (!p) return null;
  const serverNow = p.online && p.lastSeenAt ? new Date(p.lastSeenAt).getTime() : null;
  const until = p.online && p.onlineUntil && serverNow ? arrivedAt + (new Date(p.onlineUntil).getTime() - serverNow) : null;
  return {
    online: !!p.online && !!until,
    until,
    // when the window passes: last seen = the last beat (the window starts at the last beat)
    lastBeatLocal: until ? until - 90_000 : null,
    lastSeenAt: p.online ? null : p.lastSeenAt || null,
  };
}

/**
 * rows()  the rows on screen (reactive getter)
 * idOf    row -> account id;  presenceOf  row -> the row's `presence` from the list
 */
export function usePresence(rows, idOf = (r) => r.id, presenceOf = (r) => r.presence) {
  const byId = reactive({});
  const now = ref(Date.now());
  let tick;
  let refresh;
  let seq = 0;

  // Each row's own `presence` is read once, when it first appears (fresh from the server); a
  // row shown again later (paging back) never overrides a newer refresh.
  const seen = new WeakSet();
  watch(rows, (list) => {
    const at = Date.now();
    for (const r of list || []) {
      const p = presenceOf(r);
      if (!p || seen.has(p)) continue;
      seen.add(p);
      const id = idOf(r);
      const e = entry(p, at);
      if (id && e) byId[id] = e;
    }
  }, { immediate: true });

  async function load() {
    if (document.visibilityState !== "visible") return;
    const ids = [...new Set((rows() || []).map(idOf).filter(Boolean))];
    if (!ids.length) return;
    const mine = ++seq;
    for (let i = 0; i < ids.length; i += CHUNK) {
      try {
        const { data } = await platformApi.get("/presence", { params: { ids: ids.slice(i, i + CHUNK).join(",") } });
        if (mine !== seq) return;
        const at = Date.now();
        for (const [id, p] of Object.entries(data.presence || {})) byId[id] = entry(p, at);
      } catch { /* keep what we have; the dots still expire on their own */ }
    }
  }

  const onVisible = () => document.visibilityState === "visible" && load();
  onMounted(() => {
    tick = setInterval(() => (now.value = Date.now()), TICK_MS);
    refresh = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", onVisible);
  });
  onBeforeUnmount(() => {
    clearInterval(tick);
    clearInterval(refresh);
    document.removeEventListener("visibilitychange", onVisible);
  });

  /** { online, lastSeenAt } for the account, or null when unknown. Reactive on `now`. */
  function status(id) {
    const e = byId[id];
    if (!e) return null;
    if (e.online && now.value < e.until) return { online: true, lastSeenAt: null };
    if (e.online) return { online: false, lastSeenAt: new Date(e.lastBeatLocal) };
    return { online: false, lastSeenAt: e.lastSeenAt };
  }

  return { status, now, refresh: load };
}
