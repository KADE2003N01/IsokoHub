<script setup>
// Website → Page content: photos, videos and text blocks in the fixed spots of the public pages.
// Edits stay a draft in this browser tab until "Publish", which sends one page at a time (with a
// reason, the "website.content" unlock, audited). The preview uses the same component as the
// public pages (PageBlocks), so it shows exactly what visitors will see.
import OnOffSwitch from "../../../components/ui/OnOffSwitch.vue";
import ActionButton from "../../../components/platform/ActionButton.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from "vue";
import { useRoute } from "vue-router";
import platformApi from "../../../lib/platformApi.js";
import { runAction, withStepUp, platformError } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";
import { assetUrl } from "../../../lib/urls.js";
import { loadPageContent, inWindow, today, readDraft, DRAFT_KEY, FOCUS_KEY } from "../../../lib/pageContent.js";
import { stamp } from "../../../lib/format.js";
import LoadState from "../../../components/platform/LoadState.vue";
import PageBlocks from "../../../components/site/PageBlocks.vue";
import { cropImage, COMMON_RATIOS } from "../../../lib/imageCrop.js";

const toast = useToast();
const route = useRoute();
const data = ref(null);
const loading = ref(true);
const error = ref("");
const draft = ref({}); // spot -> blocks (media as library ids)
const pageKey = ref("home");
const sel = ref("");
const adding = ref("");
const view = ref("desk");
const showSpots = ref(true);
const libOpen = ref(false);
const publishing = ref(false); // a publish request is on its way to the server
const replaceAt = ref(-1); // in a row/slideshow: which item the next library pick replaces
const PUBLISH_TIMEOUT = 60_000;

const TYPES = {
  media: { label: "Photo or video", hint: "One picture or video, text over it", min: 1, max: 1 },
  split: { label: "Media + text", hint: "Picture or video beside text", min: 1, max: 1 },
  row: { label: "Row of 2–4", hint: "Photos or videos side by side", min: 2, max: 4 },
  slides: { label: "Slideshow", hint: "2–8 pictures that change by themselves", min: 2, max: 8 },
};
const SEG = {
  side: [["left", "Left"], ["right", "Right"]],
  width: [["full", "Full width"], ["centred", "Centred"]],
  height: [["short", "Short"], ["medium", "Medium"], ["tall", "Tall"]],
  crop: [["top", "Top"], ["center", "Middle"], ["bottom", "Bottom"]],
};

