<script setup>
// Website → Page content: photos, videos and text blocks in the fixed spots of the public pages.
// Edits stay a draft in this browser tab until "Publish", which sends one page at a time (with a
// reason, the "website.content" unlock, audited). The preview uses the same component as the
// public pages (PageBlocks), so it shows exactly what visitors will see.
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction, withStepUp, platformError } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";
import { assetUrl } from "../../../lib/urls.js";
import { loadPageContent, inWindow, today } from "../../../lib/pageContent.js";
import { stamp } from "../../../lib/format.js";
import LoadState from "../../../components/platform/LoadState.vue";
import PageBlocks from "../../../components/site/PageBlocks.vue";

const toast = useToast();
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
    if (!d.pages.some((p) => p.key === pageKey.value)) pageKey.value = d.pages[0]?.key;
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
  if (n < t.min) out.push(t.min === 1 ? "Choose a photo or video." : `Add at least ${t.min} photos or videos.`);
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

// ── Editing ──────────────────────────────────────────────────────────────────────────────
function select(id) {
  sel.value = sel.value === id ? "" : id;
  adding.value = "";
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
  else if (b.media.length < t.max) b.media.push(id);
  else toast.error(`This block holds up to ${t.max}.`);
}
function unpick(i) {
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
  const res = await runAction({
    title: `Publish: ${p.label}`,
    body: `Visitors will see ${count} block${count === 1 ? "" : "s"} on this page. Changes on other pages are not included.`,
    confirmLabel: "Publish",
    request: (v) => platformApi.put(`/website/pages/${p.key}`, { reason: v.reason, spots }),
  });
  if (!res) return;
  data.value = res;
  for (const k of spotKeys.value) draft.value[k] = clone(res.spots?.[k] || []);
  if (sel.value && !findBlock(sel.value)) sel.value = "";
  loadPageContent(true); // this browser shows the new blocks straight away
  toast.success("Published. The page shows the new content now.");
}

// ── Media library and uploads ────────────────────────────────────────────────────────────
const fileInput = ref(null);
const coverInput = ref(null);
const pendingVideo = ref(null);
const uploading = ref(null); // { name, pct }
const IMG = ["image/jpeg", "image/png", "image/webp"];
const VID = ["video/mp4", "video/webm"];
const MB = 1024 * 1024;
const mb = (n) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function chooseFile() {
  fileInput.value.value = "";
  fileInput.value.click();
}
function fileChosen(e) {
  const f = e.target.files?.[0];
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
function coverChosen(e) {
  const c = e.target.files?.[0];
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
    const form = new FormData();
    form.append("name", file.name.replace(/\.[^.]+$/, ""));
    form.append("file", file);
    if (cover) form.append("poster", cover);
    const { data: d } = await withStepUp(() =>
      platformApi.post("/website/media", form, { onUploadProgress: (ev) => ev.total && uploading.value && (uploading.value.pct = Math.round((ev.loaded / ev.total) * 100)) }),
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
    if (!e?.cancelled) toast.error(platformError(e));
  } finally {
    uploading.value = null;
  }
}
const inDraft = (id) => Object.values(draft.value).flat().some((b) => b.media.includes(id));
async function deleteMedia(m) {
  if (m.used) return toast.error("This file is on the website. Remove it from its blocks and publish first.");
  if (inDraft(m.id)) return toast.error("A block you're editing uses this file. Remove it from the block first.");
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
                <span class="block text-xs text-muted">{{ TYPES[b.type].label }}{{ b.show ? "" : " · hidden" }}<span v-if="problems(b).length" class="text-danger"> · needs attention</span></span>
              </span>
              <span v-if="schedule(b)" class="whitespace-nowrap rounded bg-[#fdf1dc] px-1.5 text-[11px] font-semibold text-[#b7791f]">{{ schedule(b) }}</span>
              <span class="flex gap-0.5" @click.stop>
                <button type="button" class="h-6 w-6 rounded border border-line bg-card text-xs disabled:opacity-30" :disabled="i === 0" aria-label="Move up" @click="move(k, i, -1)">↑</button>
                <button type="button" class="h-6 w-6 rounded border border-line bg-card text-xs disabled:opacity-30" :disabled="i === list(k).length - 1" aria-label="Move down" @click="move(k, i, 1)">↓</button>
              </span>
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
          <div class="flex items-center justify-between"><h3 class="text-base font-semibold">{{ TYPES[current.b.type].label }}</h3><button type="button" class="act act-muted" @click="sel = ''">Close</button></div>
          <p class="text-xs text-muted">In: {{ page.spots[current.spot] }}</p>
          <ul v-if="problems(current.b).length" class="mt-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
            <li v-for="p in problems(current.b)" :key="p">{{ p }}</li>
          </ul>

          <template v-if="TYPES[current.b.type].max > 1">
            <p class="mt-3 text-sm font-semibold">Photos and videos ({{ current.b.media.length }} of {{ TYPES[current.b.type].min }}–{{ TYPES[current.b.type].max }})</p>
            <div v-for="(id, i) in current.b.media" :key="i" class="mt-1.5 flex items-center gap-2">
              <span class="h-8 w-10 shrink-0 rounded bg-paper-2 bg-cover bg-center" :style="mediaById.get(id) ? { backgroundImage: `url('${assetUrl(mediaById.get(id).poster || mediaById.get(id).url)}')` } : {}" />
              <input v-if="current.b.type === 'row'" v-model="(current.b.caps || (current.b.caps = []))[i]" class="field h-8 flex-1 text-sm" maxlength="40" placeholder="Caption (optional)" />
              <span v-else class="flex-1 truncate text-sm">{{ mediaById.get(id)?.name || "Missing file" }}</span>
              <button type="button" class="act act-danger" @click="unpick(i)">Remove</button>
            </div>
          </template>

          <p class="mt-3 text-sm font-semibold">{{ TYPES[current.b.type].max > 1 ? "Add from the library" : "Photo or video" }}</p>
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
          <label class="mt-3 flex items-center gap-2 text-sm"><input v-model="current.b.show" type="checkbox" /> Visible to visitors</label>
          <button type="button" class="act act-danger mt-4" @click="removeBlock">Remove block</button>
        </div>
        <p v-else class="text-sm text-muted">Select a block (here or in the preview) to edit it.</p>

        <div v-if="uploading" class="rounded-xl border border-line bg-card p-3 text-sm">
          Uploading {{ uploading.name }}… {{ uploading.pct }}%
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
              <span class="h-8 w-10 shrink-0 rounded bg-paper-2 bg-cover bg-center" :style="{ backgroundImage: `url('${assetUrl(m.poster || m.url)}')` }" />
              <span class="min-w-0 flex-1 text-sm"><span class="block truncate">{{ m.name }}</span><span class="text-xs text-muted">{{ m.kind === "video" ? "Video" : "Photo" }} · {{ mb(m.size) }}{{ m.used ? " · on the website" : "" }}</span></span>
              <button type="button" class="act act-danger" :class="{ 'opacity-40': m.used }" @click="deleteMedia(m)">Delete</button>
            </div>
          </div>
        </div>

        <div class="sticky bottom-0 flex items-center gap-2 border-t border-line bg-paper py-3">
          <span class="flex-1 text-sm" :class="dirty ? 'text-[#b7791f]' : 'text-muted'">{{ dirty ? "Unpublished changes on this page" : "No changes on this page" }}</span>
          <button type="button" class="btn btn-outline btn-sm" :disabled="!dirty" @click="discard">Discard</button>
          <button type="button" class="btn btn-brand btn-sm" :disabled="!dirty" @click="publish">Publish…</button>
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
