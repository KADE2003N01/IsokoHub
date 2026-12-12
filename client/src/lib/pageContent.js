// Photos, videos and text blocks placed on the public pages (Admin Portal → Website → Page content).
// Loaded once at start-up, like site images. If the request fails, every spot is empty and the
// pages look exactly as they do without this feature.
import { ref } from "vue";
import api from "../composables/useApi.js";

const spots = ref({});
let loading = null;

export function loadPageContent(force = false) {
  if (loading && !force) return loading;
  loading = api
    .get("/page-content")
    .then(({ data }) => {
      spots.value = data?.spots && typeof data.spots === "object" ? data.spots : {};
    })
    .catch(() => {})
    .finally(() => {
      if (force) loading = null;
    });
  return loading;
}

/** Today in the visitor's own time zone, as YYYY-MM-DD. */
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** True when a block's optional date window includes `day`. */
export const inWindow = (b, day = today()) => (!b.from || b.from <= day) && (!b.until || b.until >= day);

/** The blocks to show in one spot right now (in preview: every draft block, hidden ones too). */
export const spotBlocks = (spot) => (previewing.value ? previewBlocks(spot) : (spots.value[spot] || []).filter((b) => inWindow(b)));

// ── Preview of unpublished changes on the real pages ────────────────────────────────────
// The editor (Admin Portal → Website → Page content) keeps its draft in this browser's
// localStorage. A tab opened with ?preview=draft shows that draft instead of the published
// blocks, with Edit / Hide / Remove on each block. Changes made here are written back to the
// same draft, and the editor tab picks them up. Nothing leaves this browser until the editor
// publishes, so a visitor (or anyone given the link) only ever sees the published page.
export const DRAFT_KEY = "isoko-site-draft";
export const FOCUS_KEY = "isoko-site-focus";
const MODE_KEY = "isoko-site-preview";
export const previewing = ref(false);
const draft = ref(null); // { base, at, raw: { spot: [block] }, media: { id: { kind, url, poster } } }

export function readDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    return d && d.raw && typeof d.raw === "object" && d.media && typeof d.media === "object" ? d : null;
  } catch {
    return null;
  }
}
function previewBlocks(spot) {
  const d = draft.value;
  return (d?.raw?.[spot] || []).map((b) => ({ ...b, media: (b.media || []).map((id) => d.media[id]).filter(Boolean) }));
}

/** Called once at start-up: turns preview mode on for this tab when asked to. */
export function initPreview() {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get("preview") === "draft") sessionStorage.setItem(MODE_KEY, "1"); // main.js drops it from the address
    if (sessionStorage.getItem(MODE_KEY) !== "1") return;
  } catch {
    return;
  }
  draft.value = readDraft();
  if (!draft.value) return exitPreview();
  previewing.value = true;
  window.addEventListener("storage", (e) => {
    if (e.key === DRAFT_KEY && previewing.value) draft.value = readDraft() || draft.value;
  });
}
export function exitPreview() {
  try {
    sessionStorage.removeItem(MODE_KEY);
  } catch {
    /* ignore */
  }
  previewing.value = false;
}

/** Hide, show or remove a block in the draft (from the preview). Returns false if it's gone. */
export function changeDraftBlock(id, kind) {
  const d = readDraft() || draft.value;
  if (!d) return false;
  for (const list of Object.values(d.raw)) {
    const i = (list || []).findIndex((b) => b.id === id);
    if (i < 0) continue;
    if (kind === "remove") list.splice(i, 1);
    else list[i].show = kind === "show";
    d.at = Date.now();
    draft.value = d;
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    } catch {
      /* storage full or blocked: the change shows here only */
    }
    return true;
  }
  return false;
}
/** Asks the editor tab to open a block. */
export function focusInEditor(id) {
  try {
    localStorage.setItem(FOCUS_KEY, JSON.stringify({ id, at: Date.now() }));
  } catch {
    /* ignore */
  }
}