const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
/** Every spot of every page, as an array (so the template never has to create one). */
const fullDraft = (pages, spots) => Object.fromEntries(pages.flatMap((p) => Object.keys(p.spots)).map((k) => [k, clone(spots?.[k] || [])]));
const newId = () => "b_" + Math.random().toString(36).slice(2, 12).padEnd(10, "0");

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const { data: d } = await platformApi.get("/website/content");
    data.value = d;
    draft.value = fullDraft(d.pages, d.spots);
    restoreSaved(d);
    if (!d.pages.some((p) => p.key === pageKey.value)) pageKey.value = d.pages[0]?.key;
    await nextTick();
    if (route.query.block) focusBlock(String(route.query.block));
  } catch (e) {
    error.value = platformError(e);
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const page = computed(() => data.value?.pages.find((p) => p.key === pageKey.value));
const spotKeys = computed(() => Object.keys(page.value?.spots || {}));
const mediaById = computed(() => new Map((data.value?.media || []).map((m) => [m.id, m])));
const list = (spot) => draft.value[spot] || [];
const findBlock = (id) => {
  for (const spot of Object.keys(draft.value)) {
    const i = (draft.value[spot] || []).findIndex((b) => b.id === id);
    if (i >= 0) return { spot, i, b: draft.value[spot][i] };
  }
  return null;
};
const current = computed(() => (sel.value ? findBlock(sel.value) : null));

const norm = (spots, keys) => JSON.stringify(keys.map((k) => spots?.[k] || []));
const pageDirty = (p) => norm(draft.value, Object.keys(p.spots)) !== norm(data.value?.spots, Object.keys(p.spots));
const dirty = computed(() => (page.value ? pageDirty(page.value) : false));
const dirtyPages = computed(() => (data.value?.pages || []).filter(pageDirty));

/** Problems that would stop publishing, per block. */
function problems(b) {
  const t = TYPES[b.type];
  const out = [];
  const n = b.media.filter((id) => mediaById.value.has(id)).length;
  const missing = b.media.length - n;
  if (missing) out.push(missing === 1 ? "A photo or video in this block was deleted from the library. Replace it or remove it." : `${missing} photos or videos in this block were deleted from the library. Replace or remove them.`);
  else if (n < t.min) out.push(t.min === 1 ? "Choose a photo or video." : `Add at least ${t.min} photos or videos.`);
  if (b.button && !b.link) out.push(`Say where the “${b.button}” button goes.`);
  if (b.link && (!b.link.startsWith("/") || b.link.startsWith("//"))) out.push("The button link must start with / (a page on IsokoHub).");
  if (b.from && b.until && b.from > b.until) out.push("The start date is after the end date.");
  return out;
}
const pageProblems = computed(() => spotKeys.value.flatMap((k) => list(k).filter((b) => problems(b).length)));

/** A block with its media looked up, for the preview. */
const resolved = (b) => ({ ...b, media: b.media.map((id) => mediaById.value.get(id)).filter(Boolean) });
const previewBlocks = (spot) => list(spot).filter((b) => b.show).map(resolved);
const schedule = (b) => {
  if (!b.from && !b.until) return "";
  const f = (d) => new Date(`${d}T00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return b.from && b.until ? `${f(b.from)} – ${f(b.until)}` : b.from ? `from ${f(b.from)}` : `until ${f(b.until)}`;
};
const thumb = (b) => {
  const m = mediaById.value.get(b.media[0]);
  return m ? assetUrl(m.poster || m.url) : "";
};

/** What visitors see now, compared with the draft. */
const publishedBlock = (id) => {
  for (const l of Object.values(data.value?.spots || {})) {
    const b = (l || []).find((x) => x.id === id);
    if (b) return b;
  }
  return null;
};
function status(b) {
  const p = publishedBlock(b.id);
  if (!p) return { key: "new", label: "New", cls: "bg-[#e7eefc] text-[#2f5bb7]" };
  if (JSON.stringify(p) !== JSON.stringify(b)) return { key: "edited", label: "Edited", cls: "bg-[#fdf1dc] text-[#b7791f]" };
  return p.show ? { key: "live", label: "Live", cls: "bg-[#e3f4f0] text-[#0f7a66]" } : { key: "hidden", label: "Hidden", cls: "bg-paper-2 text-muted" };
}
/** Published blocks of a spot that the draft no longer has: they go when this page is published. */
const removedFrom = (spot) => (data.value?.spots?.[spot] || []).filter((b) => !findBlock(b.id));

// ── Editing ──────────────────────────────────────────────────────────────────────────────
function select(id) {
  sel.value = sel.value === id ? "" : id;
  adding.value = "";
  replaceAt.value = -1;
}
function toggleShow(b) {
  b.show = !b.show;
}
function removeAt(spot, i) {
  const [b] = list(spot).splice(i, 1);
  if (b && sel.value === b.id) sel.value = "";
  toast.success(publishedBlock(b?.id) ? "Block removed from the draft. It leaves the website when you publish (Restore brings it back)." : "Block removed.");
}
function restore(spot, b) {
  if (list(spot).length >= (data.value?.limits?.perSpot || 6)) return toast.error("This spot is full. Remove a block first.");
  list(spot).push(clone(b));
}
/** Undo every unpublished change to the selected block. */
function revertBlock() {
  const f = current.value;
  const p = f && publishedBlock(f.b.id);
  if (!p) return;
  draft.value[f.spot].splice(f.i, 1, clone(p));
  replaceAt.value = -1;
  toast.success("Block changes undone.");
}
function move(spot, i, d) {
  const l = list(spot);
  const j = i + d;
  if (j < 0 || j >= l.length) return;
  [l[i], l[j]] = [l[j], l[i]];
}
function addBlock(spot, type) {
  if (list(spot).length >= (data.value?.limits?.perSpot || 6)) return toast.error("This spot is full. Remove a block first.");
  const images = (data.value?.media || []).filter((m) => m.kind === "image").map((m) => m.id);
  const want = type === "row" ? 3 : type === "slides" ? 3 : 1;
  const b = {
    id: newId(), type, media: images.slice(0, want), caps: [], side: "left", width: "full",
    height: type === "row" ? "short" : "medium", crop: "center",
    title: type === "split" ? "Your title here" : "", text: type === "split" ? "Say something about this picture." : "",
    button: "", link: "", autoplay: true, show: true, from: "", until: "",
  };
  list(spot).push(b);
  sel.value = b.id;
  adding.value = "";
}
function removeBlock() {
  const f = current.value;
  if (!f) return;
  draft.value[f.spot].splice(f.i, 1);
  sel.value = "";
  toast.success("Block removed. Discard brings it back until you publish.");
}
function pick(id) {
  const b = current.value?.b;
  if (!b) return;
  const t = TYPES[b.type];
  if (t.max === 1) b.media = [id];
  else if (replaceAt.value >= 0 && replaceAt.value < b.media.length) {
    b.media.splice(replaceAt.value, 1, id);
    replaceAt.value = -1;
  } else if (b.media.length < t.max) b.media.push(id);
  else toast.error(`This block holds up to ${t.max}.`);
}
function unpick(i) {
  replaceAt.value = -1;
  const b = current.value.b;
  b.media.splice(i, 1);
  if (b.caps) b.caps.splice(i, 1);
}
function discard() {
  for (const k of spotKeys.value) draft.value[k] = clone(data.value.spots?.[k] || []);
  sel.value = "";
  toast.success("Changes on this page discarded.");
}

async function publish() {
  if (pageProblems.value.length) {
    // Open the first unfinished block and say exactly what it needs.
    const b = pageProblems.value[0];
    const where = page.value.spots[spotKeys.value.find((k) => list(k).includes(b))];
    sel.value = b.id;
    adding.value = "";
    toast.error(`“${b.title || TYPES[b.type].label}” (${where}): ${problems(b)[0]}${pageProblems.value.length > 1 ? ` ${pageProblems.value.length - 1} more block(s) also need attention.` : ""}`);
    await nextTick();
    document.querySelector("[data-block-editor]")?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const p = page.value;
  const spots = Object.fromEntries(spotKeys.value.map((k) => [k, list(k)]));
  const count = Object.values(spots).flat().filter((b) => b.show).length;
  let sent = false;
  const res = await runAction({
    title: `Publish: ${p.label}`,
    body: `Visitors will see ${count} block${count === 1 ? "" : "s"} on this page. Changes on other pages are not included.`,
    confirmLabel: "Publish",
    cancellable: true,
    timeoutMs: PUBLISH_TIMEOUT,
    reason: "optional",
    request: (v, opts) => send(() => ((sent = true), platformApi.put(`/website/pages/${p.key}`, { reason: v.reason, spots }, { signal: opts?.signal }))),
  });
  if (!res) return sent && recheck(p);
  data.value = res;
  for (const k of spotKeys.value) draft.value[k] = clone(res.spots?.[k] || []);
  if (sel.value && !findBlock(sel.value)) sel.value = "";
  loadPageContent(true); // this browser shows the new blocks straight away
  toast.success("Published. The page shows the new content now.");
}
async function send(fn) {
  publishing.value = true;
  try {
    return await fn();
  } finally {
    publishing.value = false;
  }
}
/**
 * After "Stop waiting" the server may or may not have saved the page. Reload what is live
 * (keeping every draft) and say which it was, so nothing is published twice or lost.
 */
async function recheck(p) {
  try {
    const { data: d } = await platformApi.get("/website/content");
    data.value = d;
    for (const k of Object.keys(fullDraft(d.pages, {}))) if (!draft.value[k]) draft.value[k] = [];
    if (!pageDirty(p)) {
      loadPageContent(true);
      toast.success(`${p.label} was published after all. The website shows your changes.`);
    } else toast.error(`${p.label} was not published. Your changes are still here: fix anything marked and publish again.`);
  } catch (e) {
    toast.error(`Stopped waiting. Couldn't check the website: ${platformError(e)} Reload the page before publishing again.`);
  }
}

/** Hide, show or remove one block on the live page right away, without publishing other edits. */
async function quickChange(id, kind) {
  const p = page.value;
  const spots = Object.fromEntries(spotKeys.value.map((k) => [k, clone(data.value.spots?.[k] || [])]));
  const k = Object.keys(spots).find((x) => spots[x].some((b) => b.id === id));
  if (!k) return toast.error("This block isn't on the website yet. Use Publish instead.");
  const i = spots[k].findIndex((b) => b.id === id);
  const name = spots[k][i].title || TYPES[spots[k][i].type].label;
  if (kind === "remove") spots[k].splice(i, 1);
  else spots[k][i].show = kind === "show";
  const verb = { hide: "Hide", show: "Show", remove: "Remove" }[kind];
  let sent = false;
  const res = await runAction({
    title: `${verb} on the website now: ${name}`,
    body: `Only this block changes on the live ${p.label} page (${p.spots[k]}). Your other unpublished edits stay as drafts.${kind === "remove" ? " The photos and videos stay in the library." : ""}`,
    confirmLabel: `${verb} now`,
    danger: kind === "remove",
    cancellable: true,
    timeoutMs: PUBLISH_TIMEOUT,
    reason: "optional",
    request: (v, opts) => send(() => ((sent = true), platformApi.put(`/website/pages/${p.key}`, { reason: v.reason, spots }, { signal: opts?.signal }))),
  });
  if (!res) {
    if (sent) {
      try {
        data.value = (await platformApi.get("/website/content")).data;
        toast.error("Stopped waiting. The page shows what is live now: check the block before trying again.");
      } catch {
        toast.error("Stopped waiting. Reload the page to see what is live.");
      }
    }
    return;
  }
  data.value = res;
  // Mirror the change in the draft; every other draft edit is kept.
  const f = findBlock(id);
  if (f) {
    if (kind === "remove") {
      draft.value[f.spot].splice(f.i, 1);
      if (sel.value === id) sel.value = "";
    } else f.b.show = kind === "show";
  }
  loadPageContent(true);
  toast.success(kind === "remove" ? "Removed from the website." : kind === "hide" ? "Hidden. Visitors no longer see this block." : "Visible on the website again.");
}

// ── Media library and uploads ────────────────────────────────────────────────────────────
const fileInput = ref(null);
const coverInput = ref(null);
const pendingVideo = ref(null);
const uploading = ref(null); // { name, pct }
let uploadCtl = null;
function cancelUpload() {
  uploadCtl?.abort();
}
const IMG = ["image/jpeg", "image/png", "image/webp"];
const VID = ["video/mp4", "video/webm"];
const MB = 1024 * 1024;
const mb = (n) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function chooseFile() {
  fileInput.value.value = "";
  fileInput.value.click();
}
async function fileChosen(e) {
  const picked = e.target.files?.[0];
  if (!picked) return;
  // Photos (not videos) can be adjusted first.
  const f = VID.includes(picked.type) ? picked : await cropImage(picked, { aspect: null, ratios: COMMON_RATIOS, title: "Adjust the photo", saveLabel: "Use photo" });
  if (!f) return;
  const lim = data.value.limits;
  if (VID.includes(f.type)) {
    if (f.size > lim.videoMB * MB) return toast.error(`Videos must be under ${lim.videoMB} MB. This one is ${mb(f.size)}.`);
    pendingVideo.value = f;
    return;
  }
  if (!IMG.includes(f.type)) return toast.error("Choose a JPG, PNG or WebP photo, or an MP4 or WebM video.");
  if (f.size > lim.photoMB * MB) return toast.error(`Photos must be under ${lim.photoMB} MB. This one is ${mb(f.size)}.`);
  upload(f, null);
}
function chooseCover() {
  coverInput.value.value = "";
  coverInput.value.click();
}
async function coverChosen(e) {
  const picked = e.target.files?.[0];
  if (!picked) return;
  const c = await cropImage(picked, { aspect: 16 / 9, ratios: COMMON_RATIOS, title: "Adjust the video cover", saveLabel: "Use cover" });
  if (!c) return;
  if (!IMG.includes(c.type)) return toast.error("The cover must be a JPG, PNG or WebP photo.");
  if (c.size > data.value.limits.photoMB * MB) return toast.error(`The cover photo must be under ${data.value.limits.photoMB} MB.`);
  const v = pendingVideo.value;
  pendingVideo.value = null;
  upload(v, c);
}
async function upload(file, cover) {
  const target = sel.value;
  try {
    // Ask for the two-factor code (if needed) BEFORE sending a large file.
    await withStepUp(() => platformApi.post("/website/check"));
    uploading.value = { name: file.name, pct: 0 };
    uploadCtl = new AbortController();
    const form = new FormData();
    form.append("name", file.name.replace(/\.[^.]+$/, ""));
    form.append("file", file);
    if (cover) form.append("poster", cover);
    const { data: d } = await withStepUp(() =>
      platformApi.post("/website/media", form, { signal: uploadCtl.signal, onUploadProgress: (ev) => ev.total && uploading.value && (uploading.value.pct = Math.round((ev.loaded / ev.total) * 100)) }),
    );
    const before = new Set((data.value.media || []).map((m) => m.id));
    data.value.media = d.media;
    const added = d.media.find((m) => !before.has(m.id));
    if (added && target && findBlock(target)) {
      sel.value = target;
      pick(added.id);
    }
    toast.success(`${file.name} added to the library.`);
  } catch (e) {
    if (e?.code === "ERR_CANCELED") {
      toast.success("Upload stopped.");
      // If the file had already arrived, it is in the library: show the library as it is.
      platformApi.get("/website/content").then(({ data: d }) => data.value && (data.value.media = d.media)).catch(() => {});
    }
    else if (!e?.cancelled) toast.error(`${file.name}: ${platformError(e)}`);
  } finally {
    uploading.value = null;
    uploadCtl = null;
  }
}
const inDraft = (id) => Object.values(draft.value).flat().some((b) => b.media.includes(id));
async function deleteMedia(m) {
  if (m.used || inDraft(m.id)) {
    const where = (m.usedIn || []).map((u) => `${u.pageLabel} › ${u.title || TYPES[u.type]?.label || "block"}`);
    return toast.error(`${m.name} is ${m.used ? "on the website" : "in a block you're editing"}${where.length ? ` (${[...new Set(where)].join("; ")})` : ""}. Press “Take out of blocks”, publish, then delete it.`);
  }
  const res = await runAction({
    title: `Delete from library: ${m.name}`,
    body: "The file is deleted from the server. It isn't used on any page.",
    confirmLabel: "Delete file",
    danger: true,
    reason: false,
    request: () => platformApi.post(`/website/media/${m.id}/delete`),
  });
  if (res) {
    data.value.media = res.media;
    toast.success("File deleted.");
  }
}

// ── Draft kept in this browser (survives a reload; shared with the preview tab) ─────────
const mediaMap = () => Object.fromEntries((data.value?.media || []).map((m) => [m.id, { kind: m.kind, url: m.url, poster: m.poster || null }]));
let lastWritten = "";
function saveDraft() {
  if (!data.value) return;
  const key = `${data.value.changedAt ?? ""}|${(data.value.media || []).length}|${JSON.stringify(draft.value)}`;
  if (key === lastWritten) return;
  lastWritten = key;
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ base: data.value.changedAt ?? null, at: Date.now(), raw: draft.value, media: mediaMap() }));
  } catch {
    /* storage full or blocked: the draft still lives in this tab */
  }
}
/** On load: bring back unpublished changes saved in this browser, if nothing was published since. */
function restoreSaved(d) {
  const saved = readDraft();
  if (!saved) return;
  const keys = Object.keys(draft.value);
  const differs = JSON.stringify(keys.map((k) => saved.raw[k] || [])) !== JSON.stringify(keys.map((k) => d.spots?.[k] || []));
  if (!differs) return;
  if ((saved.base ?? null) !== (d.changedAt ?? null)) return toast.error("Unpublished changes saved in this browser were older than the published website, so they weren't restored.");
  for (const k of keys) draft.value[k] = clone(saved.raw[k] || []);
  toast.success("Your unpublished changes were restored from this browser.");
}
let saveTimer = null;
watch(draft, () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveDraft, 150);
}, { deep: true });
watch(() => [data.value?.changedAt, data.value?.media?.length], () => saveDraft());
function focusBlock(id) {
  const f = findBlock(id);
  if (!f) return toast.error("That block isn't in the draft any more.");
  const p = data.value.pages.find((x) => Object.keys(x.spots).includes(f.spot));
  if (p) pageKey.value = p.key;
  sel.value = id;
  adding.value = "";
  nextTick(() => document.querySelector("[data-block-editor]")?.scrollIntoView({ behavior: "smooth", block: "start" }));
}
/** Changes made in the preview tab (Hide / Show / Remove / Edit). */
function onStorage(e) {
  if (!data.value) return;
  if (e.key === DRAFT_KEY) {
    const saved = readDraft();
    if (!saved || JSON.stringify(saved.raw) === JSON.stringify(draft.value)) return;
    for (const k of Object.keys(draft.value)) draft.value[k] = clone(saved.raw[k] || []);
    if (sel.value && !findBlock(sel.value)) sel.value = "";
  } else if (e.key === FOCUS_KEY && e.newValue) {
    try {
      focusBlock(JSON.parse(e.newValue).id);
    } catch {
      /* ignore */
    }
  }
}
onMounted(() => window.addEventListener("storage", onStorage));
onBeforeUnmount(() => {
  window.removeEventListener("storage", onStorage);
  clearTimeout(saveTimer);
  saveDraft();
});
function openPreview() {
  lastWritten = "";
  saveDraft(); // always write, so the preview gets the current draft and media list
  const path = page.value?.path || "/";
  window.open(`${path}${path.includes("?") ? "&" : "?"}preview=draft`, "isoko-site-preview");
}

