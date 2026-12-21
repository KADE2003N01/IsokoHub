<script setup>
// DESIGN PREVIEW ONLY: Promotions (plan 4.6): discount codes, code editor, shop announcement.
import { ref, reactive, computed } from "vue";
import { Plus, Pencil, Lock, Megaphone, TicketPercent } from "lucide-vue-next";
import { biz, done } from "../store.js";
import { rwf } from "../data.js";
import { promoStatus } from "../ui/status.js";
import { confirmDialog } from "../../composables/useConfirm.js";
import PvTag from "../ui/PvTag.vue";
import PvSwitch from "../ui/PvSwitch.vue";
import PvDrawer from "../ui/PvDrawer.vue";
import PvState from "../ui/PvState.vue";

const discount = (p) => (p.kind === "percent" ? `${p.value}%` : rwf(p.value));
const limits = (p) => [p.min ? `min ${rwf(p.min)}` : "no minimum", p.max ? `${p.used}/${p.max} used` : `${p.used} used`, p.perCustomer ? `${p.perCustomer} per customer` : null].filter(Boolean).join(" · ");
const switchable = (p) => ["live", "off", "scheduled"].includes(p.status);

function toggle(p, v) {
  p.status = v ? "live" : "off";
  done(v ? `${p.code} switched on` : `${p.code} switched off`);
}
async function endNow(p) {
  if (await confirmDialog({ title: `End ${p.code} now?`, body: "Customers can't use it any more. Its results stay in your reports.", confirmLabel: "End code", danger: true })) {
    p.status = "expired";
    done(`${p.code} ended`);
  }
}

const editing = ref(null);
const form = reactive({});
function edit(p) {
  Object.assign(form, p ? { ...p } : { id: null, code: "", kind: "percent", value: 10, min: 0, max: null, perCustomer: 1, from: "", until: "", shown: false, used: 0 });
  editing.value = p || { new: true };
}
const example = 20000;
const pays = computed(() => {
  const v = Number(form.value) || 0;
  const off = form.kind === "percent" ? Math.round((example * v) / 100) : v;
  return Math.max(0, example - off);
});

const announcement = reactive({ text: "Closed on 25 December. Orders resume on the 26th.", until: "26 Dec", editing: false });
</script>

