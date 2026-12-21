<script setup>
import { ref, computed, onMounted, watch } from "vue";
import { useRouter } from "vue-router";
import api, { errMsg, errCode } from "../../composables/useApi.js";
import { useCartStore } from "../../stores/cart.js";
import { useAuthStore } from "../../stores/auth.js";
import { useToast } from "../../composables/useToast.js";
import { rwf, withinHours, shopMethods, FULFILMENT } from "../../lib/format.js";
import PickupSlots from "../../components/shop/PickupSlots.vue";
import DateTime24 from "../../components/ui/DateTime24.vue";
import FoodImage from "../../components/ui/FoodImage.vue";
import { exampleItemPhoto } from "../../lib/marketplace.js";
import { isDemoShop, DEMO_SHOP_NOTE } from "../../lib/demo.js";

const cart = useCartStore();
const auth = useAuthStore();
const router = useRouter();
const toast = useToast();

const vendor = ref(null);
const pickup = ref("");
// How the customer receives the order: a pickup slot today, or a date and time arranged with
// the shop (pickup or delivery). An arranged time is a REQUEST until the shop confirms it.
const fulfilment = ref("PICKUP_SLOT");
const requestedFor = ref("");
const scheduleNote = ref("");
const address = ref(auth.user?.address || "");
const methodsOffered = computed(() => shopMethods(vendor.value || cart.vendor));
watch(methodsOffered, (list) => { if (!list.includes(fulfilment.value)) fulfilment.value = list[0]; }, { immediate: true });
const arranged = computed(() => fulfilment.value !== "PICKUP_SLOT");
// The shop's usual production time: its calendar starts that many days from today.
const leadDays = computed(() => Number((vendor.value || cart.vendor)?.lead_days) || 0);
const pad2 = (n) => String(n).padStart(2, "0");
const earliestDay = computed(() => {
  const d = new Date();
  d.setDate(d.getDate() + leadDays.value);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
});
const earliestText = computed(() => earliestDay.value.split("-").reverse().join("/"));
const tooSoon = computed(() => !!requestedFor.value && leadDays.value > 0 && requestedFor.value < new Date(`${earliestDay.value}T00:00:00`).toISOString());
const requestOk = computed(() => !!requestedFor.value && new Date(requestedFor.value).getTime() > Date.now() + 60_000 && !tooSoon.value);
const method = ref("MOMO");
const phone = ref(auth.user?.phone || "");
const note = ref("");
const promoInput = ref("");
const promo = ref(null); // { code, percent_off, discount }
const promoError = ref("");
const checkingPromo = ref(false);
const placing = ref(false);
const problems = ref([]);
const slotsRef = ref(null);

const discount = computed(() => promo.value?.discount || 0);
const total = computed(() => cart.subtotal - discount.value);
const phoneOk = computed(() => method.value === "CASH" || /^07[2389]\d{7}$/.test(phone.value.replace(/\s/g, "")));
// Fixed hours limit pickup slots only: an arranged order is a request the shop answers later.
const live = computed(() => vendor.value && vendor.value.is_open && (arranged.value || withinHours(vendor.value)));
const timeOk = computed(() => (arranged.value ? requestOk.value && (fulfilment.value !== "DELIVERY_ARRANGED" || address.value.trim().length >= 4) : !!pickup.value));
// The server refuses these too (DEMO_SHOP); this only explains it before the button is pressed.
const demoShop = computed(() => isDemoShop(cart.vendorId));
// IsokoHub can pause new orders across the marketplace (marketplace.ordering_enabled). The server
// refuses them (503 ORDERING_PAUSED); this says so before the button is pressed. Unknown → not shown.
const orderingPaused = ref(false);
const canPlace = computed(() => !orderingPaused.value && !demoShop.value && cart.items.length && timeOk.value && phoneOk.value && live.value && !problems.value.length && !placing.value);

const methods = [
  { id: "MOMO", name: "MTN MoMo", sub: "Approve the prompt on your phone", color: "#FFCC00" },
  { id: "AIRTEL", name: "Airtel Money", sub: "Approve the prompt on your phone", color: "#E40000" },
  { id: "CASH", name: "Cash at pickup", sub: "Pay the vendor when you collect", color: "var(--color-ink-2)" },
];
const payMethods = computed(() => methods.map((m) => (m.id === "CASH" && fulfilment.value === "DELIVERY_ARRANGED" ? { ...m, name: "Cash on delivery", sub: "Pay when your order is delivered" } : m)));