// ── Library: where a file is used, files missing on this server ─────────────────────────
const broken = ref(new Set());
const draftUses = (id) => {
  const out = [];
  for (const p of data.value?.pages || []) for (const k of Object.keys(p.spots)) for (const b of list(k)) if (b.media.includes(id)) out.push({ page: p, spot: k, b });
  return out;
};
/** Takes a file out of every block in the draft, so it can be deleted after publishing. */
function stripFromDraft(m) {
  const uses = draftUses(m.id);
  for (const u of uses) {
    u.b.media = u.b.media.filter((x, i) => {
      if (x !== m.id) return true;
      if (u.b.caps) u.b.caps[i] = undefined;
      return false;
    });
    if (u.b.caps) u.b.caps = u.b.caps.filter((c) => c !== undefined);
  }
  const pages = [...new Set(uses.map((u) => u.page.label))];
  toast.success(`${m.name} taken out of ${uses.length} block${uses.length === 1 ? "" : "s"} (${pages.join(", ")}). Publish ${pages.length === 1 ? "that page" : "those pages"}, then delete the file.`);
  if (uses[0]) pageKey.value = uses[0].page.key;
}

function beforeUnload(e) {
  if (dirtyPages.value.length) {
    e.preventDefault();
    e.returnValue = "";
  }
}
onMounted(() => window.addEventListener("beforeunload", beforeUnload));
onBeforeUnmount(() => window.removeEventListener("beforeunload", beforeUnload));
</script>

