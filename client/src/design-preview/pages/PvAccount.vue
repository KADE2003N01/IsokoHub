<script setup>
// DESIGN PREVIEW ONLY: My account (plan 4.14): profile, sign-in & security (2FA preview),
// notification preferences (O-2: staff emails only with preferences, Phase 4).
import { ref, reactive } from "vue";
import { UserRound, KeyRound, Bell, ShieldCheck, Smartphone, LogOut, Download, MailCheck } from "lucide-vue-next";
import { biz, isOwner, done } from "../store.js";
import { confirmDialog } from "../../composables/useConfirm.js";
import PvTabs from "../ui/PvTabs.vue";
import PvSwitch from "../ui/PvSwitch.vue";
import PvTag from "../ui/PvTag.vue";

const tab = ref("profile");
const step = ref(0); // 2FA: 0 off · 1 scan · 2 confirm · 3 on
const code = ref("");
async function signOutAll() {
  if (await confirmDialog({ title: "Sign out everywhere?", body: "You'll be signed out on every phone and computer, including this one.", confirmLabel: "Sign out everywhere", danger: true })) done("Signed out everywhere");
}
const prefs = reactive([
  { event: "New order", app: true, email: false, who: "Order access" },
  { event: "Customer cancelled or asked for a new time", app: true, email: false, who: "Order access" },
  { event: "Support replied to your case", app: true, email: true, who: "Person who opened the case" },
  { event: "Item removed by IsokoHub · low stock", app: true, email: false, who: "Manage items" },
  { event: "New review · review hidden", app: true, email: false, who: "Owner only" },
  { event: "Approval, suspension, reinstatement", app: true, email: true, who: "Owner only" },
]);
</script>

