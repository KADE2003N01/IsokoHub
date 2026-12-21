<script setup>
// DESIGN PREVIEW ONLY: Support (plan 4.13). One page title (B-11). On phones the conversation is
// its own screen with "Back to cases", so it never opens off-screen (B-26).
import { ref, computed, nextTick } from "vue";
import { Plus, ArrowLeft, Send, LifeBuoy, Search, MessageCircle } from "lucide-vue-next";
import { biz, done } from "../store.js";
import { caseStatus } from "../ui/status.js";
import PvTag from "../ui/PvTag.vue";
import PvTabs from "../ui/PvTabs.vue";
import PvDrawer from "../ui/PvDrawer.vue";
import PvState from "../ui/PvState.vue";

const tab = ref("mine");
const openId = ref(null);
const current = computed(() => biz.value.cases.find((c) => c.id === openId.value));
const reply = ref("");
const threadEl = ref(null);

async function open(c) {
  openId.value = c.id;
  await nextTick();
  threadEl.value?.focus();
}
function send() {
  current.value.thread.push({ who: "You", at: "Just now", text: reply.value.trim() });
  reply.value = "";
  done("Message sent");
}

const creating = ref(false);
const orderQ = ref("");
const recent = computed(() => biz.value.orders.map((o) => o.code).filter((c) => c.toLowerCase().includes(orderQ.value.toLowerCase())).slice(0, 5));
const pickedOrder = ref("");
</script>

<template>
  <Teleport to="#pv-actions" defer>
    <button class="btn btn-primary" @click="creating = true"><Plus class="h-4 w-4" /> New case</button>
  </Teleport>

  <PvTabs v-model="tab" label="Support cases" :tabs="[{ key: 'mine', label: 'Your cases', count: biz.cases.length }, { key: 'shop', label: 'Cases about your shop', soon: 'Phase 3' }]" />

  <div v-if="tab === 'shop'" class="mt-5 rounded-2xl border border-dashed border-line-2 bg-card p-6 text-center text-sm text-ink-2">
    <p class="font-bold text-[#193B50]">Cases about your shop</p>
    <p class="mx-auto mt-1 max-w-md">When a customer contacts IsokoHub about your shop, you'll see the case's subject, status and dates here (no customer messages or contact details).</p>
  </div>

  <PvState v-else empty-title="No support cases" empty-text="Need help with an order, your shop or your account? Open a case and IsokoHub Support will reply here." :empty-icon="LifeBuoy">
    <div class="mt-5 grid gap-4 lg:grid-cols-[22rem_1fr]">
      <!-- Case list: hidden on phones and tablets while a conversation is open -->
      <ul class="space-y-2" :class="openId && 'max-lg:hidden'" aria-label="Your cases">
        <li v-for="c in biz.cases" :key="c.id">
          <button class="w-full rounded-xl border p-3 text-left transition" :class="openId === c.id ? 'border-[#193B50] bg-[#E4EDF3]' : 'border-line bg-card hover:border-line-3'" :aria-current="openId === c.id ? 'true' : undefined" @click="open(c)">
            <span class="flex items-center justify-between gap-2"><span class="num text-xs font-semibold text-muted">#{{ c.id }} · {{ c.category }}</span><PvTag :tone="caseStatus(c.status)">{{ c.status }}</PvTag></span>
            <span class="mt-1 block font-semibold leading-snug">{{ c.subject }}</span>
            <span class="mt-0.5 block text-xs text-muted">Updated {{ c.updated }}<template v-if="c.order"> · {{ c.order }}</template></span>
          </button>
        </li>
      </ul>

      <!-- Conversation -->
      <section v-if="current" class="flex min-h-[28rem] flex-col rounded-2xl border border-line bg-card" :aria-label="`Case ${current.id}`">
        <header class="border-b border-line p-4">
          <button class="mb-2 inline-flex min-h-11 items-center gap-1 text-sm font-bold text-[#193B50] lg:hidden" @click="openId = null"><ArrowLeft class="h-4 w-4" /> Back to cases</button>
          <h2 ref="threadEl" tabindex="-1" class="font-bold text-[#193B50] outline-none">{{ current.subject }}</h2>
          <p class="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted"><span class="num">#{{ current.id }}</span>· {{ current.category }}<template v-if="current.order"> · Order <span class="font-mono">{{ current.order }}</span></template><PvTag :tone="caseStatus(current.status)">{{ current.status }}</PvTag></p>
        </header>
        <ol class="flex-1 space-y-3 p-4">
          <li v-for="(m, i) in current.thread" :key="i" class="flex" :class="m.who === 'You' ? 'justify-end' : 'justify-start'">
            <div class="max-w-[85%] rounded-2xl px-4 py-2.5" :class="m.who === 'You' ? 'rounded-br-sm bg-[#193B50] text-white' : 'rounded-bl-sm bg-[#EEF1EE]'">
              <p class="text-xs font-bold" :class="m.who === 'You' ? 'text-white/80' : 'text-[#0B5D4F]'">{{ m.who }} · {{ m.at }}</p>
              <p class="mt-0.5 text-sm leading-relaxed">{{ m.text }}</p>
            </div>
          </li>
        </ol>
        <form v-if="!['Closed', 'Resolved'].includes(current.status)" class="flex items-end gap-2 border-t border-line p-3" @submit.prevent="send">
          <label class="flex-1"><span class="sr-only">Your message</span><textarea v-model="reply" rows="2" class="field" placeholder="Write a message to IsokoHub Support" /></label>
          <button class="btn btn-primary" :disabled="!reply.trim()"><Send class="h-4 w-4" /><span class="sr-only sm:not-sr-only">Send</span></button>
        </form>
        <p v-else class="border-t border-line p-4 text-sm text-muted">This case is {{ current.status.toLowerCase() }}. Open a new case if you need more help.</p>
      </section>
      <div v-else class="hidden items-center justify-center rounded-2xl border border-dashed border-line-2 bg-card p-8 text-center text-sm text-muted lg:flex">
        <div><MessageCircle class="mx-auto mb-2 h-8 w-8 text-[#159B83]" aria-hidden="true" />Choose a case to read the conversation.</div>
      </div>
    </div>
  </PvState>

  <PvDrawer :open="creating" title="New support case" subtitle="IsokoHub Support usually replies within one working day." @close="creating = false">
    <label class="label" for="c-cat">What is it about?</label>
    <select id="c-cat" class="field"><option>Order problem</option><option>Account and shop</option><option>Report a review</option><option>Listings</option><option>Payments</option><option>Other</option></select>
    <label class="label mt-4" for="c-order">Order (optional)</label>
    <div class="relative"><Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" /><input id="c-order" v-model="orderQ" class="field !pl-9 font-mono" placeholder="Search by code: ISK-… or CB-…" /></div>
    <div class="mt-2 flex flex-wrap gap-2"><button v-for="c in recent" :key="c" type="button" class="chip font-mono" :class="pickedOrder === c && 'chip-on'" :aria-pressed="pickedOrder === c" @click="pickedOrder = c">{{ c }}</button></div>
    <label class="label mt-4" for="c-subj">Subject</label>
    <input id="c-subj" class="field" />
    <label class="label mt-4" for="c-msg">Message</label>
    <textarea id="c-msg" rows="5" class="field" />
    <p class="hint">The case is attached to <strong>{{ biz.short }}</strong>.</p>
    <template #footer>
      <button class="btn btn-ghost" @click="creating = false">Cancel</button>
      <button class="btn btn-primary" @click="creating = false; done('Case opened')">Open case</button>
    </template>
  </PvDrawer>
</template>