<template>
  <LoadState :loading="loading" :error="error" :empty="!data" @retry="load">
    <div v-if="data" class="grid gap-5 xl:grid-cols-[380px_minmax(0,1fr)]">
      <!-- Editor -->
      <aside class="min-w-0 space-y-4">
        <div class="rounded-xl border border-line bg-card px-4 py-3 text-sm leading-relaxed text-ink-2">
          Put photos, videos and text in the <strong class="text-ink">fixed spots</strong> of a page. Nothing is public until you press <strong class="text-ink">Publish</strong>. Photos up to {{ data.limits.photoMB }} MB, videos (MP4 or WebM) up to {{ data.limits.videoMB }} MB with a cover photo.
          <span v-if="data.changedAt" class="mt-1 block text-xs text-muted">Last published {{ stamp(data.changedAt) }}</span>
        </div>

        <label class="block text-sm font-semibold">Page
          <select v-model="pageKey" class="field mt-1" @change="sel = ''; adding = ''">
            <option v-for="p in data.pages" :key="p.key" :value="p.key">{{ p.label }}{{ pageDirty(p) ? " (unpublished)" : "" }}</option>
          </select>
        </label>

        <div>
          <h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Spots on this page</h3>
          <div v-for="k in spotKeys" :key="k" class="mb-3 overflow-hidden rounded-xl border border-line bg-card">
            <div class="flex items-center justify-between bg-paper-2 px-3 py-2 text-sm font-semibold">
              {{ page.spots[k] }} <span class="text-xs font-normal text-muted">{{ list(k).length }} block{{ list(k).length === 1 ? "" : "s" }}</span>
            </div>
            <div v-for="(b, i) in list(k)" :key="b.id" class="flex cursor-pointer items-center gap-2 border-t border-line px-3 py-2" :class="[sel === b.id ? 'bg-[#e3f4f0]' : 'hover:bg-paper-2/60', problems(b).length ? 'border-l-4 border-l-danger' : '']" @click="select(b.id)">
              <span class="relative h-7 w-9 shrink-0 rounded bg-paper-2 bg-cover bg-center" :style="thumb(b) ? { backgroundImage: `url('${thumb(b)}')` } : {}" />
              <span class="min-w-0 flex-1 text-sm" :class="{ 'opacity-50 line-through': !b.show }">
                <span class="block truncate">{{ b.title || TYPES[b.type].label }}</span>
                <span class="block text-xs text-muted"><span class="rounded px-1 text-[11px] font-semibold" :class="status(b).cls">{{ status(b).label }}</span> {{ TYPES[b.type].label }}{{ b.show ? "" : " · hidden" }}<span v-if="problems(b).length" class="text-danger"> · needs attention</span></span>
              </span>
              <span v-if="schedule(b)" class="whitespace-nowrap rounded bg-[#fdf1dc] px-1.5 text-[11px] font-semibold text-[#b7791f]">{{ schedule(b) }}</span>
              <span class="flex gap-0.5" @click.stop>
                <button type="button" class="h-6 w-6 rounded border border-line bg-card text-xs disabled:opacity-30" :disabled="i === 0" aria-label="Move up" @click="move(k, i, -1)">↑</button>
                <button type="button" class="h-6 w-6 rounded border border-line bg-card text-xs disabled:opacity-30" :disabled="i === list(k).length - 1" aria-label="Move down" @click="move(k, i, 1)">↓</button>
                <button type="button" class="h-6 rounded border border-line bg-card px-1.5 text-[11px] font-semibold" :aria-label="b.show ? 'Hide this block' : 'Show this block'" :title="b.show ? 'Hide (takes effect when you publish)' : 'Show (takes effect when you publish)'" @click="toggleShow(b)">{{ b.show ? "Hide" : "Show" }}</button>
                <button type="button" class="h-6 w-6 rounded border border-line bg-card text-xs text-danger" aria-label="Remove this block" title="Remove (takes effect when you publish)" @click="removeAt(k, i)">✕</button>
              </span>
            </div>
            <div v-for="b in removedFrom(k)" :key="'gone-' + b.id" class="flex items-center gap-2 border-t border-line bg-danger-soft/40 px-3 py-2">
              <span class="min-w-0 flex-1 text-sm">
                <span class="block truncate line-through opacity-60">{{ b.title || TYPES[b.type].label }}</span>
                <span class="block text-xs text-danger">Removed: leaves the website when you publish</span>
              </span>
              <ActionButton labelled :action="{ kind: 'restoreItem', label: 'Restore block', run: () => restore(k, b) }" />
            </div>
            <div v-if="adding === k" class="grid grid-cols-2 gap-1.5 border-t border-dashed border-line p-2">
              <button v-for="(t, key) in TYPES" :key="key" type="button" class="rounded-lg border border-line bg-card p-2 text-left text-sm hover:border-[#159B83]" @click="addBlock(k, key)">
                <b class="block">{{ t.label }}</b><span class="text-xs text-muted">{{ t.hint }}</span>
              </button>
              <button type="button" class="act act-muted col-span-2 py-1" @click="adding = ''">Cancel</button>
            </div>
            <button v-else type="button" class="block w-full border-t border-dashed border-line px-3 py-2 text-left text-sm font-semibold text-[#159B83] hover:underline" @click="adding = k; sel = ''">+ Add block</button>
          </div>
        </div>

        <!-- Selected block -->
        <div v-if="current" data-block-editor class="scroll-mt-24 rounded-xl border-2 bg-card p-4" :class="problems(current.b).length ? 'border-danger' : 'border-[#159B83]'">
          <div class="flex items-center justify-between"><h3 class="text-base font-semibold">{{ TYPES[current.b.type].label }}</h3><ActionButton :action="{ kind: 'close', label: 'Close the block editor', run: () => (sel = '') }" /></div>
          <p class="text-xs text-muted">In: {{ page.spots[current.spot] }}</p>
          <ul v-if="problems(current.b).length" class="mt-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
            <li v-for="p in problems(current.b)" :key="p">{{ p }}</li>
          </ul>

          <template v-if="TYPES[current.b.type].max > 1">
            <p class="mt-3 text-sm font-semibold">Photos and videos ({{ current.b.media.length }} of {{ TYPES[current.b.type].min }}–{{ TYPES[current.b.type].max }})</p>
            <div v-for="(id, i) in current.b.media" :key="i" class="mt-1.5 flex items-center gap-2">
              <span class="h-8 w-10 shrink-0 rounded bg-paper-2 bg-cover bg-center" :style="mediaById.get(id) ? { backgroundImage: `url('${assetUrl(mediaById.get(id).poster || mediaById.get(id).url)}')` } : {}" />
              <input v-if="current.b.type === 'row'" v-model="(current.b.caps || (current.b.caps = []))[i]" class="field h-8 flex-1 text-sm" maxlength="40" placeholder="Caption (optional)" />
              <span v-else class="flex-1 truncate text-sm" :class="{ 'text-danger': !mediaById.get(id) }">{{ mediaById.get(id)?.name || "Missing file (deleted)" }}</span>
              <button type="button" class="act" :class="{ 'font-bold underline': replaceAt === i }" @click="replaceAt = replaceAt === i ? -1 : i">{{ replaceAt === i ? "Pick below…" : "Replace" }}</button>
              <ActionButton :action="{ kind: 'removeItem', label: 'Remove from this block', run: () => unpick(i) }" />
            </div>
          </template>

          <p class="mt-3 text-sm font-semibold">{{ TYPES[current.b.type].max > 1 ? (replaceAt >= 0 ? `Replace item ${replaceAt + 1} with…` : "Add from the library") : "Photo or video" }}</p>
          <p v-if="TYPES[current.b.type].max === 1 && current.b.media[0] && !mediaById.get(current.b.media[0])" class="mt-1 text-xs text-danger">The file this block used was deleted from the library. Pick another below or upload a new one.</p>
          <p v-else-if="TYPES[current.b.type].max === 1" class="mt-1 text-xs text-muted">Click another picture to replace it, or upload a new one.</p>
          <div class="mt-1.5 grid grid-cols-4 gap-1.5">
            <button v-for="m in data.media" :key="m.id" type="button" class="relative aspect-[4/3] rounded-md border-2 bg-paper-2 bg-cover bg-center" :class="current.b.media.includes(m.id) ? 'border-[#159B83]' : 'border-transparent'" :style="{ backgroundImage: `url('${assetUrl(m.poster || m.url)}')` }" :title="m.name" @click="pick(m.id)">
              <span v-if="m.kind === 'video'" class="absolute bottom-0.5 left-0.5 rounded bg-black/60 px-1 text-[10px] text-white">▶ video</span>
            </button>
            <button type="button" class="aspect-[4/3] rounded-md border border-dashed border-[#6d8196] text-xs font-semibold text-[#6d8196]" :disabled="!!uploading" @click="chooseFile">+ Upload</button>
          </div>
          <p v-if="!data.media.length" class="mt-1 text-xs text-muted">The library is empty. Upload a photo or video first.</p>

          <template v-if="current.b.type === 'split'">
            <p class="mt-3 text-sm font-semibold">Picture side</p>
            <div class="seg mt-1"><button v-for="[v, l] in SEG.side" :key="v" type="button" :class="{ on: current.b.side === v }" @click="current.b.side = v">{{ l }}</button></div>
            <p class="mt-1 text-xs text-muted">On phones the picture always goes on top.</p>
          </template>
          <template v-if="current.b.type === 'media' || current.b.type === 'slides'">
            <p class="mt-3 text-sm font-semibold">Width</p>
            <div class="seg mt-1"><button v-for="[v, l] in SEG.width" :key="v" type="button" :class="{ on: current.b.width === v }" @click="current.b.width = v">{{ l }}</button></div>
          </template>
          <p class="mt-3 text-sm font-semibold">Height</p>
          <div class="seg mt-1"><button v-for="[v, l] in SEG.height" :key="v" type="button" :class="{ on: current.b.height === v }" @click="current.b.height = v">{{ l }}</button></div>
          <p class="mt-3 text-sm font-semibold">Keep in view when cropped</p>
          <div class="seg mt-1"><button v-for="[v, l] in SEG.crop" :key="v" type="button" :class="{ on: current.b.crop === v }" @click="current.b.crop = v">{{ l }}</button></div>

          <label class="mt-3 block text-sm font-semibold">Title<input v-model="current.b.title" class="field mt-1" maxlength="80" placeholder="Optional" /></label>
          <template v-if="current.b.type !== 'row'">
            <label class="mt-3 block text-sm font-semibold">Text<textarea v-model="current.b.text" class="field mt-1 min-h-[64px]" maxlength="280" placeholder="Optional" /></label>
            <div class="mt-3 grid grid-cols-2 gap-2">
              <label class="block text-sm font-semibold">Button<input v-model="current.b.button" class="field mt-1" maxlength="30" placeholder="e.g. Browse shops" /></label>
              <label class="block text-sm font-semibold">Goes to<input v-model="current.b.link" class="field mt-1" maxlength="200" placeholder="/shops" /></label>
            </div>
          </template>
          <template v-if="current.b.media.some((id) => mediaById.get(id)?.kind === 'video') && current.b.type !== 'slides'">
            <p class="mt-3 text-sm font-semibold">Video</p>
            <div class="seg mt-1">
              <button type="button" :class="{ on: current.b.autoplay !== false }" @click="current.b.autoplay = true">Plays by itself, muted</button>
              <button type="button" :class="{ on: current.b.autoplay === false }" @click="current.b.autoplay = false">Visitor presses play</button>
            </div>
          </template>
          <p class="mt-3 text-sm font-semibold">Show on dates <span class="font-normal text-muted">(optional)</span></p>
          <div class="mt-1 flex items-center gap-2"><input v-model="current.b.from" type="date" class="field" /><span class="text-sm">to</span><input v-model="current.b.until" type="date" class="field" /></div>
          <p v-if="(current.b.from || current.b.until) && !inWindow(current.b, today())" class="mt-1 text-xs text-[#b7791f]">Not showing today: outside its dates.</p>
          <label class="mt-3 flex cursor-pointer items-center justify-between gap-3 text-sm"><span>Visible to visitors</span><OnOffSwitch v-model="current.b.show" aria-label="Visible to visitors" /></label>
          <div class="mt-4 flex flex-wrap gap-x-4 gap-y-2">
            <ActionButton labelled :action="{ kind: 'removeItem', label: 'Remove block', run: removeBlock }" />
            <button v-if="status(current.b).key === 'edited'" type="button" class="act" @click="revertBlock">Undo changes to this block</button>
          </div>
          <div v-if="status(current.b).key !== 'new'" class="mt-3 rounded-lg border border-line bg-paper-2/60 p-3 text-sm">
            <p class="font-semibold">On the website now</p>
            <p class="text-xs text-muted">Change only this block on the live page, straight away. Other edits stay as drafts.</p>
            <div class="mt-2 flex flex-wrap gap-x-4 gap-y-2">
              <button v-if="publishedBlock(current.b.id)?.show" type="button" class="act" :disabled="publishing" @click="quickChange(current.b.id, 'hide')">Hide now…</button>
              <button v-else type="button" class="act" :disabled="publishing" @click="quickChange(current.b.id, 'show')">Show now…</button>
              <button type="button" class="act act-danger" :disabled="publishing" @click="quickChange(current.b.id, 'remove')">Remove from website now…</button>
            </div>
          </div>
        </div>
        <p v-else class="text-sm text-muted">Select a block (here or in the preview) to edit it.</p>

        <div v-if="uploading" class="rounded-xl border border-line bg-card p-3 text-sm">
          <span class="flex items-center justify-between gap-2"><span class="min-w-0 truncate">Uploading {{ uploading.name }}… {{ uploading.pct }}%</span><button type="button" class="act act-danger shrink-0" @click="cancelUpload">Cancel upload</button></span>
          <div class="mt-2 h-1.5 overflow-hidden rounded bg-paper-2"><div class="h-full bg-[#159B83] transition-all" :style="{ width: uploading.pct + '%' }" /></div>
        </div>
        <div v-if="pendingVideo" class="rounded-xl border border-[#f3dfa6] bg-[#fff8e6] p-3 text-sm text-[#6b5414]">
          <p><strong>{{ pendingVideo.name }}</strong> needs a cover photo. It shows while the video loads and on slow connections.</p>
          <div class="mt-2 flex gap-4"><button type="button" class="act" @click="chooseCover">Choose cover photo</button><button type="button" class="act act-muted" @click="pendingVideo = null">Cancel</button></div>
        </div>

        <!-- Library -->
        <div class="rounded-xl border border-line bg-card">
          <button type="button" class="flex w-full items-center justify-between px-3 py-2 text-sm font-semibold" @click="libOpen = !libOpen">
            Media library ({{ data.media.length }}) <span class="act">{{ libOpen ? "Hide" : "Manage" }}</span>
          </button>
          <div v-if="libOpen" class="border-t border-line p-3">
            <button type="button" class="act mb-2" :disabled="!!uploading" @click="chooseFile">+ Upload a photo or video</button>
            <p v-if="!data.media.length" class="text-sm text-muted">No files yet.</p>
            <div v-for="m in data.media" :key="m.id" class="flex items-center gap-2 border-t border-line py-2 first:border-t-0">
              <span class="relative h-8 w-10 shrink-0 overflow-hidden rounded bg-paper-2">
                <img :src="assetUrl(m.poster || m.url)" alt="" class="h-full w-full object-cover" :class="{ hidden: broken.has(m.id) }" loading="lazy" @error="broken.add(m.id)" />
                <span v-if="broken.has(m.id)" class="absolute inset-0 grid place-items-center text-xs text-danger" aria-hidden="true">!</span>
              </span>
              <span class="min-w-0 flex-1 text-sm">
                <span class="block truncate">{{ m.name }}</span>
                <span class="text-xs text-muted">{{ m.kind === "video" ? "Video" : "Photo" }} · {{ mb(m.size) }}{{ m.used ? " · on the website" : "" }}</span>
                <span v-if="broken.has(m.id)" class="block text-xs text-danger">The file is missing on this server. Replace it in its blocks.</span>
                <span v-for="u in draftUses(m.id)" :key="u.b.id + u.spot" class="block truncate text-xs">
                  In: <button type="button" class="act" @click="focusBlock(u.b.id)">{{ u.page.label }} › {{ u.b.title || TYPES[u.b.type].label }}</button>
                </span>
              </span>
              <RowActions class="shrink-0" align="end" :label="m.name" :actions="[
                { kind: 'delete', label: m.used || inDraft(m.id) ? 'Delete file (in use)' : 'Delete file', primary: true, run: () => deleteMedia(m) },
                { kind: 'takeOut', label: 'Take out of blocks', show: draftUses(m.id).length > 0, run: () => stripFromDraft(m) },
              ]" />
            </div>
          </div>
        </div>

        <div class="sticky bottom-0 flex items-center gap-2 border-t border-line bg-paper py-3">
          <span class="flex-1 text-sm" :class="dirty ? 'text-[#b7791f]' : 'text-muted'">{{ dirty ? "Unpublished changes on this page" : "No changes on this page" }}</span>
          <button type="button" class="btn btn-outline btn-sm" title="Open the real page in a new tab with your unpublished changes" @click="openPreview">Preview ↗</button>
          <button type="button" class="btn btn-outline btn-sm" :disabled="!dirty || publishing" @click="discard">Discard</button>
          <button type="button" class="btn btn-brand btn-sm" :disabled="!dirty || publishing" @click="publish">{{ publishing ? "Publishing…" : "Publish" }}</button>
        </div>
        <p v-if="dirtyPages.length > (dirty ? 1 : 0)" class="text-xs text-[#b7791f]">Also unpublished: {{ dirtyPages.filter((p) => p.key !== pageKey).map((p) => p.label).join(", ") }}</p>
      </aside>

      <!-- Preview -->
      <section class="min-w-0">
        <div class="mb-3 flex flex-wrap items-center gap-3">
          <div class="seg w-auto"><button type="button" :class="{ on: view === 'desk' }" @click="view = 'desk'">Computer</button><button type="button" :class="{ on: view === 'phone' }" @click="view = 'phone'">Phone</button></div>
          <label class="flex items-center gap-1.5 text-sm"><input v-model="showSpots" type="checkbox" /> Show spots</label>
          <span class="text-xs text-muted">Preview of {{ page.label }}, with your unpublished changes. Click a block to edit it.</span>
        </div>
        <div class="mx-auto overflow-hidden rounded-xl border border-line bg-white shadow-sm transition-all" :class="view === 'phone' ? 'max-w-[390px]' : ''">
          <div class="flex items-center gap-3 border-b border-line px-4 py-3"><span class="font-bold">IsokoHub</span><span class="h-7 flex-1 rounded-full border border-line bg-paper-2" /></div>
          <div class="space-y-3 p-3 sm:p-4">
            <template v-for="(x, i) in page.layout" :key="i">
              <div v-if="x.startsWith('B:')" class="builtin rounded-lg px-3 py-5 text-center text-sm font-semibold text-muted">{{ x.slice(2) }}<span class="block text-xs font-normal">already on the page</span></div>
              <div v-else class="relative rounded-lg" :class="showSpots ? 'outline-dashed outline-2 outline-offset-4 outline-[#9cc9bd]' : ''">
                <span v-if="showSpots" class="absolute -top-3 left-3 z-10 bg-white px-1.5 text-[11px] font-bold text-[#159B83]">{{ page.spots[x.slice(2)] }}</span>
                <PageBlocks v-if="previewBlocks(x.slice(2)).length" :blocks="previewBlocks(x.slice(2))" preview :selected="sel" @select="select">
                  <template #badge="{ block }">
                    <span v-if="findBlock(block.id) && problems(findBlock(block.id).b).length" class="absolute left-2 top-2 z-20 max-w-[80%] rounded bg-danger px-2 py-1 text-xs font-semibold text-white">Needs attention: {{ problems(findBlock(block.id).b)[0] }}</span>
                    <span v-if="schedule(block)" class="absolute right-2 top-2 z-20 rounded bg-[#fdf1dc] px-1.5 text-[11px] font-semibold text-[#b7791f]">Shows {{ schedule(block) }}</span>
                  </template>
                </PageBlocks>
                <div v-else-if="showSpots" class="grid min-h-[44px] place-items-center text-xs text-[#7fb5a7]">Empty spot: nothing shows here</div>
              </div>
            </template>
          </div>
          <div class="bg-brand-navy px-4 py-3 text-xs text-white/70">Footer</div>
        </div>
      </section>
    </div>
    <input ref="fileInput" type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" class="sr-only" tabindex="-1" aria-hidden="true" @change="fileChosen" />
    <input ref="coverInput" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" tabindex="-1" aria-hidden="true" @change="coverChosen" />
  </LoadState>
</template>

<style scoped>
.seg { display: flex; overflow: hidden; border: 1px solid var(--color-line, #e3e6ea); border-radius: 0.5rem; }
.seg button { flex: 1; padding: 0.35rem 0.6rem; font-size: 0.8rem; border-right: 1px solid var(--color-line, #e3e6ea); background: var(--color-card, #fff); white-space: nowrap; }
.seg button:last-child { border-right: 0; }
.seg button.on { background: #159b83; color: #fff; font-weight: 600; }
.builtin { background: repeating-linear-gradient(135deg, #f3f4f5 0 10px, #eceef0 10px 20px); }
</style>