onMounted(async () => {
  if (!cart.items.length) return;
  api.get("/platform-notice").then(({ data }) => (orderingPaused.value = data?.orderingEnabled === false)).catch(() => {});
  try {
    const { data } = await api.get(`/vendors/${cart.vendorId}`);
    vendor.value = data.vendor;
    // Reconcile basket with the live menu (price changes, sold-out items)
    const byId = new Map(data.items.map((i) => [i.id, i]));
    const issues = [];
    for (const line of cart.items) {
      const live = byId.get(line.menu_item_id);
      if (!live) issues.push(`${line.name} is no longer available`);
      else if (!live.is_available) issues.push(`${line.name} is sold out`);
      else if (live.price !== line.price) {
        line.price = live.price;
        toast.warning(`${line.name} now costs ${rwf(live.price)}. Your total has been updated.`, "Price changed");
      }
    }
    problems.value = issues;
  } catch (e) {
    toast.error(errMsg(e));
  }
});

watch(() => cart.subtotal, () => {
  if (promo.value) applyPromo(promo.value.code);
});
watch(() => cart.items.length, () => {
  problems.value = problems.value.filter((p) => cart.items.some((i) => p.startsWith(i.name)));
});

async function applyPromo(code = promoInput.value) {
  if (!code.trim()) return;
  checkingPromo.value = true;
  promoError.value = "";
  try {
    const { data } = await api.post("/promos/validate", { vendor_id: cart.vendorId, code, subtotal: cart.subtotal });
    promo.value = data;
    promoInput.value = data.code;
  } catch (e) {
    promo.value = null;
    promoError.value = errMsg(e);
  } finally {
    checkingPromo.value = false;
  }
}

function removePromo() {
  promo.value = null;
  promoInput.value = "";
  promoError.value = "";
}

async function place() {
  placing.value = true;
  try {
    const { data } = await api.post("/orders", {
      vendor_id: cart.vendorId,
      fulfilment: fulfilment.value,
      pickup_time: arranged.value ? undefined : pickup.value,
      requested_for: arranged.value ? requestedFor.value : undefined,
      schedule_note: arranged.value ? scheduleNote.value.trim() || undefined : undefined,
      delivery_address: fulfilment.value === "DELIVERY_ARRANGED" ? address.value.trim() : undefined,
      note: note.value.trim() || undefined,
      items: cart.items.map((i) => ({ menu_item_id: i.menu_item_id, quantity: i.quantity })),
      promo_code: promo.value?.code,
      payment_method: method.value,
      payment_phone: method.value === "CASH" ? undefined : phone.value.replace(/\s/g, ""),
      checkout_seconds: cart.startedAt ? Math.round((Date.now() - cart.startedAt) / 1000) : undefined,
    });
    if (!auth.user.phone && method.value !== "CASH") auth.updateMe({ name: auth.user.name, phone: phone.value.replace(/\s/g, "") }).catch(() => {});
    cart.clear();
    router.replace({ name: "order", params: { id: data.id }, query: { placed: 1 } });
  } catch (e) {
    if (errCode(e) === "ORDERING_PAUSED") {
      orderingPaused.value = true;
      toast.warning(errMsg(e), "Ordering paused");
    } else toast.error(errMsg(e));
    if (e.response?.status === 409) slotsRef.value?.reload();
  } finally {
    placing.value = false;
  }
}
</script>

