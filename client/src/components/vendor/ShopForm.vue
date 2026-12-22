<script setup>
import OnOffSwitch from "../ui/OnOffSwitch.vue";
import { reactive, watch, computed } from "vue";
import Time24 from "../ui/Time24.vue";

const props = defineProps({
  initial: { type: Object, default: null },
  submitLabel: { type: String, default: "Save" },
  busy: Boolean,
});
const emit = defineEmits(["submit"]);

// Suggestions only: the field stays free text (saved as `cuisine`, up to 40 characters).
const BUSINESS_TYPES = [
  "Restaurant & café",
  "Bakery",
  "Groceries",
  "Supermarket & general store",
  "Drinks",
  "Fashion & clothing",
  "Shoes",
  "Electronics & phones",
  "Furniture & home",
  "Hardware & building materials",
  "Welding & metal fabrication",
  "Carpentry & woodwork",
  "Beauty & personal care",
  "Tailoring",
  "Repairs & maintenance",
  "Cleaning & laundry",
  "Printing & design",
  "Catering & events",
  "Services",
];

const form = reactive({
  shop_name: "",
  cuisine: "",
  description: "",
  location: "",
  phone: "",
  opens_at: "07:00",
  closes_at: "20:00",
  prep_minutes: 15,
  slot_capacity: 8,
  // Scheduling: new shops start like every existing shop (fixed hours, pickup slots only).
  fixed_hours: true,
  pickup_slots: true,
  pickup_arranged: false,
  delivery_arranged: false,
  // Usual production time for arranged orders, in days ("" = not set).
  lead_days: "",
});
const arranged = computed(() => form.pickup_arranged || form.delivery_arranged);
const noMethod = computed(() => !form.pickup_slots && !form.pickup_arranged && !form.delivery_arranged);

watch(
  () => props.initial,
  (v) => {
    if (!v) return;
    for (const k of Object.keys(form)) if (v[k] != null) form[k] = v[k];
  },
  { immediate: true },
);

// Hours and pickup settings are optional: not every business works with set hours or pickup
// slots (services, made-to-order work…). A field left empty is not sent, so the shop keeps
// what it already has (a new shop gets the standard 07:00–20:00, 15 minutes, 8 per slot).
const OPTIONAL = ["opens_at", "closes_at", "prep_minutes", "slot_capacity"];
const blank = (v) => v === "" || v === null || v === undefined;
function submit() {
  if (noMethod.value) return;
  const out = { ...form };
  for (const k of OPTIONAL) if (blank(out[k])) delete out[k];
  if (out.prep_minutes !== undefined) out.prep_minutes = Number(out.prep_minutes);
  if (out.slot_capacity !== undefined) out.slot_capacity = Number(out.slot_capacity);
  // Empty clears it; it only means something for orders by arrangement.
  out.lead_days = blank(out.lead_days) ? null : Number(out.lead_days);
  // Without fixed hours the stored hours are kept but not applied: nothing to send.
  if (!out.fixed_hours) { delete out.opens_at; delete out.closes_at; }
  // Hours go together: one without the other can't be checked, so neither is sent.
  if ((out.opens_at === undefined) !== (out.closes_at === undefined)) {
    delete out.opens_at;
    delete out.closes_at;
  }
  emit("submit", out);
}
</script>

