<script setup>
// Marketplace: listings, categories (marketplace.manage), reviews (reviews.moderate: hide /
// restore with a reason; hidden reviews leave the public page and the rating) and promotions.
import { ref, onMounted, watch, computed } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { rwf, when } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Pager from "../../../components/platform/Pager.vue";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import BulkBar from "../../../components/platform/BulkBar.vue";
import BulkButton from "../../../components/platform/BulkButton.vue";
import SelectBox from "../../../components/platform/SelectBox.vue";
import { runBulk, reportBulk, useSelection } from "../../../lib/bulkActions.js";

const platform = usePlatformStore();
const toast = useToast();
const tabs = computed(() => [
  ...(platform.can("marketplace.view") ? [{ key: "listings", label: "Listings" }, { key: "categories", label: "Categories" }, { key: "promotions", label: "Promotions" }] : []),
  ...(platform.can("reviews.moderate") ? [{ key: "reviews", label: "Reviews" }] : []),
]);
const tab = ref(tabs.value[0]?.key || "reviews");
const q = ref("");
const state = ref("");
const listings = usePlatformList("/marketplace/listings", () => ({ q: q.value.trim(), state: state.value }));
const promos = usePlatformList("/marketplace/promotions", () => ({}));
const reviewState = ref("");
const reviews = usePlatformList("/marketplace/reviews", () => ({ state: reviewState.value }));
const cats = ref([]);
const catError = ref("");
async function loadCats() {
  try {
    cats.value = (await platformApi.get("/marketplace/categories")).data.categories;
  } catch (e) {
    catError.value = platformError(e);
  }
}
function loadTab() {
  if (tab.value === "listings") listings.load(1);
  if (tab.value === "promotions") promos.load(1);
  if (tab.value === "reviews") reviews.load(1);
  if (tab.value === "categories") loadCats();
}
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => listings.load(1), 300))));
watch(state, () => listings.load(1));
watch(reviewState, () => reviews.load(1));
watch(tab, loadTab);
onMounted(loadTab);

async function newCategory() {
  const res = await runAction({ title: "New category", reason: "optional", confirmLabel: "Create", fields: [{ key: "name", label: "Name", required: true }, { key: "description", label: "Description" }, { key: "sortOrder", label: "Sort order", type: "number", value: "0" }], request: (v) => platformApi.post("/marketplace/categories", v) });
  if (res) (toast.success("Category created."), loadCats());
}
async function toggleCategory(c) {
  const res = await runAction({ title: `${c.is_active ? "Hide" : "Show"} “${c.name}”`, reason: "optional", confirmLabel: c.is_active ? "Hide" : "Show", body: c.is_active ? "It disappears from the marketplace's category list. Items keep their category text." : "It appears in the marketplace's category list again.", request: () => platformApi.patch(`/marketplace/categories/${c.id}`, { isActive: !c.is_active }) });
  if (res) loadCats();
}
async function moderate(r, hide) {
  const res = await runAction({
    title: hide ? "Hide this review" : "Restore this review",
    body: hide ? "It disappears from the shop's public page and no longer counts in its rating. The customer and the shop don't see your reason." : "It becomes public again and counts in the rating.",
    danger: hide,
    confirmLabel: hide ? "Hide review" : "Restore review",
    request: (v) => platformApi.post(`/marketplace/reviews/${r.id}/${hide ? "hide" : "restore"}`, v),
  });
  if (res) (toast.success(hide ? "Review hidden." : "Review restored."), reviews.load());
}
// Owner only: take a listing off the marketplace (kept for orders and history) or put it back.
async function moderateListing(i, remove) {
  const res = await runAction({
    title: remove ? `Remove “${i.name}” from the marketplace` : `Restore “${i.name}”`,
    body: remove
      ? "Customers can't see or order it, and the business can't switch it back on. Nothing is deleted: past orders keep it and you can restore it later. The business sees your reason."
      : "It becomes visible again (if the business keeps it available).",
    danger: remove,
    confirmLabel: remove ? "Remove listing" : "Restore listing",
    request: (v) => platformApi.post(`/marketplace/listings/${i.id}/${remove ? "remove" : "restore"}`, v),
  });
  if (res) (toast.success(remove ? "Listing removed." : "Listing restored."), listings.load());
}
// Ticked listings (owner only): remove many from the marketplace, or restore them. One reason
// for the group; each listing is still sent, checked and audited on its own.
const listingSel = useSelection(() => listings.items);
const toRemove = computed(() => listingSel.items.filter((i) => !i.removed_at));
const toRestore = computed(() => listingSel.items.filter((i) => i.removed_at));
async function bulkListings(remove) {
  const items = remove ? toRemove.value : toRestore.value;
  const res = await runBulk({
    items,
    title: remove ? `Remove ${items.length} listings from the marketplace` : `Restore ${items.length} listings`,
    body: remove
      ? "Customers can't see or order them, and the businesses can't switch them back on. Nothing is deleted: past orders keep them and you can restore them later. Each business sees your reason."
      : "They become visible again (where the business keeps them available).",
    danger: remove,
    confirmLabel: remove ? "Remove all" : "Restore all",
    run: (i, v) => platformApi.post(`/marketplace/listings/${i.id}/${remove ? "remove" : "restore"}`, v),
  });
  if (!res) return;
  reportBulk(toast, res, remove ? "Removed" : "Restored", (i) => i.name, ["listing", "listings"]);
  listingSel.clear();
  listings.load();
}
const kindLabel = (k) => ({ PRODUCT: "Product", SERVICE: "Service" })[k] || "—";
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
</script>

