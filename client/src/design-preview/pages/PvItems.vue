<script setup>
// DESIGN PREVIEW ONLY: Items (plan 4.4) with the item editor drawer. Sample data only.
import { ref, computed, reactive } from "vue";
import { Search, Plus, Pencil, MoreHorizontal, ImagePlus, Info, PackageOpen, Lock, GripVertical, Star } from "lucide-vue-next";
import { biz, can, done, notSaved } from "../store.js";
import { rwf } from "../data.js";
import { itemStatus } from "../ui/status.js";
import { confirmDialog } from "../../composables/useConfirm.js";
import PvTag from "../ui/PvTag.vue";
import PvSwitch from "../ui/PvSwitch.vue";
import PvDrawer from "../ui/PvDrawer.vue";
import PvTabs from "../ui/PvTabs.vue";
import PvState from "../ui/PvState.vue";
import PvThumb from "../ui/PvThumb.vue";

// Staff with orders.manage but not menu.manage get the availability-only mode (B-28).
const availabilityOnly = computed(() => !can("menu.manage"));

const q = ref("");
const status = ref("All");
const sort = ref("Category");
const cat = ref("All");
const cats = computed(() => ["All", ...new Set(biz.value.items.map((i) => i.category))]);
const STATUSES = ["All", "Published", "Draft", "Sold out", "Low stock", "Removed"];

const list = computed(() => {
  let l = biz.value.items.filter((i) => {
    if (q.value && !i.name.toLowerCase().includes(q.value.toLowerCase())) return false;
    if (cat.value !== "All" && i.category !== cat.value) return false;
    const st = status.value;
    if (st === "Published") return i.status === "published";
    if (st === "Draft") return i.status === "draft";
    if (st === "Sold out") return !i.available && i.status !== "removed";
    if (st === "Low stock") return i.stock != null && i.low != null && i.stock <= i.low;
    if (st === "Removed") return i.status === "removed";
    return true;
  });
  const by = { Category: (a, b) => a.category.localeCompare(b.category), Name: (a, b) => a.name.localeCompare(b.name), "Price: low to high": (a, b) => a.price - b.price, "Best-selling": (a, b) => b.sold30 - a.sold30 };
  return [...l].sort(by[sort.value]);
});

const selected = ref([]);
const allOn = computed({
  get: () => list.value.length > 0 && list.value.filter((i) => i.status !== "removed").every((i) => selected.value.includes(i.id)),
  set: (v) => (selected.value = v ? list.value.filter((i) => i.status !== "removed").map((i) => i.id) : []),
});
function bulk(label) {
  done(`${label}: ${selected.value.length} items`);
  selected.value = [];
}

// Editor
const editing = ref(null);
const form = reactive({});
const dirty = ref(false);
const tab = ref("details");
function edit(it) {
  Object.assign(form, it ? { ...it } : { id: null, name: "", category: "", type: "Product", price: "", description: "", status: "draft", available: true, stock: null, low: null, slideshow: false, tone: "#56697E" });
  form.track = form.stock != null;
  editing.value = it || { new: true };
  dirty.value = false;
  tab.value = "details";
}
async function close() {
  if (dirty.value && !(await confirmDialog({ title: "Discard your changes?", body: "You changed this item but didn't save it.", confirmLabel: "Discard changes", cancelLabel: "Keep editing", danger: true }))) return;
  editing.value = null;
}
function save(draft) {
  done(draft ? "Saved as draft" : "Item saved");
  dirty.value = false;
  editing.value = null;
}
async function archive(it) {
  if (await confirmDialog({ title: `Archive ${it.name}?`, body: "Customers won't see it. You can restore it from the Archived view.", confirmLabel: "Archive" })) done("Archived");
}
const preview = computed(() => Number(form.price) || 0);
</script>

