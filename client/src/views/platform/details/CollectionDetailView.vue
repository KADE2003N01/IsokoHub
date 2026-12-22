<script setup>
// One collection (Owner only): details, cover, homepage placement, its listings (add / remove /
// reorder), publishing and deletion. Every change goes through the server with a fresh
// two-factor check and is written to the audit log.
import OnOffSwitch from "../../../components/ui/OnOffSwitch.vue";
import { ref, reactive, computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import platformApi from "../../../lib/platformApi.js";
import { runAction, withStepUp, platformError } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";
import { rwf } from "../../../lib/format.js";
import { assetUrl } from "../../../lib/urls.js";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import ActionButton from "../../../components/platform/ActionButton.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import { cropImage, COMMON_RATIOS } from "../../../lib/imageCrop.js";

const route = useRoute();
const router = useRouter();
const toast = useToast();

const c = ref(null);
const loading = ref(true);
const error = ref("");
const busy = ref(false);
const form = reactive({ title: "", description: "", showOnHome: false, homePosition: 0 });

function take(collection) {
  c.value = collection;
  Object.assign(form, { title: collection.title, description: collection.description || "", showOnHome: collection.showOnHome, homePosition: collection.homePosition });
  document.title = `${collection.title} · Collections · IsokoHub`;
}

async function load() {
  loading.value = true;
  error.value = "";
  try {
    take((await platformApi.get(`/collections/${route.params.id}`)).data.collection);
  } catch (e) {
    error.value = platformError(e);
  } finally {
    loading.value = false;
  }
}
watch(() => route.params.id, load, { immediate: true });

/** Runs one change (with step-up when needed); updates the page from the server's answer. */
async function change(fn, done) {
  busy.value = true;
  try {
    const res = await withStepUp(fn);
    if (res?.data?.collection) take(res.data.collection);
    if (done) toast.success(done);
    return true;
  } catch (e) {
    if (!e?.cancelled) toast.error(platformError(e));
    return false;
  } finally {
    busy.value = false;
  }
}

const dirty = computed(() => c.value && (form.title.trim() !== c.value.title || form.description.trim() !== (c.value.description || "") || form.showOnHome !== c.value.showOnHome || Number(form.homePosition) !== c.value.homePosition));
const saveDetails = () =>
  change(() => platformApi.patch(`/collections/${c.value.id}`, { title: form.title, description: form.description, showOnHome: form.showOnHome, homePosition: Number(form.homePosition) || 0 }), "Saved.");

// ── Cover ──
const coverInput = ref(null);
async function uploadCover(e) {
  const picked = e.target.files?.[0];
  e.target.value = "";
  if (!picked) return;
  const file = await cropImage(picked, { aspect: 16 / 9, ratios: COMMON_RATIOS, title: "Adjust the collection cover", saveLabel: "Use cover" });
  if (!file) return;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return toast.error("Choose a JPG, PNG or WebP image.");
  if (file.size > 4 * 1024 * 1024) return toast.error("The image must be 4 MB or smaller.");
  const fd = new FormData();
  fd.append("cover", file);
  await change(() => platformApi.post(`/collections/${c.value.id}/cover`, fd), "Cover updated.");
}
const clearCover = () => change(() => platformApi.patch(`/collections/${c.value.id}`, { coverUrl: null }), "Cover removed.");
const useAsCover = (item) => change(() => platformApi.patch(`/collections/${c.value.id}`, { coverUrl: item.imageUrl }), "Cover updated.");

// ── Listings ──
const inCollection = computed(() => new Set((c.value?.items || []).map((i) => i.id)));
const search = ref("");
const results = ref([]);
const searching = ref(false);
const searchError = ref("");
let st;
watch(search, (v) => {
  clearTimeout(st);
  if (v.trim().length < 2) return (results.value = []);
  st = setTimeout(async () => {
    searching.value = true;
    searchError.value = "";
    try {
      results.value = (await platformApi.get("/marketplace/listings", { params: { q: v.trim(), pageSize: 12 } })).data.items;
    } catch (e) {
      searchError.value = platformError(e);
    } finally {
      searching.value = false;
    }
  }, 300);
});
const addItem = (item) => change(() => platformApi.post(`/collections/${c.value.id}/items`, { itemIds: [item.id] }), `Added “${item.name}”.`);
const removeItem = (item) => change(() => platformApi.delete(`/collections/${c.value.id}/items/${item.id}`), `Removed “${item.name}”.`);
function move(index, by) {
  const ids = c.value.items.map((i) => i.id);
  const to = index + by;
  if (to < 0 || to >= ids.length) return;
  [ids[index], ids[to]] = [ids[to], ids[index]];
  change(() => platformApi.put(`/collections/${c.value.id}/items/order`, { itemIds: ids }));
}
const resultState = (r) => (r.removed_at ? "Removed by IsokoHub" : r.is_archived ? "Deleted by the business" : !r.is_available ? "Unavailable" : "");

// ── Status ──
async function setStatus(action) {
  const texts = {
    publish: { title: `Publish “${c.value.title}”`, body: "It becomes public at its own link" + (c.value.showOnHome ? " and on the homepage." : ". Turn on “Show on homepage” to feature it there."), confirmLabel: "Publish" },
    unpublish: { title: `Unpublish “${c.value.title}”`, body: "It goes back to being a private draft. Its listings are not changed.", confirmLabel: "Unpublish" },
    archive: { title: `Archive “${c.value.title}”`, body: "It's hidden from the public site and the homepage, and kept for later. You can restore it as a draft.", confirmLabel: "Archive", danger: true },
    restore: { title: `Restore “${c.value.title}”`, body: "It comes back as a private draft.", confirmLabel: "Restore" },
  }[action];
  const res = await runAction({ ...texts, reason: false, request: () => platformApi.post(`/collections/${c.value.id}/status`, { action }) });
  if (res?.collection) {
    take(res.collection);
    toast.success("Done.");
  }
}

async function destroy() {
  const res = await runAction({
    title: `Delete “${c.value.title}”`,
    body: "The collection and its list of listings are deleted for good. The listings themselves, businesses and orders are not touched. Archive it instead if you might want it back.",
    danger: true,
    confirmLabel: "Delete collection",
    fields: [{ key: "confirmTitle", label: `Type the title to confirm: ${c.value.title}`, required: true }],
    reason: "optional",
    request: (v) => platformApi.post(`/collections/${c.value.id}/delete`, v),
  });
  if (!res?.deleted) return;
  toast.success("Collection deleted.");
  router.replace("/owner/collections");
}
</script>

<template>
  <div>
    <RouterLink to="/owner/collections" class="inline-flex items-center gap-1 text-sm font-medium text-ink-2 no-underline hover:text-ink">← Collections</RouterLink>

    <LoadState :loading="loading" :error="error" :empty="!c" empty-text="Collection not found." @retry="load">
      <template v-if="c">
        <header class="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2"><Badge :value="c.status" /><Badge v-if="c.showOnHome && c.status === 'PUBLISHED'" tone="info">On the homepage</Badge></div>
            <h1 class="display mt-1 text-2xl font-semibold sm:text-3xl">{{ c.title }}</h1>
            <p class="text-sm text-ink-2">{{ c.itemCount }} listing{{ c.itemCount === 1 ? "" : "s" }}, {{ c.visibleCount }} shown publicly · link <span class="font-mono text-xs">/collections/{{ c.slug }}</span></p>
          </div>
          <div class="flex flex-wrap gap-2">
            <a v-if="c.status === 'PUBLISHED'" :href="`/collections/${c.slug}`" target="_blank" rel="noopener" class="btn btn-sm btn-ghost">View public page ↗</a>
            <button v-if="c.status === 'DRAFT'" class="btn btn-sm bg-[#159B83] text-white hover:bg-[#12866f]" :disabled="busy || !c.visibleCount" :title="c.visibleCount ? '' : 'Add at least one listing that is shown publicly'" @click="setStatus('publish')">Publish</button>
            <button v-if="c.status === 'PUBLISHED'" class="btn btn-sm btn-outline" :disabled="busy" @click="setStatus('unpublish')">Unpublish</button>
            <ActionButton v-if="c.status !== 'ARCHIVED'" labelled :action="{ kind: 'archive', disabled: busy, run: () => setStatus('archive') }" />
            <ActionButton v-else labelled :action="{ kind: 'unarchive', label: 'Restore as draft', disabled: busy, run: () => setStatus('restore') }" />
            <ActionButton v-if="c.status !== 'PUBLISHED'" labelled :action="{ kind: 'delete', label: 'Delete collection', disabled: busy, run: destroy }" />
          </div>
        </header>

        <div class="mt-6 grid gap-6 lg:grid-cols-[1fr_1.3fr]">
          <!-- Details & cover -->
          <section class="space-y-5">
            <form class="rounded-xl border border-line bg-card p-5" @submit.prevent="saveDetails">
              <h2 class="text-sm font-semibold">Details</h2>
              <label class="mt-3 block text-sm font-medium" for="col-title">Title</label>
              <input id="col-title" v-model="form.title" class="field mt-1" maxlength="80" required />
              <p v-if="c.status !== 'DRAFT'" class="mt-1 text-xs text-muted">The public link stays the same when you change the title.</p>
              <label class="mt-3 block text-sm font-medium" for="col-desc">Description</label>
              <textarea id="col-desc" v-model="form.description" class="field mt-1 min-h-20" maxlength="500" />
              <label class="mt-4 flex cursor-pointer items-center justify-between gap-3 text-sm"><span>Show on the homepage (when published)</span><OnOffSwitch v-model="form.showOnHome" :disabled="c.status === 'ARCHIVED'" aria-label="Show on the homepage" /></label>
              <label class="mt-3 block text-sm font-medium" for="col-pos">Homepage position</label>
              <input id="col-pos" v-model.number="form.homePosition" type="number" min="0" max="999" class="field mt-1 w-28" />
              <p class="mt-1 text-xs text-muted">Lower numbers appear first.</p>
              <button class="btn btn-sm btn-primary mt-4" :disabled="busy || !dirty || form.title.trim().length < 3">Save details</button>
            </form>

            <div class="rounded-xl border border-line bg-card p-5">
              <h2 class="text-sm font-semibold">Cover image</h2>
              <div class="mt-3 h-36 overflow-hidden rounded-lg bg-[#193B50]">
                <img v-if="c.coverUrl" :src="assetUrl(c.coverUrl)" alt="Collection cover" class="h-full w-full object-cover" />
                <p v-else class="flex h-full items-center justify-center text-sm text-white/70">No cover</p>
              </div>
              <input ref="coverInput" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" @change="uploadCover" />
              <div class="mt-3 flex flex-wrap gap-2">
                <button class="btn btn-sm btn-outline" :disabled="busy" @click="coverInput.click()">Upload image</button>
                <button v-if="c.coverUrl" class="btn btn-sm btn-ghost" :disabled="busy" @click="clearCover">Remove cover</button>
              </div>
              <p class="mt-2 text-xs text-muted">JPG, PNG or WebP up to 4 MB, or use a listing's photo below.</p>
            </div>
          </section>

          <!-- Listings -->
          <section class="space-y-5">
            <div class="rounded-xl border border-line bg-card p-5">
              <h2 class="text-sm font-semibold">Add listings</h2>
              <input v-model="search" type="search" class="field mt-3" placeholder="Search listings by name, category or SHOP-000123" aria-label="Search listings to add" />
              <p v-if="searching" class="mt-2 text-sm text-muted">Searching…</p>
              <p v-else-if="searchError" class="mt-2 text-sm text-danger">{{ searchError }}</p>
              <p v-else-if="search.trim().length >= 2 && !results.length" class="mt-2 text-sm text-muted">No listings match.</p>
              <ul v-if="results.length" class="mt-2 divide-y divide-line text-sm">
                <li v-for="r in results" :key="r.id" class="flex items-center gap-3 py-2">
                  <img v-if="r.image_url" :src="assetUrl(r.image_url)" alt="" class="h-10 w-10 shrink-0 rounded object-cover" />
                  <span v-else class="h-10 w-10 shrink-0 rounded bg-paper-2" />
                  <span class="min-w-0 flex-1"><span class="block truncate font-medium">{{ r.name }}</span><span class="block text-xs text-muted">{{ r.vendor.shop_name }} · {{ r.vendor.business_code }} · {{ rwf(r.price) }}<template v-if="resultState(r)"> · {{ resultState(r) }}</template></span></span>
                  <span v-if="inCollection.has(r.id)" class="text-xs text-muted">Added</span>
                  <button v-else class="btn btn-sm btn-outline" :disabled="busy || !!r.removed_at || r.is_archived" @click="addItem(r)">Add</button>
                </li>
              </ul>
            </div>

            <div class="rounded-xl border border-line bg-card p-5">
              <h2 class="text-sm font-semibold">In this collection ({{ c.items.length }})</h2>
              <p v-if="!c.items.length" class="mt-2 text-sm text-muted">Nothing yet. Search above to add real listings.</p>
              <ol v-else class="mt-2 divide-y divide-line text-sm">
                <li v-for="(i, n) in c.items" :key="i.id" class="flex items-center gap-3 py-2.5">
                  <span class="num w-6 text-right text-xs text-muted">{{ n + 1 }}</span>
                  <img v-if="i.imageUrl" :src="assetUrl(i.imageUrl)" alt="" class="h-11 w-11 shrink-0 rounded object-cover" />
                  <span v-else class="h-11 w-11 shrink-0 rounded bg-paper-2" />
                  <span class="min-w-0 flex-1">
                    <span class="block truncate font-medium">{{ i.name }}</span>
                    <span class="block text-xs text-muted">{{ i.business.name }} · {{ i.business.code }} · {{ rwf(i.price) }}<template v-if="!i.available && !i.hiddenReason"> · unavailable</template></span>
                    <span v-if="i.hiddenReason" class="mt-0.5 inline-block"><Badge tone="warn">Not shown: {{ i.hiddenReason }}</Badge></span>
                  </span>
                  <span class="flex shrink-0 items-center gap-1">
                    <button class="btn btn-sm btn-ghost px-2" :disabled="busy || n === 0" :aria-label="`Move ${i.name} up`" @click="move(n, -1)">↑</button>
                    <button class="btn btn-sm btn-ghost px-2" :disabled="busy || n === c.items.length - 1" :aria-label="`Move ${i.name} down`" @click="move(n, 1)">↓</button>
                    <RowActions :label="i.name" :actions="[
                      { kind: 'removeItem', label: 'Remove from collection', primary: true, disabled: busy, run: () => removeItem(i) },
                      { kind: 'cover', label: 'Use as cover', show: !!i.imageUrl && i.imageUrl !== c.coverUrl && /^(https:|\/uploads\/)/.test(i.imageUrl), disabled: busy, run: () => useAsCover(i) },
                    ]" />
                  </span>
                </li>
              </ol>
            </div>
          </section>
        </div>
      </template>
    </LoadState>
  </div>
</template>
