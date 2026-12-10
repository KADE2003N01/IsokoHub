<script setup>
// Collections (Owner only): hand-picked groups of real listings shown on the public site, such
// as "Home office" or "Back to school". Drafts stay private; a published collection with
// "Show on homepage" appears on the homepage in the chosen order.
import { ref, onMounted, watch } from "vue";
import { useRouter } from "vue-router";
import platformApi from "../../../lib/platformApi.js";
import { runAction } from "../../../lib/platformActions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { useToast } from "../../../composables/useToast.js";
import { assetUrl } from "../../../lib/urls.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Pager from "../../../components/platform/Pager.vue";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Tabs from "../../../components/platform/Tabs.vue";

const router = useRouter();
const toast = useToast();
const status = ref("");
const q = ref("");
const list = usePlatformList("/collections", () => ({ status: status.value, q: q.value.trim() }));
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => list.load(1), 300))));
watch(status, () => list.load(1));
onMounted(() => list.load(1));

async function create() {
  const res = await runAction({
    title: "New collection",
    body: "It starts as a private draft. Add listings, then publish it.",
    reason: false,
    confirmLabel: "Create draft",
    fields: [
      { key: "title", label: "Title", required: true, placeholder: "e.g. Home office essentials" },
      { key: "description", label: "Short description (optional)", type: "textarea" },
    ],
    request: (v) => platformApi.post("/collections", v),
  });
  if (!res?.collection) return;
  toast.success("Draft created.");
  router.push(`/owner/collections/${res.collection.id}`);
}
</script>

<template>
  <div>
    <PageHeader eyebrow="Marketplace" title="Collections" description="Hand-picked groups of real listings from approved businesses. Only published collections are public; listings that become unavailable or are removed drop out of the public view on their own.">
      <button class="btn btn-sm bg-[#159B83] text-white hover:bg-[#12866f]" @click="create">New collection</button>
    </PageHeader>
    <Tabs v-model="status" :tabs="[{ key: '', label: 'All' }, { key: 'PUBLISHED', label: 'Published' }, { key: 'DRAFT', label: 'Drafts' }, { key: 'ARCHIVED', label: 'Archived' }]" />
    <div class="mb-4"><input v-model="q" type="search" class="field max-w-sm" placeholder="Search by title" aria-label="Search collections" /></div>
    <LoadState :loading="list.loading" :error="list.error" :empty="!list.items.length" :empty-text="q || status ? 'No collections match.' : 'No collections yet. Create one to feature products on the homepage.'" @retry="list.load()">
      <ul class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <li v-for="c in list.items" :key="c.id">
          <RouterLink :to="`/owner/collections/${c.id}`" class="group block overflow-hidden rounded-xl border border-line bg-card transition hover:border-[#159B83] focus-visible:outline-2 focus-visible:outline-[#159B83]">
            <div class="h-28 bg-[#193B50]">
              <img v-if="c.coverUrl" :src="assetUrl(c.coverUrl)" alt="" class="h-full w-full object-cover" />
            </div>
            <div class="p-4">
              <div class="flex items-start justify-between gap-2">
                <p class="font-semibold group-hover:text-[#159B83]">{{ c.title }}</p>
                <Badge :value="c.status" />
              </div>
              <p class="mt-1 line-clamp-2 text-sm text-ink-2">{{ c.description || "No description." }}</p>
              <p class="mt-3 text-xs text-muted">{{ c.itemCount }} listing{{ c.itemCount === 1 ? "" : "s" }}<template v-if="c.showOnHome"> · on homepage (position {{ c.homePosition }})</template></p>
            </div>
          </RouterLink>
        </li>
      </ul>
      <Pager :page="list.page" :pages="list.pages" :total="list.total" @go="list.load" />
    </LoadState>
  </div>
</template>