<template>
  <PvTabs v-model="tab" label="My account" :tabs="[{ key: 'profile', label: 'Profile', icon: UserRound }, { key: 'security', label: 'Sign-in & security', icon: KeyRound }, { key: 'notifications', label: 'Notifications', icon: Bell }]" />

  <div v-if="tab === 'profile'" class="mt-5 grid gap-5 lg:grid-cols-3">
    <form class="rounded-2xl border border-line bg-card p-4 sm:p-6 lg:col-span-2" @submit.prevent="done('Profile saved')">
      <div class="flex items-center gap-4"><span class="inline-flex h-16 w-16 items-center justify-center rounded-full bg-[#193B50] text-xl font-bold text-white">{{ isOwner ? "SK" : "EN" }}</span><button type="button" class="btn btn-outline btn-sm" @click="done('Photo changed')">Change photo</button></div>
      <div class="mt-5 grid gap-4 sm:grid-cols-2">
        <div><label class="label" for="a-n">Full name</label><input id="a-n" class="field" :value="isOwner ? 'Sample Owner' : 'Eric N.'" /></div>
        <div><label class="label" for="a-p">Phone</label><input id="a-p" class="field num" value="078 000 0001" /><p class="hint">07XXXXXXXX or +2507XXXXXXXX</p></div>
      </div>
      <div class="mt-5 flex justify-end border-t border-line pt-4"><button class="btn btn-primary">Save</button></div>
    </form>
    <aside class="space-y-4">
      <div class="rounded-2xl border border-line bg-card p-4"><p class="eyebrow">Your business</p><p class="mt-1 font-bold">{{ biz.name }}</p><p class="text-sm text-muted">{{ isOwner ? "Owner" : "Team member" }}</p></div>
      <div class="rounded-2xl border border-[#159B83]/40 bg-[#DDF3EE]/50 p-4"><p class="flex items-center gap-2 font-bold text-[#0B5D4F]"><MailCheck class="h-4 w-4" aria-hidden="true" /> Email confirmed</p><p class="mt-1 text-sm text-ink-2">owner@sample.isokohub.test</p></div>
    </aside>
  </div>

  <div v-else-if="tab === 'security'" class="mt-5 grid gap-5 lg:grid-cols-2">
    <section class="rounded-2xl border border-line bg-card p-4 sm:p-6">
      <h2 class="font-bold text-[#193B50]">Sign-in</h2>
      <dl class="mt-3 divide-y divide-line text-sm">
        <div class="flex items-center justify-between py-3"><dt>Email</dt><dd class="flex items-center gap-2">owner@sample.isokohub.test <button class="btn btn-ghost btn-sm">Change</button></dd></div>
        <div class="flex items-center justify-between py-3"><dt>Password</dt><dd class="flex items-center gap-2">Changed 3 months ago <button class="btn btn-ghost btn-sm">Change</button></dd></div>
      </dl>
      <button class="btn btn-outline mt-4" @click="signOutAll"><LogOut class="h-4 w-4" /> Sign out everywhere</button>
    </section>
    <section class="rounded-2xl border border-line bg-card p-4 sm:p-6">
      <div class="flex items-center justify-between gap-2"><h2 class="font-bold text-[#193B50]">Two-step sign-in</h2><PvTag :tone="step === 3 ? 'progress' : 'muted'" :icon="ShieldCheck">{{ step === 3 ? "On" : "Off" }}</PvTag></div>
      <p class="mt-1 text-sm text-ink-2">A 6-digit code from an authenticator app, as well as your password. <span class="text-muted">(Phase 2 · visual preview)</span></p>
      <div v-if="step === 0" class="mt-4"><button class="btn btn-primary" @click="step = 1"><Smartphone class="h-4 w-4" /> Set up</button></div>
      <ol v-else-if="step < 3" class="mt-4 space-y-4">
        <li class="flex gap-3" :class="step !== 1 && 'opacity-60'">
          <span class="num inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#193B50] text-xs font-bold text-white">1</span>
          <div>
            <p class="font-semibold">Scan this code with your authenticator app</p>
            <div class="mt-2 grid h-32 w-32 grid-cols-8 gap-0.5 rounded-lg border border-line bg-white p-2" aria-label="Sample QR code (not real)"><span v-for="i in 64" :key="i" :class="(i * 37) % 5 < 2 ? 'bg-[#193B50]' : ''" /></div>
            <p class="mt-1 text-xs text-muted">Sample pattern, not a real code. Manual key: <span class="font-mono">SAMP LEKE YNOT REAL</span></p>
            <button v-if="step === 1" class="btn btn-outline btn-sm mt-2" @click="step = 2">Next</button>
          </div>
        </li>
        <li class="flex gap-3" :class="step !== 2 && 'opacity-60'">
          <span class="num inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#193B50] text-xs font-bold text-white">2</span>
          <div class="flex-1">
            <label class="font-semibold" for="a-code">Enter the 6-digit code</label>
            <input id="a-code" v-model="code" class="field num mt-2 !w-40 text-center font-mono tracking-[0.4em]" inputmode="numeric" maxlength="6" :disabled="step !== 2" />
            <button v-if="step === 2" class="btn btn-primary btn-sm mt-2 block" :disabled="code.length !== 6" @click="step = 3; done('Two-step sign-in switched on')">Confirm</button>
          </div>
        </li>
      </ol>
      <div v-else class="mt-4 rounded-xl border border-line bg-paper-2 p-3">
        <p class="text-sm font-semibold">Recovery codes</p>
        <p class="text-xs text-muted">Shown once. Keep them somewhere safe.</p>
        <ul class="num mt-2 grid grid-cols-2 gap-1 font-mono text-sm"><li v-for="i in 6" :key="i">SAMPLE-{{ 1000 + i * 7 }}</li></ul>
        <div class="mt-3 flex flex-wrap gap-2"><button class="btn btn-outline btn-sm" @click="done('Codes downloaded')"><Download class="h-4 w-4" /> Download</button><button class="btn btn-ghost btn-sm text-danger" @click="step = 0; code = ''">Turn off</button></div>
      </div>
    </section>
  </div>

  <section v-else class="mt-5 rounded-2xl border border-line bg-card p-4 sm:p-6">
    <h2 class="font-bold text-[#193B50]">What you're told about <span class="rounded-full border border-dashed border-[#193B50]/40 px-1.5 text-[0.65rem] font-semibold">Phase 4</span></h2>
    <p class="mt-1 text-sm text-ink-2">You only receive notifications about things you can open. Team members' emails start only once these preferences exist.</p>
    <div class="mt-4 overflow-x-auto">
      <table class="w-full min-w-[34rem] text-left text-sm">
        <thead class="text-xs uppercase tracking-wide text-[#193B50]"><tr><th class="py-2">Event</th><th class="py-2">Who receives it</th><th class="py-2 text-center">In the app</th><th class="py-2 text-center">Email</th></tr></thead>
        <tbody>
          <tr v-for="p in prefs" :key="p.event" class="border-t border-line">
            <td class="py-2 pr-3 font-semibold">{{ p.event }}</td>
            <td class="py-2 pr-3 text-ink-2">{{ p.who }}</td>
            <td class="py-2 text-center"><PvSwitch v-model="p.app" :label="`${p.event} in the app`" hide-text /></td>
            <td class="py-2 text-center"><PvSwitch v-model="p.email" :label="`${p.event} by email`" hide-text /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="mt-4 flex justify-end"><button class="btn btn-primary" @click="done('Preferences saved')">Save preferences</button></div>
  </section>
</template>
