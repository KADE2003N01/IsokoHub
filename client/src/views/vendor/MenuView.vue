<script setup>
import { ref, computed, onMounted } from "vue";
import api, { errMsg } from "../../composables/useApi.js";
import { useToast } from "../../composables/useToast.js";
import { rwf, num } from "../../lib/format.js";
import FoodImage from "../../components/ui/FoodImage.vue";
import { exampleItemPhoto } from "../../lib/marketplace.js";
import ConfirmDialog from "../../components/ui/ConfirmDialog.vue";
import EmptyState from "../../components/ui/EmptyState.vue";
import MenuItemModal from "../../components/vendor/MenuItemModal.vue";
import RowActions from "../../components/platform/RowActions.vue";
import BulkBar from "../../components/platform/BulkBar.vue";
import BulkButton from "../../components/platform/BulkButton.vue";
import SelectBox from "../../components/platform/SelectBox.vue";
import { useSelection } from "../../lib/bulkActions.js";
import { confirmDialog } from "../../composables/useConfirm.js";

const toast = useToast();
const items = ref([]);
const loading = ref(true);
const search = ref("");
const cat = ref("");
const editing = ref(null);
const modalOpen = ref(false);
const removing = ref(null);
const removeBusy = ref(false);
const toggling = ref(null);

