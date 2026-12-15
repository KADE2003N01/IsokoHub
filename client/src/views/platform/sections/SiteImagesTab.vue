<script setup>
// Marketplace → Site images: the platform's own pictures (sign-in/sign-up, home page banner,
// category photos that are also the "Example photo" on cards without a photo).
// Owner, or an admin with "marketplace.manage". Each change asks for a reason and a fresh
// two-factor check (runAction) and is audited by the server. Business photos are NOT here:
// every business uploads its own cover, logo and item photos.
import ActionButton from "../../../components/platform/ActionButton.vue";
import { ref, computed, onMounted } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";
import { assetUrl } from "../../../lib/urls.js";
import { DEFAULTS, loadSiteImages } from "../../../lib/siteImages.js";
import { stamp } from "../../../lib/format.js";
import LoadState from "../../../components/platform/LoadState.vue";
import { cropImage, COMMON_RATIOS } from "../../../lib/imageCrop.js";

const toast = useToast();
const slots = ref([]);
const changedAt = ref(null);
const loading = ref(true);
const error = ref("");
const picker = ref(null);
const target = ref(null);

const MAX = 4 * 1024 * 1024;
const TYPES = ["image/jpeg", "image/png", "image/webp"];

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const { data } = await platformApi.get("/marketplace/site-images");
    slots.value = data.slots;
    changedAt.value = data.changedAt;
  } catch (e) {
    error.value = platformError(e);
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const groups = computed(() => {
  const out = new Map();
  for (const s of slots.value) {
    if (!out.has(s.group)) out.set(s.group, []);
    out.get(s.group).push(s);
  }
  return [...out.entries()];
});

const shown = (s) => (s.url ? assetUrl(s.url) : DEFAULTS[s.key]);

function choose(s) {
  target.value = s;
  picker.value.value = "";
  picker.value.click();
}

async function picked(e) {
  const chosen = e.target.files?.[0];
  const s = target.value;
  if (!chosen || !s) return;
  const file = await cropImage(chosen, { aspect: null, ratios: COMMON_RATIOS, title: `Adjust: ${s.label}`, saveLabel: "Use photo" });
  if (!file) return;
  if (!TYPES.includes(file.type)) return toast.error("Choose a JPG, PNG or WebP image.");
  if (file.size > MAX) return toast.error("The image is larger than 4 MB. Choose a smaller one.");
  const res = await runAction({
    title: `Replace: ${s.label}`,
    reason: "optional",
    body: `New photo: ${file.name}. It replaces the current photo everywhere this image appears on the site. You can go back to the built-in photo at any time.`,
    confirmLabel: "Replace photo",
    request: (v) => {
      // reason first: the server reads the text fields before the file
      const form = new FormData();
      form.append("reason", v.reason || "");
      form.append("image", file);
      return platformApi.post(`/marketplace/site-images/${encodeURIComponent(s.key)}`, form);
    },
  });
  if (res) {
    slots.value = res.slots;
    changedAt.value = res.changedAt;
    loadSiteImages(true); // this browser shows the new photo straight away
    toast.success("Photo replaced.");
  }
}

async function reset(s) {
  const res = await runAction({
    title: `Use the built-in photo: ${s.label}`,
    reason: "optional",
    body: "The uploaded photo is removed and the original IsokoHub photo shows again.",
    confirmLabel: "Use built-in photo",
    request: (v) => platformApi.post(`/marketplace/site-images/${encodeURIComponent(s.key)}/reset`, v),
  });
  if (res) {
    slots.value = res.slots;
    changedAt.value = res.changedAt;
    loadSiteImages(true);
    toast.success("Built-in photo restored.");
  }
}
</script>

<template>
  <div>
    <div class="mb-5 rounded-xl border border-line bg-card px-4 py-3 text-sm leading-relaxed text-ink-2">
      <p><strong class="font-semibold text-ink">IsokoHub's own pictures.</strong> Replace any photo below; it changes everywhere it appears. Category photos are also the “Example photo” on shops and items that have no photo of their own.</p>
      <p class="mt-1">Business photos aren't managed here: every business uploads its own cover, logo and item photos. JPG, PNG or WebP, up to 4 MB. Each change needs a reason and is recorded in the audit log.</p>
      <p v-if="changedAt" class="mt-1 text-xs text-muted">Last changed {{ stamp(changedAt) }}</p>
    </div>

    <input ref="picker" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" tabindex="-1" aria-hidden="true" @change="picked" />

    <LoadState :loading="loading" :error="error" :empty="!slots.length" empty-text="No site images." @retry="load">
      <section v-for="[group, items] in groups" :key="group" class="mb-8">
        <h2 class="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">{{ group }}</h2>
        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          <article v-for="s in items" :key="s.key" class="overflow-hidden rounded-xl border border-line bg-card">
            <div class="relative aspect-[16/10] bg-paper-2">
              <img v-if="shown(s)" :src="shown(s)" :alt="s.label" class="h-full w-full object-cover" loading="lazy" />
              <div v-else class="flex h-full items-center justify-center px-4 text-center text-xs text-muted">No built-in photo: a colour panel is used</div>
              <span class="absolute left-2 top-2 rounded-md px-1.5 py-0.5 text-[10px] font-semibold" :class="s.url ? 'bg-[#159B83] text-white' : 'bg-black/55 text-white'">{{ s.url ? "Replaced" : "Built-in" }}</span>
            </div>
            <div class="p-3">
              <p class="text-sm font-semibold">{{ s.label }}</p>
              <div class="mt-2 flex flex-wrap gap-2">
                <ActionButton labelled :action="{ kind: 'edit', label: s.url ? 'Change photo' : 'Replace photo', run: () => choose(s) }" />
                <ActionButton v-if="s.url" labelled :action="{ kind: 'reset', label: 'Use built-in', run: () => reset(s) }" />
              </div>
            </div>
          </article>
        </div>
      </section>
    </LoadState>
  </div>
</template>