<template>
  <Teleport to="#pv-actions" defer>
    <button class="btn btn-primary" @click="edit(null)"><Plus class="h-4 w-4" /> New code</button>
  </Teleport>

  <PvState empty-title="No discount codes yet" empty-text="Create a code like SAVE10 to reward regular customers or bring in new ones." :empty-icon="TicketPercent">
    <section aria-labelledby="codes-h">
      <h2 id="codes-h" class="font-bold text-[#193B50]">Discount codes</h2>
      <!-- Desktop table -->
      <div class="mt-3 hidden overflow-hidden rounded-2xl border border-line bg-card lg:block">
        <table class="w-full text-left text-sm">
          <thead class="bg-[#F1F4F2] text-xs uppercase tracking-wide text-[#193B50]">
            <tr><th class="px-4 py-3">Code</th><th class="px-4 py-3">Discount</th><th class="px-4 py-3">Limits</th><th class="px-4 py-3">Window</th><th class="px-4 py-3">On shop page</th><th class="px-4 py-3">Results</th><th class="px-4 py-3">Status</th><th class="px-4 py-3"><span class="sr-only">Actions</span></th></tr>
          </thead>
          <tbody>
            <tr v-for="p in biz.promos" :key="p.id" class="border-t border-line">
              <td class="px-4 py-3 font-mono font-bold text-[#193B50]">{{ p.code }}</td>
              <td class="num px-4 py-3 font-semibold">{{ discount(p) }}</td>
              <td class="px-4 py-3 text-ink-2">{{ limits(p) }}</td>
              <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ p.from }}{{ p.until ? ` – ${p.until}` : " onwards" }}</td>
              <td class="px-4 py-3">{{ p.shown ? "Yes" : "No" }}</td>
              <td class="num px-4 py-3 text-ink-2">{{ p.results ? `${rwf(p.results.value)} · −${rwf(p.results.discount)}` : "—" }}</td>
              <td class="px-4 py-3"><PvTag :tone="promoStatus(p.status)[1]">{{ promoStatus(p.status)[0] }}</PvTag></td>
              <td class="px-4 py-3">
                <div class="flex items-center justify-end gap-1">
                  <PvSwitch v-if="switchable(p)" :model-value="p.status === 'live'" :label="`${p.code} switched on`" hide-text @update:model-value="toggle(p, $event)" />
                  <button class="ab inline-flex h-10 w-10 items-center justify-center rounded-full" :aria-label="`Edit ${p.code}`" @click="edit(p)"><Pencil class="h-4 w-4" /></button>
                  <button v-if="p.status === 'live'" class="btn btn-ghost btn-sm text-danger" @click="endNow(p)">End now</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <!-- Cards below 1024 px -->
      <ul class="mt-3 grid gap-3 sm:grid-cols-2 lg:hidden">
        <li v-for="p in biz.promos" :key="p.id" class="rounded-2xl border border-line bg-card p-4">
          <div class="flex items-center justify-between"><span class="font-mono text-lg font-bold text-[#193B50]">{{ p.code }}</span><PvTag :tone="promoStatus(p.status)[1]">{{ promoStatus(p.status)[0] }}</PvTag></div>
          <p class="num mt-1 text-2xl font-extrabold">{{ discount(p) }} <span class="text-sm font-semibold text-muted">off</span></p>
          <p class="mt-1 text-sm text-ink-2">{{ limits(p) }}</p>
          <p class="text-sm text-ink-2">{{ p.from }}{{ p.until ? ` – ${p.until}` : " onwards" }} · {{ p.shown ? "shown on shop page" : "not shown on shop page" }}</p>
          <p v-if="p.results" class="num mt-1 text-sm">{{ rwf(p.results.value) }} order value · −{{ rwf(p.results.discount) }}</p>
          <div class="mt-3 flex items-center justify-between border-t border-line pt-2">
            <PvSwitch v-if="switchable(p)" :model-value="p.status === 'live'" :label="`${p.code} switched on`" @update:model-value="toggle(p, $event)" />
            <span v-else class="text-xs text-muted">No switch: this code has {{ p.status === "expired" ? "expired" : "been used up" }}</span>
            <button class="btn btn-outline btn-sm" @click="edit(p)"><Pencil class="h-4 w-4" /> Edit</button>
          </div>
        </li>
      </ul>
    </section>

    <section class="mt-6 rounded-2xl border border-line bg-card p-4 sm:p-5" aria-labelledby="ann-h">
      <div class="flex items-center justify-between gap-2">
        <h2 id="ann-h" class="flex items-center gap-2 font-bold text-[#193B50]"><Megaphone class="h-5 w-5 text-[#159B83]" aria-hidden="true" /> Shop announcement <span class="rounded-full border border-dashed border-[#193B50]/40 px-1.5 text-[0.65rem] font-semibold">Phase 4</span></h2>
        <button v-if="!announcement.editing" class="btn btn-outline btn-sm" @click="announcement.editing = true">Edit</button>
      </div>
      <template v-if="announcement.editing">
        <label class="label mt-3" for="pv-ann">Text (up to 280 characters)</label>
        <textarea id="pv-ann" v-model="announcement.text" maxlength="280" rows="2" class="field" />
        <p class="hint num">{{ announcement.text.length }}/280</p>
        <label class="label mt-3" for="pv-ann-until">Show until (optional)</label>
        <input id="pv-ann-until" v-model="announcement.until" class="field sm:max-w-xs" />
        <div class="mt-3 flex flex-wrap justify-end gap-2"><button class="btn btn-ghost btn-sm text-danger" @click="announcement.text = ''; announcement.editing = false; done('Announcement removed')">Remove</button><button class="btn btn-primary btn-sm" @click="announcement.editing = false; done('Announcement saved')">Save</button></div>
      </template>
      <div v-else-if="announcement.text" class="mt-3 rounded-xl border-l-4 border-[#F4A340] bg-[#FFF7EA] px-4 py-3">
        <p class="text-[0.95rem]">"{{ announcement.text }}"</p>
        <p class="mt-1 text-xs text-muted">Visible on your shop page{{ announcement.until ? ` until ${announcement.until}` : "" }}</p>
      </div>
      <p v-else class="mt-2 text-sm text-muted">No announcement. Use one for holidays, new arrivals or changed hours.</p>
    </section>
  </PvState>

  <PvDrawer :open="!!editing" :title="editing?.new ? 'New discount code' : `Edit ${form.code}`" @close="editing = null">
    <label class="label" for="pv-code">Code</label>
    <input id="pv-code" v-model="form.code" class="field font-mono uppercase" placeholder="SAVE10" :disabled="!editing?.new && form.used > 0" />
    <p v-if="!editing?.new && form.used > 0" class="hint flex items-center gap-1"><Lock class="h-3 w-3" aria-hidden="true" /> The code, type and value are locked after the first use, so customers aren't surprised.</p>
    <fieldset class="mt-4">
      <legend class="label">Type of discount</legend>
      <div class="flex gap-2">
        <button v-for="[k, l] in [['percent', 'Percentage'], ['fixed', 'Fixed amount (RWF)']]" :key="k" type="button" class="chip flex-1 justify-center" :class="form.kind === k && 'chip-on'" :aria-pressed="form.kind === k" :disabled="!editing?.new && form.used > 0" @click="form.kind = k">{{ l }}</button>
      </div>
    </fieldset>
    <div class="mt-4 grid gap-4 sm:grid-cols-2">
      <div><label class="label" for="pv-val">{{ form.kind === "percent" ? "Percent off" : "Amount off (RWF)" }}</label><input id="pv-val" v-model="form.value" inputmode="numeric" class="field num" :disabled="!editing?.new && form.used > 0" /></div>
      <div><label class="label" for="pv-min">Minimum order (RWF)</label><input id="pv-min" v-model="form.min" inputmode="numeric" class="field num" /></div>
      <div><label class="label" for="pv-max">Total uses</label><input id="pv-max" v-model="form.max" inputmode="numeric" class="field num" placeholder="No limit" /></div>
      <div><label class="label" for="pv-pc">Uses per customer</label><input id="pv-pc" v-model="form.perCustomer" inputmode="numeric" class="field num" placeholder="No limit" /></div>
      <div><label class="label" for="pv-from">Starts</label><input id="pv-from" v-model="form.from" class="field" placeholder="Today" /></div>
      <div><label class="label" for="pv-until">Ends</label><input id="pv-until" v-model="form.until" class="field" placeholder="No end date" /></div>
    </div>
    <label class="mt-4 flex min-h-11 items-center justify-between gap-3 rounded-xl border border-line px-3"><span class="text-sm font-semibold">Show this code on my shop page</span><PvSwitch v-model="form.shown" label="Show on shop page" hide-text /></label>
    <div class="mt-4 rounded-xl bg-[#193B50] px-4 py-3 text-white" aria-live="polite">
      <p class="text-xs font-semibold uppercase tracking-wide text-white/75">Live preview</p>
      <p class="mt-1">On a <strong class="num">{{ rwf(example) }}</strong> order the customer pays <strong class="num text-[#F4A340]">{{ rwf(pays) }}</strong>.</p>
    </div>
    <template #footer>
      <button class="btn btn-ghost" @click="editing = null">Cancel</button>
      <button class="btn btn-primary" @click="editing = null; done('Code saved')">Save code</button>
    </template>
  </PvDrawer>
</template>