async function load() {
  try {
    const { data } = await api.get("/vendor/menu");
    items.value = data.items;
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const categories = computed(() => [...new Set(items.value.map((i) => i.category).filter(Boolean))].sort());
const filtered = computed(() => {
  const s = search.value.trim().toLowerCase();
  return items.value.filter(
    (i) => (!cat.value || i.category === cat.value) && (!s || i.name.toLowerCase().includes(s) || (i.description || "").toLowerCase().includes(s)),
  );
});
const groups = computed(() => {
  const m = new Map();
  for (const i of filtered.value) {
    const k = i.category || "Uncategorised";
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(i);
  }
  return [...m.entries()];
});
const soldOut = computed(() => items.value.filter((i) => !i.is_available).length);

function openNew() {
  editing.value = null;
  modalOpen.value = true;
}
function openEdit(item) {
  editing.value = item;
  modalOpen.value = true;
}
function onSaved(item) {
  const idx = items.value.findIndex((i) => i.id === item.id);
  if (idx >= 0) items.value[idx] = { ...items.value[idx], ...item };
  else items.value.push(item);
  modalOpen.value = false;
}

async function toggle(item) {
  toggling.value = item.id;
  try {
    const { data } = await api.patch(`/vendor/menu/${item.id}/availability`);
    item.is_available = data.item.is_available;
    item.is_available ? toast.success(`Customers can order ${item.name} again.`, "Available again") : toast.warning(`${item.name} can't be ordered until you switch it back on.`, "Marked sold out");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    toggling.value = null;
  }
}

// ── Ticked items: the same change for many at once. Each item still goes through the same
// request as doing it by hand (the server checks each one).
const sel = useSelection(() => filtered.value);
const live = (i) => !i.removed_at;
const toSoldOut = computed(() => sel.items.filter((i) => live(i) && i.is_available));
const toAvailable = computed(() => sel.items.filter((i) => live(i) && !i.is_available));
const toShowcase = computed(() => sel.items.filter((i) => live(i) && i.image_url && !i.showcase_position));
const bulkBusy = ref(false);
async function eachItem(list, fn) {
  const failed = [];
  for (const i of list) {
    try {
      await fn(i);
    } catch (e) {
      failed.push(`${i.name}: ${errMsg(e)}`);
    }
  }
  if (failed.length) toast.error(failed.slice(0, 3).join(" · ") + (failed.length > 3 ? ` · and ${failed.length - 3} more` : ""), `${failed.length} not done`);
  return list.length - failed.length;
}
async function bulkAvailability(makeAvailable) {
  const list = makeAvailable ? toAvailable.value : toSoldOut.value;
  bulkBusy.value = true;
  // The switch flips the state, so it is only sent for items currently in the other state.
  const n = await eachItem(list, async (i) => {
    const { data } = await api.patch(`/vendor/menu/${i.id}/availability`);
    i.is_available = data.item.is_available;
  });
  bulkBusy.value = false;
  if (n) makeAvailable ? toast.success(`${n} ${n === 1 ? "item" : "items"} can be ordered again.`, "Available again") : toast.warning(`${n} ${n === 1 ? "item" : "items"} can't be ordered until you switch them back on.`, "Marked sold out");
  sel.clear();
}
async function bulkShowcase() {
  const current = items.value.filter((i) => i.showcase_position && i.image_url && !i.removed_at).sort((a, b) => a.showcase_position - b.showcase_position).map((i) => i.id);
  const adding = toShowcase.value.map((i) => i.id);
  if (current.length + adding.length > 8) return toast.error(`Your slideshow holds 8 items and already has ${current.length}. Tick at most ${8 - current.length}, or take some out in Shop settings.`, "Too many for the slideshow");
  bulkBusy.value = true;
  try {
    await api.put("/vendor/showcase", { item_ids: [...current, ...adding] });
    await load();
    toast.success(`${adding.length} ${adding.length === 1 ? "item" : "items"} added to the top of your shop. Change the order in Shop settings.`, "Slideshow updated");
    sel.clear();
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    bulkBusy.value = false;
  }
}
async function bulkRemove() {
  const list = sel.items;
  const ok = await confirmDialog({ title: `Remove ${list.length} ${list.length === 1 ? "item" : "items"}?`, body: "They disappear from your shop straight away. Past orders that included them are kept.", confirmLabel: "Remove all", danger: true });
  if (!ok) return;
  bulkBusy.value = true;
  const removed = new Set();
  const n = await eachItem(list, async (i) => {
    await api.delete(`/vendor/menu/${i.id}`);
    removed.add(i.id);
  });
  items.value = items.value.filter((i) => !removed.has(i.id));
  bulkBusy.value = false;
  if (n) toast.success(`${n} ${n === 1 ? "item was" : "items were"} removed. Past orders keep them in their history.`, "Items removed");
  sel.clear();
}

async function confirmRemove() {
  removeBusy.value = true;
  try {
    await api.delete(`/vendor/menu/${removing.value.id}`);
    items.value = items.value.filter((i) => i.id !== removing.value.id);
    toast.success(`${removing.value.name} was removed. Past orders keep it in their history.`, "Item removed");
    removing.value = null;
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    removeBusy.value = false;
  }
}
</script>

<template>
  <div>
    <Teleport to="#vendor-actions" defer>
      <button class="btn btn-primary" @click="openNew">Add item</button>
    </Teleport>

    <div class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
      <SelectBox v-if="filtered.length" class="-ml-2 hidden sm:inline-flex" :checked="sel.allOnPage" :indeterminate="sel.someOnPage" label="Select all items shown" @toggle="sel.togglePage()" />
      <input v-model="search" type="search" class="field sm:max-w-xs" placeholder="Search your items" />
      <p class="text-sm text-muted">
        <span class="num font-semibold text-ink">{{ items.length }}</span> items
        <template v-if="soldOut"> · <span class="num font-semibold text-danger">{{ soldOut }}</span> sold out</template>
      </p>
    </div>
    <div class="no-scrollbar -mx-4 mb-5 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
      <button class="chip" :class="!cat && 'chip-on'" @click="cat = ''">All</button>
      <button v-for="c in categories" :key="c" class="chip" :class="cat === c && 'chip-on'" @click="cat = cat === c ? '' : c">{{ c }}</button>
    </div>

    <BulkBar :count="sel.count" @clear="sel.clear()">
      <SelectBox class="sm:hidden" :checked="sel.allOnPage" :indeterminate="sel.someOnPage" label="Select all items shown" @toggle="sel.togglePage()" />
      <BulkButton kind="soldOut" label="Mark sold out" :count="bulkBusy ? 0 : toSoldOut.length" @click="bulkAvailability(false)" />
      <BulkButton kind="available" label="Make available" :count="bulkBusy ? 0 : toAvailable.length" @click="bulkAvailability(true)" />
      <BulkButton kind="showcase" label="Add to slideshow" :count="bulkBusy ? 0 : toShowcase.length" @click="bulkShowcase" />
      <BulkButton kind="removeItem" :count="bulkBusy ? 0 : sel.count" @click="bulkRemove" />
    </BulkBar>

    <div v-if="loading" class="space-y-2">
      <div v-for="i in 5" :key="i" class="skeleton h-20" />
    </div>
    <EmptyState v-else-if="!items.length" title="You have no items yet" body="Add what you sell, with prices and a photo. Customers can order as soon as you're open.">
      <button class="btn btn-primary" @click="openNew">Add your first item</button>
    </EmptyState>
    <EmptyState v-else-if="!filtered.length" title="No matches" body="None of your items match that search." />

    <div v-else class="space-y-6">
      <section v-for="[name, list] in groups" :key="name">
        <h2 class="eyebrow mb-2">{{ name }} <span class="num">· {{ list.length }}</span></h2>
        <ul class="card divide-y divide-line">
          <li v-for="item in list" :key="item.id" class="flex items-center gap-2 py-3 pl-1 pr-3 sm:gap-3" :class="[!item.is_available && 'bg-paper/70', sel.has(item) && '!bg-[#159B83]/5']">
            <SelectBox :checked="sel.has(item)" :label="`Select ${item.name}`" @toggle="sel.toggle(item)" />
            <FoodImage :src="item.image_url" :example="exampleItemPhoto(item)" compact-tag :alt="item.name" class="h-14 w-14 shrink-0 text-xs sm:h-16 sm:w-16" :class="!item.is_available && 'opacity-50 grayscale'" rounded="rounded-md" />
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-baseline gap-x-2">
                <p class="font-semibold" :class="!item.is_available && 'text-muted'">{{ item.name }}</p>
                <span v-if="item.removed_at" class="tag bg-danger-soft text-danger ring-1 ring-danger/20">Removed by IsokoHub</span>
                <span v-else-if="!item.is_available" class="tag bg-paper-2 text-ink-2 ring-1 ring-line">Sold out</span>
                <span v-if="item.kind" class="tag bg-paper-2 text-ink-2 ring-1 ring-line">{{ item.kind === "SERVICE" ? "Service" : "Product" }}</span>
                <span v-if="item.showcase_position && item.image_url" class="tag bg-[#E3F3EF] text-[#0F6E5D] ring-1 ring-[#159B83]/25">In top slideshow</span>
              </div>
              <p v-if="item.removed_at" class="text-xs text-danger">Customers can't see or order this. Reason: “{{ item.removed_reason }}”. Contact IsokoHub support if you think this is a mistake.</p>
              <p class="line-clamp-1 text-sm text-muted">{{ item.description || "No description" }}</p>
              <p class="mt-0.5 text-xs text-muted sm:hidden"><span class="num font-semibold text-ink">{{ rwf(item.price) }}</span> · {{ item.sold_30d }} sold</p>
            </div>
            <div class="hidden w-28 text-right sm:block">
              <p class="num font-semibold">{{ rwf(item.price) }}</p>
            </div>
            <div class="hidden w-32 text-right text-sm md:block">
              <p class="num"><span class="font-semibold">{{ item.sold_30d }}</span> <span class="text-muted">sold</span></p>
              <p class="num text-xs text-muted">{{ num(item.revenue_30d) }} RWF / 30d</p>
            </div>
            <button
              class="relative h-6 w-11 shrink-0 rounded-full transition"
              :class="item.is_available ? 'bg-forest' : 'bg-line-2'"
              :disabled="toggling === item.id || !!item.removed_at"
              :title="item.is_available ? 'Available — click to mark sold out' : 'Sold out — click to make available'"
              role="switch"
              :aria-checked="item.is_available"
              @click="toggle(item)"
            >
              <span class="absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all" :class="item.is_available ? 'left-[22px]' : 'left-0.5'" />
            </button>
            <RowActions class="shrink-0" :label="item.name" :actions="[
              { kind: 'edit', primary: true, disabled: !!item.removed_at, hint: 'IsokoHub removed this listing', run: () => openEdit(item) },
              { kind: 'removeItem', label: 'Remove item', primary: true, run: () => (removing = item) },
            ]" />
          </li>
        </ul>
      </section>
    </div>

    <MenuItemModal :open="modalOpen" :item="editing" :categories="categories" @close="modalOpen = false" @saved="onSaved" />
    <ConfirmDialog
      :open="!!removing"
      :title="`Remove ${removing?.name || ''}?`"
      body="It disappears from your shop straight away. Past orders that included it are kept."
      confirm-label="Remove item"
      danger
      :busy="removeBusy"
      @close="removing = null"
      @confirm="confirmRemove"
    />
  </div>
</template>
