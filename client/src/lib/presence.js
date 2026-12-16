// Presence heartbeat: tells the server this browser is still here, so others see a green dot.
// The server decides who is online (services/presence.js); this file only reports.
//
//   - One random device id per browser profile (localStorage); the server stores only a hash.
//   - One tab per account and channel sends the beats (Web Locks leader). If it closes, another
//     open tab takes over. Without Web Locks every tab beats; the server throttles writes.
//   - No beats after 5 minutes without any interaction in any tab (idle), or while hidden and
//     idle; the first interaction after that beats at once.
//   - Sign-out ends the device right away; closing the last tab sends a "leave" beacon.
import { API_BASE_URL } from "./urls.js";

const BEAT_MS = 30_000;
const TICK_MS = 5_000;
const IDLE_MS = 5 * 60_000;
const TAB_FRESH_MS = 25_000;
const DEVICE_KEY = "isoko-device-id";
const ACTIVE_KEY = "isoko-presence-active";

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage full or blocked */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

/** This browser profile's random device id (created once). */
export function deviceId() {
  let id = store.get(DEVICE_KEY);
  if (!id || !/^[A-Za-z0-9_-]{22,64}$/.test(id)) {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    store.set(DEVICE_KEY, id);
  }
  return id;
}

// ── Activity, shared by every tab of this browser ─────────────────────────────────────────────
let lastLocalActive = Date.now();
let activityBound = false;
function markActive() {
  const now = Date.now();
  if (now - lastLocalActive < 10_000) return; // write at most every 10 s
  lastLocalActive = now;
  store.set(ACTIVE_KEY, String(now));
}
function bindActivity() {
  if (activityBound) return;
  activityBound = true;
  lastLocalActive = 0;
  markActive();
  for (const ev of ["pointerdown", "keydown", "wheel", "touchstart", "focus"]) window.addEventListener(ev, markActive, { passive: true });
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && markActive());
}
const lastActive = () => Math.max(lastLocalActive, Number(store.get(ACTIVE_KEY)) || 0);
const isActive = () => Date.now() - lastActive() < IDLE_MS;

/**
 * Starts reporting presence for one signed-in account. Returns stop({ end }) — `end: true` on
 * sign-out ends the device on the server now.
 *   channel  "MARKETPLACE" | "PLATFORM"
 *   userId   the signed-in account (scopes the leader lock and the tab list)
 *   send     async (path, body) => response data   (the channel's authenticated client)
 */
export function startPresence({ channel, userId, send }) {
  if (typeof window === "undefined" || !userId) return () => {};
  bindActivity();
  const scope = `${channel}:${userId}`;
  const tabsKey = `isoko-presence-tabs:${scope}`;
  const ticketKey = `isoko-presence-ticket:${scope}`;
  const tabId = Math.random().toString(36).slice(2);
  const leaveUrl = `${API_BASE_URL}/presence/leave`;
  let stopped = false;
  let leading = false;
  let lastBeat = 0;
  let wasIdle = false;
  let inFlight = false;
  let releaseLock = null;
  let timer = null;

  // ── This tab's entry in the list of open tabs (to know which tab is the last one) ──
  const readTabs = () => { try { return JSON.parse(store.get(tabsKey) || "{}"); } catch { return {}; } };
  function touchTab() {
    const tabs = readTabs();
    const now = Date.now();
    for (const [k, t] of Object.entries(tabs)) if (now - t > TAB_FRESH_MS * 4) delete tabs[k];
    tabs[tabId] = now;
    store.set(tabsKey, JSON.stringify(tabs));
  }
  function dropTab() {
    const tabs = readTabs();
    delete tabs[tabId];
    const others = Object.values(tabs).some((t) => Date.now() - t < TAB_FRESH_MS);
    if (Object.keys(tabs).length) store.set(tabsKey, JSON.stringify(tabs));
    else store.del(tabsKey);
    return others;
  }

  async function beat() {
    if (inFlight || stopped) return;
    inFlight = true;
    try {
      const data = await send("/presence/beat", { deviceId: deviceId() });
      lastBeat = Date.now();
      if (data?.ticket) store.set(ticketKey, data.ticket);
    } catch {
      lastBeat = Date.now() - BEAT_MS + 10_000; // failed: try again in about 10 s
    } finally {
      inFlight = false;
    }
  }

  function tick() {
    if (stopped) return;
    touchTab();
    if (!leading) return;
    const active = isActive();
    if (!active) {
      wasIdle = true;
      return;
    }
    if (wasIdle || Date.now() - lastBeat >= BEAT_MS) {
      wasIdle = false;
      beat();
    }
  }

  function onPageHide() {
    if (stopped) return;
    const othersOpen = dropTab();
    const ticket = store.get(ticketKey);
    if (!othersOpen && ticket && navigator.sendBeacon) {
      try {
        navigator.sendBeacon(leaveUrl, new Blob([ticket], { type: "text/plain" }));
      } catch { /* the device simply times out instead */ }
    }
  }
  function onPageShow(e) {
    if (e.persisted && !stopped) { touchTab(); lastBeat = 0; tick(); }
  }
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);

  // ── Leader election ──
  if (navigator.locks?.request) {
    navigator.locks.request(`isoko-presence:${scope}`, () => new Promise((resolve) => {
      if (stopped) return resolve();
      leading = true;
      releaseLock = resolve;
      lastBeat = 0;
      tick();
    })).catch(() => { leading = true; });
  } else {
    leading = true;
  }

  touchTab();
  tick();
  timer = setInterval(tick, TICK_MS);

  return function stop({ end = false } = {}) {
    if (stopped) return Promise.resolve();
    stopped = true;
    clearInterval(timer);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    dropTab();
    leading = false;
    releaseLock?.();
    if (!end) return Promise.resolve();
    store.del(ticketKey);
    return Promise.resolve(send("/presence/end", { deviceId: deviceId() })).catch(() => {});
  };
}