<template>
  <div class="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
    <div v-if="!cart.items.length" class="mx-auto max-w-md py-16 text-center">
      <h1 class="display text-3xl font-semibold">Your cart is empty</h1>
      <p class="mt-2 text-muted">Add a few things from a shop first.</p>
      <RouterLink to="/" class="btn btn-primary mt-6">Browse shops</RouterLink>
    </div>

    <template v-else>
      <RouterLink :to="`/shops/${cart.vendorId}`" class="text-sm text-muted hover:text-ink">← Back to {{ cart.vendor.shop_name }}</RouterLink>
      <h1 class="display mt-2 text-[2.2rem] font-semibold">Checkout</h1>

      <div class="mt-6 grid gap-8 lg:grid-cols-[1fr_380px]">
        <div class="space-y-6">
          <div v-if="orderingPaused" class="rounded-md border border-warn bg-warn-soft px-4 py-3 text-sm text-warn" role="status">
            <strong>Ordering is paused on IsokoHub right now.</strong> You can keep browsing, and your cart is saved. Please try again later.
          </div>
          <div v-if="demoShop" class="rounded-md border border-warn bg-warn-soft px-4 py-3 text-sm text-warn" role="note">{{ DEMO_SHOP_NOTE }}</div>
          <div v-if="vendor && !live" class="rounded-md bg-danger-soft px-4 py-3 text-sm text-danger">
            {{ vendor.shop_name }} stopped taking orders. Your cart is saved, so try again when they reopen.
          </div>
          <div v-if="problems.length" class="rounded-md bg-danger-soft px-4 py-3 text-sm text-danger">
            <p class="font-semibold">Fix your cart before ordering:</p>
            <ul class="mt-1 list-disc pl-5">
              <li v-for="p in problems" :key="p">{{ p }}</li>
            </ul>
            <button class="mt-2 hover:underline" @click="cart.open = true">Edit cart</button>
          </div>

          <section class="card p-5 sm:p-6">
            <div class="flex items-baseline justify-between">
              <h2 class="display text-xl font-semibold"><span class="mr-2 font-mono text-sm text-muted">01</span>{{ methodsOffered.length > 1 ? "How you'll get your order" : arranged ? FULFILMENT[fulfilment].label : "Pickup time" }}</h2>
              <span v-if="vendor" class="text-xs text-muted">{{ vendor.location }}</span>
            </div>
            <fieldset v-if="methodsOffered.length > 1" class="mt-4 grid gap-2 sm:grid-cols-3">
              <legend class="sr-only">How you'll get your order</legend>
              <label
                v-for="m in methodsOffered"
                :key="m"
                class="flex min-h-11 cursor-pointer flex-col rounded-lg border p-3.5 transition"
                :class="fulfilment === m ? 'border-ink bg-paper ring-1 ring-ink' : 'border-line-2 hover:border-ink-2'"
              >
                <input v-model="fulfilment" type="radio" name="fulfilment" :value="m" class="sr-only" />
                <span class="text-sm font-semibold">{{ FULFILMENT[m].label }}</span>
                <span class="mt-1 text-xs text-muted">{{ FULFILMENT[m].help }}</span>
              </label>
            </fieldset>

            <template v-if="!arranged">
              <p class="mt-3 text-sm text-muted">The shop needs about {{ cart.vendor.prep_minutes }} minutes to prepare your order. Your order page will show when it's ready.</p>
              <div class="mt-4"><PickupSlots ref="slotsRef" v-model="pickup" :vendor="vendor || cart.vendor" /></div>
            </template>
            <div v-else class="mt-4 space-y-4">
              <p class="rounded-md border border-line bg-paper-2 px-4 py-3 text-sm text-ink-2">
                Choose when you'd like {{ fulfilment === "DELIVERY_ARRANGED" ? "it delivered" : "to collect it" }}. This is a <strong>request</strong>:
                your order will show <strong>“Requested — awaiting vendor confirmation”</strong> until the shop confirms it, or proposes another time for you to accept.
                Made-to-order work can take days; the shop will tell you its estimate.
              </p>
              <p v-if="leadDays" class="rounded-md bg-forest-soft px-4 py-2.5 text-sm text-ink">
                {{ (vendor || cart.vendor).shop_name }} usually needs <strong class="num">{{ leadDays }} day{{ leadDays === 1 ? "" : "s" }}</strong> to make an order, so the earliest day you can choose is <strong class="num">{{ earliestText }}</strong>.
              </p>
              <DateTime24 v-model="requestedFor" :min="earliestDay" :label="fulfilment === 'DELIVERY_ARRANGED' ? 'Requested delivery date and time' : 'Requested collection date and time'" required />
              <p v-if="tooSoon" class="hint text-danger" role="alert">Choose {{ earliestText }} or later.</p>
              <div v-if="fulfilment === 'DELIVERY_ARRANGED'">
                <label class="label" for="co-address">Delivery address <span class="text-danger" aria-hidden="true">*</span></label>
                <textarea id="co-address" v-model="address" rows="2" maxlength="300" class="field" placeholder="Street, house number, landmark" required />
                <p class="hint">Shared only with this shop, for this order.</p>
              </div>
              <div>
                <label class="label" for="co-sched-note">Scheduling instructions <span class="font-normal text-muted">(optional)</span></label>
                <textarea id="co-sched-note" v-model="scheduleNote" rows="2" maxlength="500" class="field" placeholder="e.g. weekdays after 16:00, call before coming" />
              </div>
            </div>
          </section>

          <section class="card p-5 sm:p-6">
            <h2 class="display text-xl font-semibold"><span class="mr-2 font-mono text-sm text-muted">02</span>Payment</h2>
            <div class="mt-4 grid gap-2 sm:grid-cols-3">
              <label
                v-for="m in payMethods"
                :key="m.id"
                class="flex cursor-pointer flex-col rounded-lg border p-3.5 transition"
                :class="method === m.id ? 'border-ink bg-paper ring-1 ring-ink' : 'border-line-2 hover:border-ink-2'"
              >
                <input v-model="method" type="radio" :value="m.id" class="sr-only" />
                <span class="flex items-center gap-2 text-sm font-semibold">
                  <span class="h-3 w-3 rounded-full" :style="{ background: m.color }" />{{ m.name }}
                </span>
                <span class="mt-1 text-xs text-muted">{{ m.sub }}</span>
              </label>
            </div>
            <div v-if="method !== 'CASH'" class="mt-4 max-w-xs">
              <label class="label" for="pay-phone">{{ method === "MOMO" ? "MoMo" : "Airtel Money" }} number</label>
              <input id="pay-phone" v-model="phone" inputmode="tel" class="field num" placeholder="078 812 3456" />
              <p v-if="phone && !phoneOk" class="hint text-danger">Use a Rwandan mobile number, e.g. 0788123456</p>
              <p v-else class="hint">You'll get a prompt to approve {{ rwf(total) }}.</p>
            </div>
          </section>

          <section class="card p-5 sm:p-6">
            <h2 class="display text-xl font-semibold"><span class="mr-2 font-mono text-sm text-muted">03</span>Note for the shop</h2>
            <textarea v-model="note" rows="2" maxlength="300" class="field mt-4" placeholder="Optional, e.g. no onions, extra pili-pili" />
          </section>
        </div>

        <aside>
          <div class="card sticky top-24 p-5 sm:p-6">
            <h2 class="display text-xl font-semibold">{{ cart.vendor.shop_name }}</h2>
            <ul class="mt-4 divide-y divide-line">
              <li v-for="i in cart.items" :key="i.menu_item_id" class="flex items-center gap-3 py-3">
                <FoodImage :src="i.image_url" :example="exampleItemPhoto(i, cart.vendor)" compact-tag :alt="i.name" class="h-12 w-12 shrink-0 text-xs" rounded="rounded-md" />
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-medium">{{ i.name }}</p>
                  <div class="mt-0.5 inline-flex items-center rounded border border-line-2 text-xs">
                    <button class="px-2 py-0.5 hover:bg-paper-2" aria-label="Decrease" @click="cart.setQty(i.menu_item_id, i.quantity - 1)">−</button>
                    <span class="num w-5 text-center font-semibold">{{ i.quantity }}</span>
                    <button class="px-2 py-0.5 hover:bg-paper-2" aria-label="Increase" @click="cart.setQty(i.menu_item_id, i.quantity + 1)">+</button>
                  </div>
                </div>
                <span class="num text-sm font-medium">{{ rwf(i.price * i.quantity) }}</span>
              </li>
            </ul>

            <div class="mt-3 border-t border-line pt-4">
              <div v-if="promo" class="flex items-center justify-between rounded-md bg-forest-soft px-3 py-2 text-sm">
                <span><span class="font-mono font-semibold text-forest">{{ promo.code }}</span> · {{ promo.percent_off }}% off</span>
                <button class="text-xs text-forest hover:underline" @click="removePromo">Remove</button>
              </div>
              <form v-else class="flex gap-2" @submit.prevent="applyPromo()">
                <input v-model="promoInput" class="field font-mono text-sm uppercase" placeholder="Promo code" aria-label="Promo code" />
                <button class="btn btn-outline" :disabled="!promoInput.trim() || checkingPromo">{{ checkingPromo ? "…" : "Apply" }}</button>
              </form>
              <p v-if="promoError" class="mt-1.5 text-xs text-danger">{{ promoError }}</p>
            </div>

            <dl class="mt-4 space-y-1.5 text-sm">
              <div class="flex justify-between"><dt class="text-ink-2">Subtotal</dt><dd class="num">{{ rwf(cart.subtotal) }}</dd></div>
              <div v-if="discount" class="flex justify-between text-forest"><dt>Discount</dt><dd class="num">−{{ rwf(discount) }}</dd></div>
              <div class="flex justify-between"><dt class="text-ink-2">Service fee</dt><dd class="text-muted">Free</dd></div>
              <div class="flex items-baseline justify-between border-t border-line pt-3">
                <dt class="font-semibold">Total</dt><dd class="num display text-2xl font-semibold">{{ rwf(total) }}</dd>
              </div>
            </dl>

            <button class="btn btn-hot btn-lg mt-5 w-full" :disabled="!canPlace" @click="place">
              {{ placing ? "Placing order…" : method === "CASH" ? "Place order" : `Place order · pay ${rwf(total)}` }}
            </button>
            <p v-if="arranged && !requestOk" class="mt-2 text-center text-xs text-danger">Choose a requested date and time (in the future) first.</p>
            <p class="mt-2 text-center text-xs text-muted">You can cancel for free until the shop accepts.</p>
          </div>
        </aside>
      </div>
    </template>
  </div>
</template>
