<script setup>
// /products/:id — one listing and the business that offers it. Ordering uses the same basket
// rules as the shop page (one shop per order; the business must be open). Services and products
// whose business lists a phone number can also be discussed by phone.
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import api, { errMsg } from "../../composables/useApi.js";
import { useCartStore } from "../../stores/cart.js";
import { useAuthStore } from "../../stores/auth.js";
import { useToast } from "../../composables/useToast.js";
import { confirmDialog } from "../../composables/useConfirm.js";
import { rwf, withinHours } from "../../lib/format.js";
import { sectorByKey, listLabel, exampleItemPhoto, exampleShopPhoto } from "../../lib/marketplace.js";
import FoodImage from "../../components/ui/FoodImage.vue";
import ProductCard from "../../components/shop/ProductCard.vue";
import DemoBadge from "../../components/shop/DemoBadge.vue";
import { isDemoShop, DEMO_SHOP_NOTE } from "../../lib/demo.js";

const route = useRoute();
const cart = useCartStore();
const auth = useAuthStore();
const toast = useToast();

const item = ref(null);
const more = ref([]);
const collections = ref([]);
const loading = ref(true);
const error = ref("");
const adding = ref(false);

const vendor = computed(() => item.value?.vendor);
const sector = computed(() => sectorByKey(vendor.value?.sector));
const open = computed(() => vendor.value && vendor.value.is_open && withinHours(vendor.value));
const canOrder = computed(() => item.value?.is_available && open.value && !auth.isVendor && !auth.isCandidate);
const kindLabel = computed(() => ({ PRODUCT: "Product", SERVICE: "Service" })[item.value?.kind] || null);
const inBasket = computed(() => (cart.vendorId === vendor.value?.id ? cart.qtyOf(item.value.id) : 0));

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const { data } = await api.get(`/products/${route.params.id}`);
    item.value = data.item;
    more.value = data.more_from_business.map((m) => ({ ...m, vendor: data.item.vendor }));
    collections.value = data.collections;
    document.title = `${data.item.name} · ${data.item.vendor.shop_name} · IsokoHub`;
  } catch (e) {
    error.value = e.response?.status === 404 ? "This listing isn't available on IsokoHub." : errMsg(e);
  } finally {
    loading.value = false;
  }
}
watch(() => route.params.id, (id) => id && load(), { immediate: true });

async function add() {
  adding.value = true;
  try {
    // The basket needs the shop's full record (hours, prep time) like the shop page uses.
    const { data } = await api.get(`/vendors/${vendor.value.id}`);
    if (!cart.canAdd(data.vendor)) {
      const ok = await confirmDialog({
        title: "Start a new cart?",
        body: `Your cart has ${cart.itemCount} item${cart.itemCount > 1 ? "s" : ""} from ${cart.vendor.shop_name}. Each order goes to one shop, so adding ${item.value.name} will clear it.`,
        confirmLabel: "Start new cart",
        cancelLabel: "Keep my cart",
      });
      if (!ok) return;
      cart.clear();
    }
    cart.addItem(item.value, data.vendor);
    toast.success(`${item.value.name} is in your cart.`, "Added to cart");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    adding.value = false;
  }
}
</script>