<template>
  <form class="space-y-4" @submit.prevent="submit">
    <div class="grid gap-4 sm:grid-cols-2">
      <div class="sm:col-span-2">
        <label class="label" for="sf-name">Shop name</label>
        <input id="sf-name" v-model="form.shop_name" class="field" required maxlength="80" placeholder="Your business name" />
      </div>
      <div>
        <label class="label" for="sf-cuisine">What do you mainly sell?</label>
        <input id="sf-cuisine" v-model="form.cuisine" class="field" list="sf-cuisines" maxlength="40" placeholder="e.g. Groceries, Fashion, Electronics…" />
        <datalist id="sf-cuisines"><option v-for="c in BUSINESS_TYPES" :key="c" :value="c" /></datalist>
      </div>
      <div>
        <label class="label" for="sf-phone">Shop phone</label>
        <input id="sf-phone" v-model="form.phone" class="field" required inputmode="tel" maxlength="20" placeholder="0788 123 456" />
      </div>
      <div class="sm:col-span-2">
        <label class="label" for="sf-loc">Where is your shop?</label>
        <input id="sf-loc" v-model="form.location" class="field" required maxlength="120" placeholder="Street, building and a nearby landmark" />
        <p class="hint">Customers use this to find you at pickup. Be specific.</p>
      </div>
      <div class="sm:col-span-2">
        <label class="label" for="sf-desc">Short description</label>
        <textarea id="sf-desc" v-model="form.description" class="field" rows="3" maxlength="500" placeholder="What you're known for, specials, anything customers should know." />
      </div>
      <fieldset class="rounded-xl border border-line-2 p-4 sm:col-span-2">
        <legend class="px-1 text-sm font-semibold">How customers receive their orders</legend>
        <p class="hint mt-0">Choose what your business really does. You never have to offer delivery.</p>
        <div class="mt-3 space-y-2">
          <label class="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-line px-3 py-2.5 text-sm">
            <span><span class="font-semibold">Pickup slots</span><span class="block text-xs text-muted">Customers pick a 10-minute time today, for things that are ready quickly.</span></span>
            <OnOffSwitch v-model="form.pickup_slots" class="ml-auto mt-0.5" aria-label="Pickup slots" />
          </label>
          <label class="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-line px-3 py-2.5 text-sm">
            <span><span class="font-semibold">Pickup by arrangement</span><span class="block text-xs text-muted">The customer requests a date and time; you confirm it or propose another. For made-to-order work that takes days.</span></span>
            <OnOffSwitch v-model="form.pickup_arranged" class="ml-auto mt-0.5" aria-label="Pickup by arrangement" />
          </label>
          <label class="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-line px-3 py-2.5 text-sm">
            <span><span class="font-semibold">Delivery by arrangement</span><span class="block text-xs text-muted">You bring the order to the customer's address at an agreed date and time.</span></span>
            <OnOffSwitch v-model="form.delivery_arranged" class="ml-auto mt-0.5" aria-label="Delivery by arrangement" />
          </label>
        </div>
        <p v-if="noMethod" class="hint text-danger" role="alert">Choose at least one way for customers to receive their orders.</p>
      </fieldset>
      <div class="rounded-xl border border-dashed border-line-2 p-4 sm:col-span-2">
        <p class="text-sm font-semibold">Opening hours and preparation time <span class="font-normal text-muted">(optional)</span></p>
        <p class="hint mt-0.5">Fill in only what fits your business. Anything you leave empty keeps its standard setting (open 07:00–20:00; for pickup slots, ready in 15 minutes and 8 orders per slot).</p>
        <label class="mt-3 flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-line px-3 py-2.5 text-sm">
          <span><span class="font-semibold">My business has fixed opening hours</span><span class="block text-xs text-muted">Turn off if you work by arrangement: customers then see “Taking orders” whenever your orders switch is on, never “Closed” just because of the time.</span></span>
          <OnOffSwitch v-model="form.fixed_hours" class="ml-auto mt-0.5" aria-label="My business has fixed opening hours" />
        </label>
        <div v-if="form.fixed_hours" class="mt-3 grid gap-4 sm:grid-cols-2">
          <div>
            <label class="label" for="sf-open">Opens <span class="font-normal text-muted">(optional, 24-hour clock)</span></label>
            <Time24 id="sf-open" v-model="form.opens_at" label="Opens" />
          </div>
          <div>
            <label class="label" for="sf-close">Closes <span class="font-normal text-muted">(optional, 24-hour clock)</span></label>
            <Time24 id="sf-close" v-model="form.closes_at" label="Closes" />
            <p class="hint">Set both times, or leave both empty.</p>
          </div>
        </div>
        <div v-if="arranged" class="mt-4 rounded-lg bg-forest-soft p-3 text-ink">
          <label class="label" for="sf-lead">Usual production time for orders by arrangement, in days <span class="font-normal text-muted">(optional)</span></label>
          <input id="sf-lead" v-model="form.lead_days" type="number" inputmode="numeric" min="0" max="365" step="1" class="field num max-w-[10rem]" placeholder="e.g. 5" />
          <p class="hint text-ink-2">
            Customers' calendars then start that many days ahead (5 days: an order placed on 15/12 can be collected or delivered from 20/12).
            Each order still gets its own production dates when you confirm or propose its time.
          </p>
        </div>
        <div v-if="form.pickup_slots" class="mt-4 grid gap-4 sm:grid-cols-2">
          <p class="text-xs font-semibold uppercase tracking-wide text-muted sm:col-span-2">Pickup slots (orders ready the same day)</p>
          <div>
            <label class="label" for="sf-prep">Typical time to get a pickup-slot order ready, in minutes <span class="font-normal text-muted">(optional)</span></label>
            <input id="sf-prep" v-model="form.prep_minutes" type="number" min="5" max="120" class="field num" />
            <p class="hint">Customers can't pick a pickup time sooner than this.</p>
          </div>
          <div>
            <label class="label" for="sf-cap">Orders per 10-minute pickup slot <span class="font-normal text-muted">(optional)</span></label>
            <input id="sf-cap" v-model="form.slot_capacity" type="number" min="1" max="50" class="field num" />
            <p class="hint">When a slot is full, customers pick the next one.</p>
          </div>
        </div>
      </div>
    </div>
    <div class="flex justify-end pt-2">
      <button class="btn btn-primary" :disabled="busy || noMethod">{{ busy ? "Saving…" : submitLabel }}</button>
    </div>
  </form>
</template>
