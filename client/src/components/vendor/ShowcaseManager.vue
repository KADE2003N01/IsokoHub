<script setup>
// The slideshow at the top of the shop page: the cover first, then the listings chosen here
// (or with "Show at the top of my shop" when adding an item), in this order. Up to 8.
import { ref, computed, onMounted } from "vue";
import api, { errMsg } from "../../composables/useApi.js";
import { useToast } from "../../composables/useToast.js";
import { useShopStore } from "../../stores/shop.js";
import { assetUrl } from "../../lib/urls.js";
import { rwf } from "../../lib/format.js";
import Slideshow from "../ui/Slideshow.vue";

const MAX = 8;
const shop = useShopStore();
const toast = useToast();
const items = ref([]);
const chosen = ref([]); // item ids, in slideshow order
const saved = ref([]);
const loading = ref(true);
const saving = ref(false);
const adding = ref(false);

const byId = computed(() => new Map(items.value.map((i) => [i.id, i])));
const chosenItems = computed(() => chosen.value.map((id) => byId.value.get(id)).filter(Boolean));
const candidates = computed(() => items.value.filter((i) => i.image_url && !i.removed_at && !chosen.value.includes(i.id)));
const changed = computed(() => chosen.value.join(",") !== saved.value.join(","));
const preview = computed(() => [
  ...(shop.profile?.cover_url ? [{ key: "cover", url: shop.profile.cover_url, alt: "Cover photo" }] : []),
  ...chosenItems.value.map((i) => ({ key: i.id, url: i.image_url, alt: i.name, title: i.name, subtitle: rwf(i.price) })),
]);

async function load() {
  loading.value = true;
  try {
    const { data } = await api.get("/vendor/menu");
    items.value = data.items;
    saved.value = data.items.filter((i) => i.showcase_position && i.image_url).sort((a, b) => a.showcase_position - b.showcase_position).map((i) => i.id);
    chosen.value = [...saved.value];
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

function move(i, d) {
  const list = [...chosen.value];
  [list[i], list[i + d]] = [list[i + d], list[i]];
  chosen.value = list;
}
const remove = (id) => (chosen.value = chosen.value.filter((x) => x !== id));
function add(id) {
  if (chosen.value.length >= MAX) return;
  chosen.value = [...chosen.value, id];
  if (chosen.value.length >= MAX || !candidates.value.length) adding.value = false;
}

async function save() {
  saving.value = true;
  try {
    await api.put("/vendor/showcase", { item_ids: chosen.value });
    saved.value = [...chosen.value];
    toast.success("Customers now see this slideshow at the top of your shop.", "Slideshow saved");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <section id="slideshow" class="card p-5 sm:p-6">
    <h2 class="display text-xl font-semibold">Top-of-shop slideshow</h2>
    <p class="mt-1 text-sm text-muted">
      The first thing customers see, with your logo in front: your cover photo, then up to {{ MAX }} of your items or services.
      Tap an item in the slideshow and customers jump straight to it.
    </p>

    <div v-if="loading" class="skeleton mt-5 h-40 w-full" />
    <template v-else>
      <div class="mt-5 grid gap-5 lg:grid-cols-[1fr_1.1fr]">
        <div>
          <p class="text-sm font-semibold">In the slideshow <span class="font-normal text-muted">{{ chosen.length }} / {{ MAX }}</span></p>
          <ol v-if="chosenItems.length" class="mt-2 divide-y divide-line rounded-lg border border-line">
            <li v-for="(i, n) in chosenItems" :key="i.id" class="flex items-center gap-3 p-2">
              <span class="num w-5 text-center text-xs text-muted">{{ n + 1 }}</span>
              <img :src="assetUrl(i.image_url)" alt="" class="h-11 w-11 shrink-0 rounded-md object-cover" />
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-medium">{{ i.name }}</p>
                <p class="num text-xs text-muted">{{ rwf(i.price) }}<template v-if="!i.is_available"> · sold out today</template></p>
              </div>
              <button type="button" class="rounded p-1.5 text-ink-2 hover:bg-paper-2 disabled:opacity-30" :disabled="n === 0" :aria-label="`Move ${i.name} earlier`" @click="move(n, -1)">▲</button>
              <button type="button" class="rounded p-1.5 text-ink-2 hover:bg-paper-2 disabled:opacity-30" :disabled="n === chosenItems.length - 1" :aria-label="`Move ${i.name} later`" @click="move(n, 1)">▼</button>
              <button type="button" class="rounded px-2 py-1 text-xs font-semibold text-danger hover:bg-paper-2" @click="remove(i.id)">Take out</button>
            </li>
          </ol>
          <p v-else class="mt-2 rounded-lg border border-dashed border-line p-4 text-sm text-muted">
            No items yet{{ shop.profile?.cover_url ? ": only your cover photo is shown" : "" }}. Add items with photos below.
          </p>

          <div class="mt-3">
            <button v-if="!adding" type="button" class="btn btn-outline btn-sm" :disabled="chosen.length >= MAX || !candidates.length" @click="adding = true">
              {{ chosen.length >= MAX ? `Full (${MAX} items)` : candidates.length ? "Add an item" : "No other items with photos" }}
            </button>
            <div v-else class="rounded-lg border border-line p-2">
              <div class="mb-1 flex items-center justify-between px-1">
                <p class="text-xs font-semibold text-muted">Items with photos</p>
                <button type="button" class="text-xs font-semibold text-ink-2 hover:underline" @click="adding = false">Done</button>
              </div>
              <div class="max-h-56 overflow-y-auto">
                <button v-for="i in candidates" :key="i.id" type="button" class="flex w-full items-center gap-3 rounded-md p-1.5 text-left hover:bg-paper-2" @click="add(i.id)">
                  <img :src="assetUrl(i.image_url)" alt="" class="h-9 w-9 shrink-0 rounded object-cover" />
                  <span class="min-w-0 flex-1 truncate text-sm">{{ i.name }}</span>
                  <span class="text-xs font-semibold text-[#159B83]">+ Add</span>
                </button>
              </div>
            </div>
          </div>
          <p class="mt-3 text-xs text-muted">Only items with a photo can be shown. Items without one: add a photo from the Items page.</p>
        </div>

        <div>
          <p class="text-sm font-semibold">Preview</p>
          <div class="relative mt-2">
            <div class="h-56 overflow-hidden rounded-xl sm:h-72">
              <Slideshow v-if="preview.length" :slides="preview" label="Slideshow preview" />
              <div v-else class="flex h-full items-center justify-center bg-paper-2 text-sm text-muted">Nothing to show yet</div>
            </div>
            <img v-if="shop.profile?.image_url" :src="assetUrl(shop.profile.image_url)" alt="Your logo" class="absolute -bottom-6 left-4 z-20 h-16 w-16 rounded-xl border-4 border-card object-cover shadow-lg" />
          </div>
        </div>
      </div>

      <div class="mt-8 flex items-center justify-end gap-2">
        <button v-if="changed" type="button" class="btn btn-ghost" :disabled="saving" @click="chosen = [...saved]">Undo changes</button>
        <button type="button" class="btn btn-primary" :disabled="!changed || saving" @click="save">{{ saving ? "Saving…" : "Save slideshow" }}</button>
      </div>
    </template>
  </section>
</template>
