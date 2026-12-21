<script setup>
// DESIGN PREVIEW ONLY: Shop settings (plan 4.7) and the private shop preview (4.8, B-33).
import { ref, reactive, computed, watch } from "vue";
import { useRoute } from "vue-router";
import { Store, ImagePlus, Clock, Eye, Trash2, Plus, ShieldCheck, Lock, ShoppingBag } from "lucide-vue-next";
import { biz, done } from "../store.js";
import { rwf } from "../data.js";
import PvTabs from "../ui/PvTabs.vue";
import PvSwitch from "../ui/PvSwitch.vue";
import PvState from "../ui/PvState.vue";
import PvTag from "../ui/PvTag.vue";
import PvThumb from "../ui/PvThumb.vue";

const route = useRoute();
const tab = ref(route.query.tab || "profile");
watch(() => route.query.tab, (t) => t && (tab.value = t));

const dirty = ref(false);
const profile = reactive({ name: biz.value.name, what: biz.value.kind, phone: "078 000 0000", location: biz.value.location, about: "Family business serving the neighbourhood since 2015." });
const phoneOk = computed(() => /^(07\d{8}|\+2507\d{8})$/.test(profile.phone.replace(/\s/g, "")));

const mode = ref("weekly");
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const week = reactive(DAYS.map((d, i) => ({ d, open: i < 6, from: i === 5 ? "08:00" : "07:30", to: i === 5 ? "13:00" : "18:30" })));
const closures = reactive([{ from: "25 Dec", to: "26 Dec", note: "Christmas" }]);
const bad = (r) => r.open && r.to <= r.from; // O-4: closing at or before opening is refused

const approval = computed(() => ({ approved: ["Approved", "progress"], pending: ["Waiting for approval", "info"] })[biz.value.approval]);
</script>

