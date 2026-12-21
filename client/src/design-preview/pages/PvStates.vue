<script setup>
// DESIGN PREVIEW ONLY: a gallery of confirmations, banners, states and toasts used across the
// workspace, so each can be opened and judged on its own.
import { confirmDialog } from "../../composables/useConfirm.js";
import { useToast } from "../../composables/useToast.js";
import { pv, done } from "../store.js";
import PvTag from "../ui/PvTag.vue";
import PvSwitch from "../ui/PvSwitch.vue";

const toast = useToast();
const dialogs = [
  { label: "Pause with active orders", o: { title: "Pause new orders?", body: "3 orders are still in progress. They stay on your board and you can finish them.", confirmLabel: "Pause new orders", cancelLabel: "Keep accepting" } },
  { label: "Suspend a team member", o: { title: "Suspend Eric N.?", body: "They lose access to this workspace straight away. You can restore them later.", confirmLabel: "Suspend", danger: true } },
  { label: "Remove a review reply", o: { title: "Remove your reply?", body: "Customers will no longer see it.", confirmLabel: "Remove reply", danger: true } },
  { label: "Sign out everywhere", o: { title: "Sign out everywhere?", body: "You'll be signed out on every phone and computer, including this one.", confirmLabel: "Sign out everywhere", danger: true } },
  { label: "Ask for a new review", o: { title: "Ask IsokoHub to review your shop again?", body: "Make sure you've fixed the reasons given. IsokoHub will check your details again.", confirmLabel: "Ask for review" } },
  { label: "Unsaved changes", o: { title: "Discard your changes?", body: "You changed this page but didn't save it.", confirmLabel: "Discard changes", cancelLabel: "Keep editing", danger: true } },
];
async function show(d) {
  const ok = await confirmDialog(d.o);
  toast.info(ok ? `You chose "${d.o.confirmLabel}".` : "You went back.", "Design preview");
}
</script>

<template>
  <div class="grid gap-5 lg:grid-cols-2">
    <section class="rounded-2xl border border-line bg-card p-4 sm:p-5">
      <h2 class="font-bold text-[#193B50]">Confirmation dialogs</h2>
      <p class="text-sm text-muted">Every action that is irreversible or cuts access asks first (B-13).</p>
      <div class="mt-3 flex flex-wrap gap-2"><button v-for="d in dialogs" :key="d.label" class="btn btn-outline btn-sm" @click="show(d)">{{ d.label }}</button></div>
    </section>

    <section class="rounded-2xl border border-line bg-card p-4 sm:p-5">
      <h2 class="font-bold text-[#193B50]">Workspace notices</h2>
      <p class="text-sm text-muted">Switch these on, then visit any page. At most two show; the rest fold into "More notices".</p>
      <ul class="mt-3 space-y-1">
        <li class="flex items-center justify-between gap-3"><span class="text-sm">Business suspended by IsokoHub (PD-1)</span><PvSwitch v-model="pv.banners.suspended" label="Business suspended notice" hide-text /></li>
        <li class="flex items-center justify-between gap-3"><span class="text-sm">Two-step sign-in required</span><PvSwitch v-model="pv.banners.twoFactor" label="Two-step sign-in notice" hide-text /></li>
        <li class="flex items-center justify-between gap-3"><span class="text-sm">IsokoHub paused ordering (B-25)</span><PvSwitch v-model="pv.banners.ordering" label="Ordering paused notice" hide-text /></li>
      </ul>
      <p class="mt-2 text-xs text-muted">The beauty studio sample is waiting for approval, so it shows that notice too. Staff views show "Switch business".</p>
    </section>

    <section class="rounded-2xl border border-line bg-card p-4 sm:p-5">
      <h2 class="font-bold text-[#193B50]">Page states</h2>
      <p class="text-sm text-muted">Every page has loading, empty and error states with Retry (B-05, B-18). Pick one here or in the preview bar, then open any page.</p>
      <div class="mt-3 flex flex-wrap gap-2"><button v-for="s in ['ready', 'empty', 'loading', 'error']" :key="s" class="chip" :class="pv.state === s && 'chip-on'" :aria-pressed="pv.state === s" @click="pv.state = s">{{ { ready: "Populated", empty: "Empty", loading: "Loading", error: "Error" }[s] }}</button></div>
    </section>

    <section class="rounded-2xl border border-line bg-card p-4 sm:p-5">
      <h2 class="font-bold text-[#193B50]">Status vocabulary</h2>
      <p class="text-sm text-muted">Every status has words; colour is never the only signal. "Simulated" money is dashed.</p>
      <div class="mt-3 flex flex-wrap gap-1.5">
        <PvTag tone="new">New</PvTag><PvTag tone="info">Accepted</PvTag><PvTag tone="progress">In preparation</PvTag><PvTag tone="ready">Ready</PvTag><PvTag tone="done">Completed</PvTag><PvTag tone="danger">Cancelled</PvTag>
        <PvTag tone="muted">Cash · collect at handover</PvTag><PvTag tone="progress">Cash received</PvTag><PvTag tone="warn">Mobile money · not paid yet</PvTag><PvTag tone="sim">Mobile money · marked paid (simulated)</PvTag><PvTag tone="sim">Marked refunded (simulated)</PvTag>
        <PvTag tone="progress">Published</PvTag><PvTag tone="warn">Draft</PvTag><PvTag tone="new">Low stock (4)</PvTag><PvTag tone="danger">Removed by IsokoHub</PvTag><PvTag tone="info">Invited · expires 28 Dec</PvTag>
      </div>
    </section>

    <section class="rounded-2xl border border-line bg-card p-4 sm:p-5 lg:col-span-2">
      <h2 class="font-bold text-[#193B50]">Messages after an action</h2>
      <div class="mt-3 flex flex-wrap gap-2">
        <button class="btn btn-outline btn-sm" @click="done('Item saved')">Success</button>
        <button class="btn btn-outline btn-sm" @click="toast.info('A new order is waiting on the board.', 'New order')">New order</button>
        <button class="btn btn-outline btn-sm" @click="toast.warning('Two orders are due in 10 minutes.')">Warning</button>
        <button class="btn btn-outline btn-sm" @click="toast.error('That pickup time just filled up. Please pick another slot.')">Error</button>
      </div>
    </section>
  </div>
</template>
