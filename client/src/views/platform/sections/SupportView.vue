<script setup>
import ActionButton from "../../../components/platform/ActionButton.vue";
import HistorySection from "../../../components/platform/HistorySection.vue";
// Support & disputes. Cases opened by customers and vendors. Replies are visible to the
// requester; internal notes never are. support.manage: reply, notes, assign, escalate,
// resolve, close, reopen.
import { ref, onMounted, watch, computed } from "vue";
import { useRoute } from "vue-router";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { when } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Pager from "../../../components/platform/Pager.vue";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Drawer from "../../../components/platform/Drawer.vue";
import Facts from "../../../components/platform/Facts.vue";

const platform = usePlatformStore();
const route = useRoute();
const toast = useToast();
const canManage = computed(() => platform.can("support.manage"));
const status = ref("active");
const category = ref("");
const mine = ref(false);
const q = ref("");
const list = usePlatformList("/support/cases", () => ({ status: status.value, category: category.value, mine: mine.value ? "1" : "", q: q.value.trim() }));
let t;
watch(q, () => (clearTimeout(t), (t = setTimeout(() => list.load(1), 300))));
watch([status, category, mine], () => list.load(1));
onMounted(() => {
  list.load(1);
  const caseId = Number(route.query.case);
  if (Number.isSafeInteger(caseId) && caseId > 0) show(caseId);
});

const open = ref(null);
const reply = ref("");
const note = ref("");
const busy = ref(false);
async function show(id) {
  try {
    open.value = (await platformApi.get(`/support/cases/${id}`)).data.case;
  } catch (e) {
    toast.error(platformError(e));
  }
}
async function post(kind) {
  const body = kind === "messages" ? { message: reply.value } : { note: note.value };
  busy.value = true;
  try {
    await platformApi.post(`/support/cases/${open.value.id}/${kind}`, body);
    if (kind === "messages") reply.value = "";
    else note.value = "";
    await show(open.value.id);
    list.load();
  } catch (e) {
    toast.error(platformError(e));
  } finally {
    busy.value = false;
  }
}
async function act(kind) {
  const c = open.value;
  const specs = {
    assign: { title: "Assign the case", reason: "optional", confirmLabel: "Assign", path: "assign", fields: [{ key: "adminId", label: "Administrator id (empty = unassign)", placeholder: String(platform.me?.user?.id || ""), value: String(platform.me?.user?.id || "") }] },
    escalate: { title: "Escalate", confirmLabel: "Escalate", path: "escalate", body: "Marks the case urgent. Your reason stays internal." },
    resolve: { title: "Resolve", reason: false, confirmLabel: "Resolve", path: "resolve", fields: [{ key: "resolution", label: "Resolution (the requester sees this)", type: "textarea", required: true }] },
    close: { title: "Close", reason: false, confirmLabel: "Close case", path: "close", body: "The requester can no longer reply; they can open a new case." },
    reopen: { title: "Reopen", confirmLabel: "Reopen", path: "reopen" },
  };
  const s = specs[kind];
  const res = await runAction({ ...s, request: (v) => platformApi.post(`/support/cases/${c.id}/${s.path}`, v) });
  if (res) (await show(c.id), list.load());
}
</script>