<template>
  <PvTabs v-model="tab" label="Shop settings" :tabs="[{ key: 'profile', label: 'Profile', icon: Store }, { key: 'photos', label: 'Photos & slideshow', icon: ImagePlus }, { key: 'hours', label: 'Hours & delivery', icon: Clock }, { key: 'preview', label: 'Preview', icon: Eye }]" />

  <PvState empty-title="Set up your shop" empty-text="Tell customers who you are, where to find you and when you're open." :empty-icon="Store">
    <!-- PROFILE -->
    <div v-if="tab === 'profile'" class="mt-5 grid gap-5 lg:grid-cols-3" @input="dirty = true">
      <form class="rounded-2xl border border-line bg-card p-4 sm:p-6 lg:col-span-2" @submit.prevent="dirty = false; done('Shop details saved')">
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="sm:col-span-2"><label class="label" for="s-name">Shop name</label><input id="s-name" v-model="profile.name" class="field" /></div>
          <div><label class="label" for="s-what">What you sell</label><input id="s-what" v-model="profile.what" class="field" /></div>
          <div>
            <label class="label" for="s-phone">Shop phone</label>
            <input id="s-phone" v-model="profile.phone" class="field num" inputmode="tel" :aria-invalid="!phoneOk" aria-describedby="s-phone-h" />
            <p id="s-phone-h" class="hint" :class="!phoneOk && '!text-danger'">{{ phoneOk ? "Rwanda mobile: 07XXXXXXXX or +2507XXXXXXXX" : "Use 07XXXXXXXX or +2507XXXXXXXX" }}</p>
          </div>
          <div class="sm:col-span-2"><label class="label" for="s-loc">Location</label><input id="s-loc" v-model="profile.location" class="field" /></div>
          <div class="sm:col-span-2"><label class="label" for="s-about">About your shop</label><textarea id="s-about" v-model="profile.about" rows="3" class="field" /></div>
        </div>
        <div class="mt-5 flex items-center justify-end gap-3 border-t border-line pt-4">
          <span v-if="dirty" class="mr-auto text-xs font-semibold text-warn">Unsaved changes. You'll be asked before leaving.</span>
          <button class="btn btn-primary" type="submit">Save changes</button>
        </div>
      </form>
      <aside class="space-y-4">
        <div class="rounded-2xl border border-line bg-card p-4">
          <p class="eyebrow">Business ID</p>
          <p class="num mt-1 font-mono text-lg font-bold text-[#193B50]">{{ biz.businessId }}</p>
          <p class="hint">Permanent. Quote it when you contact Support.</p>
        </div>
        <div class="rounded-2xl border border-line bg-card p-4">
          <p class="eyebrow">IsokoHub approval</p>
          <p class="mt-2"><PvTag :tone="approval[1]" :icon="ShieldCheck">{{ approval[0] }}</PvTag></p>
          <p class="mt-2 text-sm text-ink-2">{{ biz.approval === "pending" ? "IsokoHub is checking your details. You can keep setting up meanwhile." : "Customers can find and order from your shop." }}</p>
        </div>
      </aside>
    </div>

    <!-- PHOTOS -->
    <div v-else-if="tab === 'photos'" class="mt-5 space-y-5">
      <section class="overflow-hidden rounded-2xl border border-line bg-card">
        <div class="relative h-40 bg-gradient-to-br from-[#193B50] to-[#159B83] sm:h-52">
          <span class="absolute left-4 top-4 rounded bg-black/30 px-2 py-0.5 text-xs font-semibold text-white">Cover photo (sample)</span>
          <div class="absolute bottom-3 right-3 flex gap-2"><button class="btn btn-sm bg-white text-[#193B50]" @click="done('Cover changed')">Change</button><button class="btn btn-sm bg-white/90 text-danger" @click="done('Cover removed')"><Trash2 class="h-4 w-4" /> Remove</button></div>
        </div>
        <div class="flex items-center gap-4 p-4">
          <span class="-mt-12 inline-flex h-20 w-20 items-center justify-center rounded-2xl border-4 border-white bg-[#F4A340] text-2xl font-extrabold text-[#193B50]">{{ biz.short[0] }}</span>
          <div class="flex-1"><p class="font-bold">Logo</p><p class="text-sm text-muted">Square, at least 400 × 400 px.</p></div>
          <button class="btn btn-outline btn-sm" @click="done('Logo changed')">Change</button>
          <button class="btn btn-ghost btn-sm text-danger" @click="done('Logo removed')">Remove</button>
        </div>
      </section>
      <section class="rounded-2xl border border-line bg-card p-4 sm:p-5">
        <h2 class="font-bold text-[#193B50]">Slideshow at the top of your shop</h2>
        <p class="text-sm text-muted">Choose up to 5 items. Drag to reorder (same logic as today).</p>
        <ul class="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <li v-for="it in biz.items.filter((i) => i.slideshow)" :key="it.id" class="flex items-center gap-3 rounded-xl border border-line p-2"><PvThumb :name="it.name" :tone="it.tone" /><span class="min-w-0 flex-1 truncate text-sm font-semibold">{{ it.name }}</span></li>
          <li><button class="flex h-full min-h-16 w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line-2 text-sm font-semibold text-muted hover:border-[#159B83]" @click="done('Item added to slideshow')"><Plus class="h-4 w-4" /> Add item</button></li>
        </ul>
      </section>
    </div>

    <!-- HOURS -->
    <div v-else-if="tab === 'hours'" class="mt-5 grid gap-5 lg:grid-cols-3">
      <section class="rounded-2xl border border-line bg-card p-4 sm:p-6 lg:col-span-2">
        <h2 class="font-bold text-[#193B50]">Opening hours <span class="ml-1 rounded-full border border-dashed border-[#193B50]/40 px-1.5 text-[0.65rem] font-semibold">Weekly timetable · Phase 4</span></h2>
        <fieldset class="mt-3 flex flex-wrap gap-2">
          <legend class="sr-only">Hours mode</legend>
          <label class="chip cursor-pointer" :class="mode === 'same' && 'chip-on'"><input v-model="mode" type="radio" value="same" class="sr-only" /> Same hours every day</label>
          <label class="chip cursor-pointer" :class="mode === 'weekly' && 'chip-on'"><input v-model="mode" type="radio" value="weekly" class="sr-only" /> Weekly timetable</label>
        </fieldset>
        <div v-if="mode === 'same'" class="mt-4 flex items-center gap-2"><input class="field num !w-32" type="time" value="07:30" aria-label="Opens" /> <span>to</span> <input class="field num !w-32" type="time" value="18:30" aria-label="Closes" /></div>
        <ul v-else class="mt-4 divide-y divide-line">
          <li v-for="r in week" :key="r.d" class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <span class="w-24 font-semibold">{{ r.d }}</span>
            <PvSwitch v-model="r.open" :label="`Open on ${r.d}`" on="Open" off="Closed" />
            <template v-if="r.open">
              <input v-model="r.from" class="field num !w-28" type="time" :aria-label="`${r.d} opens`" />
              <span class="text-muted">to</span>
              <input v-model="r.to" class="field num !w-28" type="time" :aria-label="`${r.d} closes`" :aria-invalid="bad(r)" />
              <span v-if="bad(r)" class="w-full text-xs font-semibold text-danger sm:w-auto" role="alert">Closing time must be after opening time.</span>
            </template>
          </li>
        </ul>
        <p class="hint mt-2">Times are Kigali time (Africa/Kigali). Overnight opening isn't supported.</p>
      </section>
      <section class="space-y-5">
        <div class="rounded-2xl border border-line bg-card p-4">
          <h2 class="font-bold text-[#193B50]">Closed dates</h2>
          <ul class="mt-2 space-y-2"><li v-for="(c, i) in closures" :key="i" class="flex items-center justify-between rounded-lg bg-paper-2 px-3 py-2 text-sm"><span><strong>{{ c.from }}–{{ c.to }}</strong> · "{{ c.note }}"</span><button class="ab inline-flex h-10 w-10 items-center justify-center rounded-full" :aria-label="`Remove ${c.note}`" @click="closures.splice(i, 1)"><Trash2 class="h-4 w-4" /></button></li></ul>
          <button class="btn btn-outline btn-sm mt-3" @click="closures.push({ from: '1 Jan', to: '1 Jan', note: 'New Year' })"><Plus class="h-4 w-4" /> Add closed dates</button>
        </div>
        <div class="rounded-2xl border border-line bg-card p-4">
          <h2 class="font-bold text-[#193B50]">Receiving orders</h2>
          <ul class="mt-2 space-y-1 text-sm"><li v-for="m in biz.methods" :key="m" class="flex items-center gap-2"><ShoppingBag class="h-4 w-4 text-[#159B83]" aria-hidden="true" />{{ m }}</li></ul>
          <dl class="mt-3 grid grid-cols-2 gap-2 text-sm"><dt class="text-muted">Preparation time</dt><dd class="font-semibold">25 min</dd><dt class="text-muted">Slot size</dt><dd class="font-semibold">15 min</dd><dt class="text-muted">Book ahead</dt><dd class="font-semibold">up to 7 days</dd></dl>
        </div>
        <div class="flex justify-end"><button class="btn btn-primary" :disabled="week.some(bad)" @click="done('Hours saved')">Save hours</button></div>
      </section>
    </div>

    <!-- PREVIEW (F-01, B-33) -->
    <div v-else class="mt-5">
      <p class="text-sm text-ink-2">See your shop exactly as customers will, even before IsokoHub approves it.</p>
      <div class="mt-3 overflow-hidden rounded-2xl border-2 border-[#193B50] bg-card shadow-lg">
        <div class="flex flex-wrap items-center gap-3 bg-[#193B50] px-4 py-3 text-white" role="note">
          <Lock class="h-4 w-4 text-[#F4A340]" aria-hidden="true" />
          <p class="min-w-0 flex-1 text-sm"><strong class="uppercase tracking-wide text-[#F4A340]">Private preview.</strong> Only you and your team can see this. Status: <strong>{{ approval[0] }}</strong>. {{ biz.approval === "pending" ? "Customers can't see or order from this shop yet." : "" }}</p>
          <button class="btn btn-accent btn-sm" @click="tab = 'profile'">Back to workspace</button>
        </div>
        <div class="h-28 bg-gradient-to-br from-[#193B50] to-[#159B83] sm:h-36" />
        <div class="p-4 sm:p-6">
          <div class="flex items-center gap-3"><span class="-mt-14 inline-flex h-16 w-16 items-center justify-center rounded-2xl border-4 border-white bg-[#F4A340] text-xl font-extrabold text-[#193B50]">{{ biz.short[0] }}</span><div><p class="display text-xl font-extrabold text-[#193B50]">{{ biz.name }}</p><p class="text-sm text-muted">{{ biz.kind }} · {{ biz.location }}</p></div></div>
          <ul class="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <li v-for="it in biz.items.filter((i) => i.status !== 'removed').slice(0, 6)" :key="it.id" class="flex gap-3 rounded-xl border border-line p-3">
              <PvThumb :name="it.name" :tone="it.tone" size="h-16 w-16" />
              <div class="min-w-0 flex-1">
                <p class="text-sm font-semibold leading-snug">{{ it.name }}</p>
                <p class="num text-sm font-bold">{{ rwf(it.price) }}</p>
                <PvTag v-if="it.status === 'draft'" tone="warn">Draft · only you see this</PvTag>
                <p class="mt-1 text-xs font-semibold text-muted">Preview: ordering is off</p>
              </div>
            </li>
          </ul>
        </div>
      </div>
    </div>
  </PvState>
</template>