<template>
  <div>
    <PageHeader eyebrow="Catalogue" title="Marketplace" description="What customers can browse: listings, categories, promotions, reviews and the site's own pictures." />
    <Tabs v-model="tab" :tabs="tabs" />

    <template v-if="tab === 'listings'">
      <div class="mb-4 flex flex-wrap gap-2">
        <input v-model="q" type="search" class="field max-w-sm" placeholder="Search items, categories or SHOP-000123" aria-label="Search listings" />
        <select v-model="state" class="field w-auto" aria-label="Listing state"><option value="">Live</option><option value="unavailable">Unavailable</option><option value="archived">Deleted by business</option><option value="removed">Removed by IsokoHub</option><option value="all">All</option></select>
      </div>
      <BulkBar :count="listingSel.count" @clear="listingSel.clear()">
        <BulkButton kind="removeItem" label="Remove from marketplace" :count="toRemove.length" @click="bulkListings(true)" />
        <BulkButton kind="restoreItem" label="Restore" :count="toRestore.length" @click="bulkListings(false)" />
      </BulkBar>
      <LoadState :loading="listings.loading" :error="listings.error" :empty="!listings.items.length" empty-text="No listings." @retry="listings.load()">
        <div class="overflow-x-auto rounded-xl border border-line bg-card">
          <table class="w-full min-w-[1150px] text-left text-sm">
            <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted"><tr><th v-if="platform.isOwner" class="dt-sel px-1 py-1"><SelectBox :checked="listingSel.allOnPage" :indeterminate="listingSel.someOnPage" label="Select every listing on this page" @toggle="listingSel.togglePage()" /></th><th class="whitespace-nowrap px-4 py-2.5">Item</th><th class="whitespace-nowrap px-4 py-2.5">Shop</th><th class="whitespace-nowrap px-4 py-2.5">Business ID</th><th class="whitespace-nowrap px-4 py-2.5">Type</th><th class="whitespace-nowrap px-4 py-2.5">Category</th><th class="whitespace-nowrap px-4 py-2.5">Price</th><th class="whitespace-nowrap px-4 py-2.5">State</th><th class="whitespace-nowrap px-4 py-2.5">Removal reason</th><th class="whitespace-nowrap px-4 py-2.5">Actions</th></tr></thead>
            <tbody>
              <tr v-for="i in listings.items" :key="i.id" class="border-b border-line last:border-0" :class="listingSel.has(i) && 'bg-[#159B83]/5'">
                <td v-if="platform.isOwner" class="dt-sel px-1 py-1"><SelectBox :checked="listingSel.has(i)" :label="`Select ${i.name}`" @toggle="listingSel.toggle(i)" /></td>
                <td class="px-4 py-3 font-medium">{{ i.name }}</td>
                <td class="px-4 py-3"><RouterLink v-if="i.vendor && platform.can('businesses.view')" :to="`${base}/businesses/${i.vendor.id}`" class="link">{{ i.vendor.shop_name }}</RouterLink><span v-else>{{ i.vendor?.shop_name }}</span></td>
                <td class="whitespace-nowrap px-4 py-3 font-mono text-xs">{{ i.vendor?.business_code || "—" }}</td>
                <td class="px-4 py-3 text-ink-2">{{ kindLabel(i.kind) }}</td>
                <td class="px-4 py-3 text-ink-2">{{ i.category || "—" }}</td>
                <td class="px-4 py-3 num">{{ rwf(i.price) }}</td>
                <td class="px-4 py-3">
                  <Badge v-if="i.removed_at" tone="bad">Removed by IsokoHub</Badge>
                  <Badge v-else :tone="i.is_archived ? 'muted' : i.is_available ? 'good' : 'warn'">{{ i.is_archived ? "Deleted by business" : i.is_available ? "Available" : "Unavailable" }}</Badge>
                </td>
                <td class="px-4 py-3 text-ink-2"><p class="min-w-[10rem] max-w-[16rem]">{{ i.removed_reason || "—" }}</p></td>
                <td class="px-4 py-3">
                  <RowActions :label="i.name" :actions="[
                    { kind: 'removeItem', label: 'Remove from marketplace', primary: true, show: platform.isOwner && !i.removed_at, run: () => moderateListing(i, true) },
                    { kind: 'restoreItem', label: 'Restore listing', primary: true, show: platform.isOwner && !!i.removed_at, run: () => moderateListing(i, false) },
                  ]" />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <Pager :page="listings.page" :pages="listings.pages" :total="listings.total" @go="listings.load" />
      </LoadState>
    </template>

    <template v-else-if="tab === 'categories'">
      <button v-if="platform.can('marketplace.manage')" class="btn btn-sm mb-4 bg-[#159B83] text-white" @click="newCategory">New category</button>
      <LoadState :error="catError" :empty="!cats.length" empty-text="No categories yet." @retry="loadCats">
        <ul class="divide-y divide-line rounded-xl border border-line bg-card">
          <li v-for="c in cats" :key="c.id" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
            <span><strong>{{ c.name }}</strong> <span class="text-xs text-muted">{{ c.items }} live items · /{{ c.slug }}</span></span>
            <span class="flex items-center gap-2"><Badge :tone="c.is_active ? 'good' : 'muted'">{{ c.is_active ? "Shown" : "Hidden" }}</Badge>
              <button v-if="platform.can('marketplace.manage')" class="btn btn-sm btn-outline" @click="toggleCategory(c)">{{ c.is_active ? "Hide" : "Show" }}</button></span>
          </li>
        </ul>
      </LoadState>
    </template>

    <template v-else-if="tab === 'promotions'">
      <LoadState :loading="promos.loading" :error="promos.error" :empty="!promos.items.length" empty-text="No promotions." @retry="promos.load()">
        <ul class="divide-y divide-line rounded-xl border border-line bg-card text-sm">
          <li v-for="p in promos.items" :key="p.id" class="flex flex-wrap justify-between gap-2 px-4 py-3">
            <span><strong class="num">{{ p.code }}</strong> · {{ p.vendor?.shop_name }} · {{ p.percent_off }}% off</span>
            <Badge :tone="p.is_active ? 'good' : 'muted'">{{ p.is_active ? "Active" : "Inactive" }}</Badge>
          </li>
        </ul>
        <Pager :page="promos.page" :pages="promos.pages" :total="promos.total" @go="promos.load" />
      </LoadState>
    </template>


    <template v-else>
      <select v-model="reviewState" class="field mb-4 w-auto" aria-label="Review filter"><option value="">All reviews</option><option value="visible">Visible</option><option value="hidden">Hidden</option></select>
      <LoadState :loading="reviews.loading" :error="reviews.error" :empty="!reviews.items.length" empty-text="No reviews." @retry="reviews.load()">
        <ul class="space-y-3">
          <li v-for="r in reviews.items" :key="r.id" class="rounded-xl border border-line bg-card p-4 text-sm">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span><strong>{{ "★".repeat(r.rating) }}{{ "☆".repeat(5 - r.rating) }}</strong> · {{ r.user?.name }} on {{ r.vendor?.shop_name }} · <span class="text-muted">{{ when(r.created_at) }}</span></span>
              <Badge v-if="r.hidden_at" value="REMOVED">Hidden</Badge>
            </div>
            <p class="mt-2 whitespace-pre-line">{{ r.comment || "(no comment)" }}</p>
            <p v-if="r.hidden_at" class="mt-2 text-xs text-muted">Hidden {{ when(r.hidden_at) }} by {{ r.hidden_by?.name || "—" }}: {{ r.hidden_reason }}</p>
            <button class="btn btn-sm mt-3" :class="r.hidden_at ? 'btn-outline' : 'btn-danger'" @click="moderate(r, !r.hidden_at)">{{ r.hidden_at ? "Restore" : "Hide" }}</button>
          </li>
        </ul>
        <Pager :page="reviews.page" :pages="reviews.pages" :total="reviews.total" @go="reviews.load" />
      </LoadState>
    </template>
  </div>
</template>