<template>
  <div>
    <PageHeader eyebrow="Customers & vendors" title="Support & disputes" description="Cases opened from the marketplace and vendor workspace. Internal notes are never shown to the requester." />
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <input v-model="q" type="search" class="field max-w-xs" placeholder="Case Reference ID, subject or Account ID" aria-label="Search cases" />
      <select v-model="status" class="field w-auto" aria-label="Status"><option value="active">Open (all open states)</option><option value="">All</option><option v-for="s in ['OPEN', 'IN_PROGRESS', 'ESCALATED', 'RESOLVED', 'CLOSED']" :key="s" :value="s">{{ s.replace('_', ' ').toLowerCase() }}</option></select>
      <select v-model="category" class="field w-auto" aria-label="Category"><option value="">All categories</option><option v-for="(label, k) in list.extra.categories" :key="k" :value="k">{{ label }}</option></select>
      <label class="flex items-center gap-2 text-sm"><input v-model="mine" type="checkbox" /> Assigned to me</label>
    </div>
    <LoadState :loading="list.loading" :error="list.error" :empty="!list.items.length" empty-text="No cases." @retry="list.load()">
      <ul class="space-y-2">
        <li v-for="c in list.items" :key="c.id">
          <button class="w-full rounded-xl border border-line bg-card p-4 text-left hover:border-[#159B83]/60" @click="show(c.id)">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="font-medium">{{ c.subject }}</span>
              <span class="flex gap-1.5"><Badge v-if="c.priority === 'URGENT'" tone="bad">Urgent</Badge><Badge :value="c.status" /></span>
            </div>
            <p class="mt-1 text-xs text-muted">{{ c.reference }} · {{ list.extra.categories?.[c.category] || c.category }} · {{ c.opened_by?.name || "deleted account" }} ({{ c.opener_role.toLowerCase() }}<template v-if="c.opened_by?.user_ref"> · {{ c.opened_by.user_ref }}</template>) · updated {{ when(c.updated_at) }}<template v-if="c.assigned_to"> · {{ c.assigned_to.name }}</template></p>
          </button>
        </li>
      </ul>
      <Pager :page="list.page" :pages="list.pages" :total="list.total" @go="list.load" />
    </LoadState>

    <Drawer :open="!!open" :title="open ? `${open.reference} · ${open.subject}` : ''" @close="open = null">
      <template v-if="open">
        <div class="mb-4 flex flex-wrap gap-2"><Badge :value="open.status" /><Badge v-if="open.priority === 'URGENT'" tone="bad">Urgent</Badge></div>
        <Facts :rows="[['Reference ID', open.reference], ['Opened by', open.opened_by && `${open.opened_by.name} (${open.opened_by.role.toLowerCase()})`], ['Account ID', open.opened_by?.user_ref], ['Opened', when(open.created_at)], ['Order', open.order && `${open.order.code} · ${open.order.status.toLowerCase()}`], ['Shop', open.vendor?.shop_name], ['Assigned to', open.assigned_to?.name], ['Resolution', open.resolution]]" />
        <h3 class="mt-5 text-sm font-semibold">Conversation</h3>
        <ul class="mt-2 space-y-2 text-sm">
          <li v-for="m in open.messages" :key="m.id" class="rounded-lg p-3" :class="['CUSTOMER', 'VENDOR'].includes(m.author_role) ? 'bg-paper-2' : 'bg-[#159B83]/10'">
            <p class="whitespace-pre-line">{{ m.body }}</p>
            <p class="mt-1 text-xs text-muted">{{ m.author?.name || m.author_role }} · {{ when(m.created_at) }}</p>
          </li>
        </ul>
        <form v-if="canManage && open.status !== 'CLOSED'" class="mt-3" @submit.prevent="post('messages')">
          <label class="label" for="case-reply">Reply to the requester</label>
          <textarea id="case-reply" v-model="reply" class="field min-h-20" />
          <button class="btn btn-sm mt-2 bg-[#159B83] text-white" :disabled="busy || reply.trim().length < 2">Send reply</button>
        </form>
        <h3 class="mt-6 text-sm font-semibold">Internal notes</h3>
        <ul class="mt-2 space-y-2 text-sm">
          <li v-for="n in open.notes" :key="n.id" class="rounded-lg border border-dashed border-line-3 p-3"><p class="whitespace-pre-line">{{ n.body }}</p><p class="mt-1 text-xs text-muted">{{ n.author?.name }} · {{ when(n.created_at) }}</p></li>
          <li v-if="!open.notes.length" class="text-muted">None.</li>
        </ul>
        <form v-if="canManage" class="mt-3" @submit.prevent="post('notes')">
          <label class="label" for="case-note">Add an internal note</label>
          <textarea id="case-note" v-model="note" class="field min-h-16" />
          <button class="btn btn-sm btn-outline mt-2" :disabled="busy || note.trim().length < 2">Add note</button>
        </form>
        <HistorySection size="panel" title="History" :count="open.events.length">
          <ul class="mt-2 space-y-1 text-xs text-ink-2">
            <li v-for="e in open.events" :key="e.id">{{ when(e.created_at) }} · {{ e.action }} · {{ e.actor_label }}<template v-if="e.details?.to"> → {{ e.details.to.toLowerCase() }}</template></li>
          </ul>
        </HistorySection>
      </template>
      <template #actions>
        <template v-if="open && canManage">
          <!-- Case workflow steps: always named (no icon could say "escalate" safely). -->
          <ActionButton v-if="open.status !== 'CLOSED'" labelled :action="{ kind: 'assign', label: 'Assign', run: () => act('assign') }" />
          <ActionButton v-if="['OPEN', 'IN_PROGRESS'].includes(open.status)" labelled :action="{ kind: 'escalate', label: 'Escalate', run: () => act('escalate') }" />
          <button v-if="['OPEN', 'IN_PROGRESS', 'ESCALATED'].includes(open.status)" class="btn btn-sm bg-[#159B83] text-white [@media(pointer:coarse)]:min-h-11" @click="act('resolve')">Resolve</button>
          <ActionButton v-if="open.status === 'RESOLVED'" labelled :action="{ kind: 'close', label: 'Close case', run: () => act('close') }" />
          <ActionButton v-if="['RESOLVED', 'CLOSED'].includes(open.status)" labelled :action="{ kind: 'reopen', label: 'Reopen', run: () => act('reopen') }" />
        </template>
      </template>
    </Drawer>
  </div>
</template>