<template>
  <div class="mx-auto max-w-7xl px-4 py-8 sm:px-6">
    <div v-if="loading" class="grid gap-8 md:grid-cols-2" aria-busy="true">
      <div class="skeleton aspect-square rounded-2xl" />
      <div><div class="skeleton h-6 w-40" /><div class="skeleton mt-4 h-10 w-3/4" /><div class="skeleton mt-4 h-24 w-full" /></div>
    </div>

    <div v-else-if="error" class="mx-auto max-w-lg py-16 text-center">
      <p class="display text-3xl font-semibold">{{ error }}</p>
      <div class="mt-6 flex justify-center gap-2">
        <RouterLink :to="{ name: 'products' }" class="btn btn-outline">Browse products</RouterLink>
        <button class="btn btn-ghost" @click="load">Try again</button>
      </div>
    </div>

    <template v-else-if="item">
      <nav class="text-sm text-muted" aria-label="Breadcrumb">
        <RouterLink :to="{ name: 'products' }" class="hover:underline">Products</RouterLink>
        <template v-if="sector"> / <RouterLink :to="{ name: 'products', query: { sector: sector.key } }" class="hover:underline">{{ sector.short }}</RouterLink></template>
      </nav>

      <div class="mt-4 grid gap-8 md:grid-cols-2 md:gap-12">
        <FoodImage :src="item.image_url" :example="exampleItemPhoto(item, vendor)" :alt="item.name" eager class="aspect-square text-6xl" rounded="rounded-2xl" />

        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span v-if="kindLabel" class="tag bg-brand-teal/12 text-[#0f7a67]">{{ kindLabel }}</span>
            <span v-if="item.category" class="tag bg-paper-2 text-ink-2">{{ item.category }}</span>
          </div>
          <h1 class="display mt-2 text-[2rem] font-semibold leading-tight sm:text-[2.4rem]">{{ item.name }}</h1>
          <p v-if="isDemoShop(vendor.id)" class="mt-3 flex max-w-2xl items-start gap-2 rounded-lg border border-warn bg-warn-soft px-3 py-2 text-sm text-warn" role="note"><DemoBadge class="mt-0.5 shrink-0" /><span>{{ DEMO_SHOP_NOTE }}</span></p>
          <p class="num mt-3 text-2xl font-semibold text-brand-navy">{{ rwf(item.price) }}</p>
          <p class="mt-2 text-sm" :class="item.is_available ? 'text-[#0f7a67]' : 'text-danger'">
            {{ item.is_available ? (open ? "Available. The business is open now." : vendor.is_open && vendor.fixed_hours !== false ? `Available. The business opens at ${vendor.opens_at}.` : "Available. The business isn't taking orders right now.") : "Currently unavailable" }}
          </p>
          <p v-if="item.description" class="mt-5 whitespace-pre-line leading-relaxed text-ink-2">{{ item.description }}</p>
          <p v-if="item.sold_30d" class="mt-3 text-sm text-muted">{{ item.sold_30d }} ordered in the last 30 days</p>

          <div class="mt-6 flex flex-wrap gap-2">
            <button v-if="!auth.isVendor && !auth.isCandidate" class="btn btn-brand btn-lg" :disabled="!canOrder || adding" @click="add">
              {{ adding ? "Adding…" : inBasket ? `Add another (${inBasket} in cart)` : "Add to cart" }}
            </button>
            <a v-if="vendor.phone" :href="`tel:${vendor.phone}`" class="btn btn-outline btn-lg">{{ item.kind === "SERVICE" ? "Call about this service" : "Call the business" }}</a>
          </div>
          <p v-if="!canOrder && item.is_available && !open && !auth.isVendor" class="mt-2 text-xs text-muted">Ordering opens when the business does.</p>
          <p class="mt-3 text-xs text-muted">Orders are paid for and collected at the business. Pickup details are confirmed at checkout.</p>

          <RouterLink :to="`/shops/${vendor.id}`" class="mt-8 flex items-center gap-3 rounded-xl border border-line p-4 hover:border-line-3">
            <FoodImage :src="vendor.image_url" :example="exampleShopPhoto(vendor)" compact-tag :alt="vendor.shop_name" class="h-12 w-12 shrink-0 text-lg" rounded="rounded-lg" />
            <span class="min-w-0">
              <span class="block text-xs text-muted">Offered by</span>
              <span class="block truncate font-semibold">{{ vendor.shop_name }}</span>
              <span class="block truncate text-xs text-muted">{{ [vendor.cuisine, vendor.location].filter(Boolean).join(" · ") }}<template v-if="vendor.rating_count"> · ★ {{ vendor.rating_avg.toFixed(1) }} ({{ vendor.rating_count }})</template></span>
            </span>
            <span class="ml-auto shrink-0 text-sm font-semibold">View {{ sector ? listLabel(sector).toLowerCase() : "shop" }} →</span>
          </RouterLink>

          <div v-if="collections.length" class="mt-5 text-sm text-ink-2">
            Featured in:
            <RouterLink v-for="(c, n) in collections" :key="c.id" :to="{ name: 'collection', params: { slug: c.slug } }" class="link">{{ c.title }}<template v-if="n < collections.length - 1">, </template></RouterLink>
          </div>
        </div>
      </div>

      <section v-if="more.length" class="mt-14" aria-labelledby="more-title">
        <h2 id="more-title" class="display text-xl font-semibold">More from {{ vendor.shop_name }}</h2>
        <div class="mt-4 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4">
          <ProductCard v-for="m in more" :key="m.id" :item="m" />
        </div>
      </section>
    </template>
  </div>
</template>