<template>
  <Teleport to="#pv-actions" defer>
    <button v-if="!availabilityOnly" class="btn btn-primary hidden sm:inline-flex" @click="edit(null)"><Plus class="h-4 w-4" /> Add item</button>
  </Teleport>

  <p v-if="availabilityOnly" class="mb-4 flex items-start gap-2 rounded-xl border border-line bg-card px-4 py-3 text-sm"><Info class="mt-0.5 h-4 w-4 shrink-0 text-[#193B50]" aria-hidden="true" /> <span><strong>Availability only.</strong> You can mark items sold out or available. Editing items needs the "Manage items" permission.</span></p>

  <PvState empty-title="Add your first item" empty-text="Products, services or food: give each item a name, a price and a photo. You can keep it as a draft until it's ready." :empty-icon="PackageOpen">
    <template #empty-actions><button class="btn btn-primary" @click="edit(null)"><Plus class="h-4 w-4" /> Add item</button></template>

    <div class="flex flex-wrap items-center gap-2">
      <label class="relative min-w-[14rem] flex-1 sm:max-w-xs">
        <span class="sr-only">Search items</span>
        <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" />
        <input v-model="q" class="field !pl-9" placeholder="Search items" />
      </label>
      <label><span class="sr-only">Status</span><select v-model="status" class="field !w-auto"><option v-for="s in STATUSES" :key="s">{{ s }}</option></select></label>
      <label class="inline-flex items-center gap-2 text-sm text-muted">Sort <select v-model="sort" class="field !w-auto"><option>Category</option><option>Name</option><option>Price: low to high</option><option>Best-selling</option></select></label>
    </div>
    <div class="no-scrollbar mt-3 flex gap-2 overflow-x-auto" aria-label="Categories">
      <button v-for="c in cats" :key="c" class="chip shrink-0" :class="cat === c && 'chip-on'" :aria-pressed="cat === c" @click="cat = c">{{ c }}</button>
    </div>

    <!-- Bulk bar -->
    <div v-if="selected.length && !availabilityOnly" class="sticky top-[calc(var(--pv-top)+3.75rem)] z-10 mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-[#193B50] px-4 py-2 text-sm text-white shadow-lg lg:top-[calc(var(--pv-top)+4.25rem)]">
      <strong class="num mr-2">{{ selected.length }} selected</strong>
      <button class="btn btn-sm bg-white/15 text-white hover:bg-white/25" @click="bulk('Published')">Publish</button>
      <button class="btn btn-sm bg-white/15 text-white hover:bg-white/25" @click="bulk('Moved to draft')">Move to draft</button>
      <button class="btn btn-sm bg-white/15 text-white hover:bg-white/25" @click="bulk('Marked sold out')">Sold out</button>
      <button class="btn btn-sm bg-white/15 text-white hover:bg-white/25" @click="bulk('Marked available')">Available</button>
      <button class="btn btn-sm bg-white/15 text-white hover:bg-white/25" @click="bulk('Archived')">Archive</button>
      <button class="ml-auto text-sm font-semibold underline" @click="selected = []">Clear</button>
    </div>

    <!-- Desktop/tablet list -->
    <div class="mt-3 hidden overflow-hidden rounded-2xl border border-line bg-card md:block">
      <table class="w-full text-left text-sm">
        <thead class="bg-[#F1F4F2] text-xs uppercase tracking-wide text-[#193B50]">
          <tr>
            <th v-if="!availabilityOnly" class="w-12 px-4 py-3"><input v-model="allOn" type="checkbox" class="h-4 w-4 accent-[#159B83]" aria-label="Select all items" /></th>
            <th class="px-4 py-3">Item</th><th class="px-4 py-3 text-right">Price</th><th class="hidden px-4 py-3 text-right lg:table-cell">Sold · 30 d</th><th class="px-4 py-3">Available</th><th v-if="!availabilityOnly" class="px-4 py-3 text-right"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="it in list" :key="it.id" class="border-t border-line" :class="it.status === 'removed' && 'bg-danger-soft/40'">
            <td v-if="!availabilityOnly" class="px-4 py-3"><input v-if="it.status !== 'removed'" v-model="selected" :value="it.id" type="checkbox" class="h-4 w-4 accent-[#159B83]" :aria-label="`Select ${it.name}`" /></td>
            <td class="px-4 py-3">
              <div class="flex items-center gap-3">
                <PvThumb :name="it.name" :tone="it.tone" />
                <div class="min-w-0">
                  <p class="truncate font-semibold">{{ it.name }}</p>
                  <p class="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    {{ it.category }} · {{ it.type }}
                    <PvTag v-for="[l, t] in itemStatus(it)" :key="l" :tone="t">{{ l }}</PvTag>
                    <PvTag v-if="it.slideshow" tone="info" :icon="Star">In slideshow</PvTag>
                    <span v-if="it.stock != null && it.status !== 'removed'" class="num">Stock {{ it.stock }}</span>
                  </p>
                </div>
              </div>
            </td>
            <td class="num px-4 py-3 text-right font-semibold">{{ rwf(it.price) }}</td>
            <td class="num hidden px-4 py-3 text-right lg:table-cell">{{ it.sold30 || "—" }}</td>
            <td class="px-4 py-3">
              <span v-if="it.status === 'removed'" class="text-xs">—</span>
              <PvSwitch v-else v-model="it.available" :label="`${it.name} available`" on="Available" off="Sold out" />
            </td>
            <td v-if="!availabilityOnly" class="px-4 py-3 text-right">
              <p v-if="it.status === 'removed'" class="ml-auto max-w-[13rem] text-xs text-danger">Removed by IsokoHub. <button class="font-semibold underline" @click="notSaved('Opens Support with the item prefilled.')">Contact support</button></p>
              <div v-else class="flex justify-end gap-1">
                <button class="ab inline-flex h-10 w-10 items-center justify-center rounded-full" :aria-label="`Edit ${it.name}`" @click="edit(it)"><Pencil class="h-4 w-4" /></button>
                <button class="ab inline-flex h-10 w-10 items-center justify-center rounded-full" :aria-label="`More actions for ${it.name}`" @click="archive(it)"><MoreHorizontal class="h-4 w-4" /></button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <div class="flex items-center justify-between border-t border-line px-4 py-2.5 text-sm text-muted"><span class="num">1–{{ list.length }} of {{ list.length }}</span><span>50 per page</span></div>
    </div>

    <!-- Phone cards -->
    <ul class="mt-3 space-y-2 md:hidden">
      <li v-for="it in list" :key="it.id" class="rounded-xl border border-line bg-card p-3">
        <div class="flex gap-3">
          <PvThumb :name="it.name" :tone="it.tone" size="h-14 w-14" />
          <div class="min-w-0 flex-1">
            <p class="font-semibold leading-snug">{{ it.name }}</p>
            <p class="num text-sm font-bold">{{ rwf(it.price) }}</p>
            <p class="mt-1 flex flex-wrap gap-1"><PvTag v-for="[l, t] in itemStatus(it)" :key="l" :tone="t">{{ l }}</PvTag></p>
          </div>
        </div>
        <p v-if="it.status === 'removed'" class="mt-2 text-xs text-danger">Removed by IsokoHub. Contact support.</p>
        <div v-else class="mt-2 flex items-center justify-between border-t border-line pt-2">
          <PvSwitch v-model="it.available" :label="`${it.name} available`" on="Available" off="Sold out" />
          <button v-if="!availabilityOnly" class="btn btn-outline btn-sm" @click="edit(it)"><Pencil class="h-4 w-4" /> Edit</button>
        </div>
      </li>
    </ul>
  </PvState>

  <!-- Phone sticky action -->
  <div v-if="!availabilityOnly" class="fixed inset-x-0 bottom-[3.6rem] z-20 border-t border-line bg-white/95 p-3 backdrop-blur sm:hidden">
    <button class="btn btn-primary w-full" @click="edit(null)"><Plus class="h-4 w-4" /> Add item</button>
  </div>

  <!-- Item editor -->
  <PvDrawer :open="!!editing" :title="editing?.new ? 'New item' : form.name" :subtitle="editing?.new ? 'Products, services or food' : `${form.category} · ${form.type}`" @close="close">
    <PvTabs v-model="tab" label="Item editor" :tabs="[{ key: 'details', label: 'Details' }, { key: 'photos', label: 'Photos' }, { key: 'stock', label: 'Stock & availability' }, { key: 'visibility', label: 'Visibility' }]" />
    <div class="mt-5" @input="dirty = true" @change="dirty = true">
      <template v-if="tab === 'details'">
        <label class="label" for="pv-name">Name</label>
        <input id="pv-name" v-model="form.name" class="field" placeholder="e.g. Cement 50 kg, Gel manicure, Banana cake" />
        <div class="mt-4 grid gap-4 sm:grid-cols-2">
          <div><label class="label" for="pv-price">Price (RWF)</label><input id="pv-price" v-model="form.price" inputmode="numeric" class="field num" /></div>
          <div>
            <span class="label">Type</span>
            <div class="flex gap-2"><button v-for="t in ['Product', 'Service']" :key="t" type="button" class="chip flex-1 !min-h-11 justify-center" :class="form.type === t && 'chip-on'" :aria-pressed="form.type === t" @click="form.type = t; dirty = true">{{ t }}</button></div>
          </div>
        </div>
        <label class="label mt-4" for="pv-cat">Shop category</label>
        <input id="pv-cat" v-model="form.category" class="field" list="pv-cats" />
        <datalist id="pv-cats"><option v-for="c in cats.slice(1)" :key="c" :value="c" /></datalist>
        <p class="hint">Your own grouping on your shop page.</p>
        <label class="label mt-4" for="pv-isk">IsokoHub category <span class="font-normal text-muted">(optional · Phase 3)</span></label>
        <select id="pv-isk" class="field" disabled><option>Choose later</option></select>
        <label class="label mt-4" for="pv-desc">Description</label>
        <textarea id="pv-desc" v-model="form.description" rows="3" class="field" placeholder="What's included, sizes, duration…" />
        <p v-if="preview" class="mt-3 rounded-lg bg-paper-2 px-3 py-2 text-sm">Customers see <strong class="num">{{ rwf(preview) }}</strong>{{ form.type === "Service" ? " per booking" : "" }}.</p>
      </template>

      <template v-else-if="tab === 'photos'">
        <p class="text-sm text-ink-2">Up to 6 photos. Drag to reorder; the first is the main photo. <span class="text-muted">(Phase 3)</span></p>
        <div class="mt-3 grid grid-cols-3 gap-2">
          <div class="relative flex aspect-square items-center justify-center rounded-xl text-lg font-bold text-white" :style="{ background: form.tone }">
            Main<GripVertical class="absolute left-1 top-1 h-4 w-4 opacity-70" aria-hidden="true" />
          </div>
          <button v-for="i in 2" :key="i" type="button" class="flex aspect-square flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-line-2 text-xs font-semibold text-muted hover:border-[#159B83] hover:text-[#0E7A67]" @click="notSaved('The photo picker and cropper are reused from the current editor.')">
            <ImagePlus class="h-5 w-5" aria-hidden="true" /> Add photo
          </button>
        </div>
        <label class="mt-4 flex min-h-11 items-center justify-between gap-3 rounded-xl border border-line px-3"><span class="text-sm font-semibold">Show at the top of my shop (slideshow)</span><PvSwitch v-model="form.slideshow" label="Show in slideshow" hide-text /></label>
      </template>

      <template v-else-if="tab === 'stock'">
        <label class="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-line px-3"><span class="text-sm font-semibold">Available to order</span><PvSwitch v-model="form.available" label="Available to order" on="Available" off="Sold out" /></label>
        <label class="mt-3 flex min-h-11 items-center justify-between gap-3 rounded-xl border border-line px-3"><span class="text-sm font-semibold">Track stock <span class="font-normal text-muted">(optional)</span></span><PvSwitch v-model="form.track" label="Track stock" hide-text /></label>
        <div v-if="form.track" class="mt-3 grid gap-4 sm:grid-cols-2">
          <div><label class="label" for="pv-stock">In stock</label><input id="pv-stock" v-model="form.stock" inputmode="numeric" class="field num" /></div>
          <div><label class="label" for="pv-low">Warn me below</label><input id="pv-low" v-model="form.low" inputmode="numeric" class="field num" /></div>
          <p class="hint sm:col-span-2">Stock goes down when an order is placed and back up if it's cancelled. It never goes below zero. Adjustments need a reason and are kept in a history.</p>
        </div>
        <p v-else class="hint mt-2">Without tracking, the item stays available until you mark it sold out (today's behaviour).</p>
      </template>

      <template v-else>
        <fieldset class="space-y-2">
          <legend class="label">Who can see this item?</legend>
          <label class="flex cursor-pointer gap-3 rounded-xl border p-3" :class="form.status === 'published' ? 'border-[#159B83] bg-[#DDF3EE]/50' : 'border-line'">
            <input v-model="form.status" type="radio" value="published" class="mt-1 accent-[#159B83]" />
            <span><strong>Published</strong><br /><span class="text-sm text-ink-2">Customers can find and order it.</span></span>
          </label>
          <label class="flex cursor-pointer gap-3 rounded-xl border p-3" :class="form.status === 'draft' ? 'border-[#F4A340] bg-[#FDEBD3]/40' : 'border-line'">
            <input v-model="form.status" type="radio" value="draft" class="mt-1 accent-[#F4A340]" />
            <span><strong>Draft</strong><br /><span class="text-sm text-ink-2">Only you and your team see it, in the workspace and your private preview. It never appears in search, collections or checkout.</span></span>
          </label>
        </fieldset>
        <p class="mt-3 flex items-center gap-2 text-xs text-muted"><Lock class="h-3.5 w-3.5" aria-hidden="true" /> IsokoHub admins can inspect drafts for moderation, clearly labelled.</p>
      </template>
    </div>
    <template #footer>
      <span v-if="dirty" class="mr-auto self-center text-xs font-semibold text-warn">Unsaved changes</span>
      <button class="btn btn-ghost" @click="close">Cancel</button>
      <button v-if="editing?.new" class="btn btn-outline" @click="save(true)">Save as draft</button>
      <button class="btn btn-primary" @click="save(false)">Save</button>
    </template>
  </PvDrawer>
</template>
