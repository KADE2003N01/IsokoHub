<script setup>
// DESIGN PREVIEW ONLY: Team (plan 4.10) and the invite drawer. Owner only.
import { ref, computed, reactive } from "vue";
import { UserPlus, Users, Mail, ShieldOff, Trash2, Send, X } from "lucide-vue-next";
import { biz, isOwner, done } from "../store.js";
import { PERMISSIONS, PRESETS } from "../data.js";
import { staffStatus } from "../ui/status.js";
import { confirmDialog } from "../../composables/useConfirm.js";
import PvTag from "../ui/PvTag.vue";
import PvDrawer from "../ui/PvDrawer.vue";
import PvState from "../ui/PvState.vue";

const show = ref("current");
const list = computed(() => biz.value.team.filter((m) => (show.value === "current" ? m.status !== "removed" : true)));
const label = (k) => PERMISSIONS.find((p) => p.key === k)?.label;

async function suspend(m) {
  if (await confirmDialog({ title: `Suspend ${m.name}?`, body: "They lose access to this workspace straight away. You can restore them later.", confirmLabel: "Suspend", danger: true })) {
    m.status = "suspended";
    done(`${m.name} suspended`);
  }
}
async function remove(m) {
  if (await confirmDialog({ title: `Remove ${m.name} from the team?`, body: "They lose access straight away. Their past actions stay in the activity history.", confirmLabel: "Remove", danger: true })) {
    m.status = "removed";
    done(`${m.name} removed`);
  }
}

const inviting = ref(false);
const invite = reactive({ email: "", title: "", preset: "Cashier", perms: [...PRESETS.Cashier] });
function pick(p) {
  invite.preset = p;
  invite.perms = [...PRESETS[p]];
}
</script>

<template>
  <div v-if="!isOwner" class="rounded-2xl border border-line bg-card p-6 text-center">
    <Users class="mx-auto h-8 w-8 text-[#193B50]" aria-hidden="true" />
    <p class="mt-2 font-bold">Only the shop owner manages the team.</p>
  </div>
  <template v-else>
    <Teleport to="#pv-actions" defer>
      <button class="btn btn-primary" @click="inviting = true"><UserPlus class="h-4 w-4" /> Invite member</button>
    </Teleport>

    <PvState empty-title="Work with your team" empty-text="Invite people by email and choose exactly what each one can do. You stay the only owner." :empty-icon="Users">
      <template #empty-actions><button class="btn btn-primary" @click="inviting = true"><UserPlus class="h-4 w-4" /> Invite member</button></template>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-sm text-ink-2"><strong class="num">{{ biz.team.filter((m) => m.status === "active").length }}</strong> active · <strong class="num">{{ biz.team.filter((m) => m.status === "invited").length }}</strong> invited</p>
        <label class="inline-flex items-center gap-2 text-sm text-muted">Show <select v-model="show" class="field !w-auto"><option value="current">Active and invited</option><option value="all">Everyone, including removed</option></select></label>
      </div>
      <ul class="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
        <li v-for="m in list" :key="m.id" class="min-w-0 rounded-2xl border border-line bg-card p-4" :class="m.status === 'removed' && 'opacity-70'">
          <div class="flex items-start gap-3">
            <span class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#E4EDF3] font-bold text-[#193B50]">{{ m.status === "invited" ? "@" : m.name.split(" ").map((w) => w[0]).join("") }}</span>
            <div class="min-w-0 flex-1">
              <p class="truncate font-bold">{{ m.name }}</p>
              <p class="truncate text-sm text-muted">{{ m.title }}<template v-if="m.status !== 'invited'"> · {{ m.email }}</template></p>
              <p class="mt-1.5"><PvTag :tone="staffStatus(m)[1]">{{ staffStatus(m)[0] }}</PvTag></p>
            </div>
          </div>
          <p v-if="m.perms.length" class="mt-3 flex flex-wrap gap-1.5"><span v-for="p in m.perms" :key="p" class="rounded-md bg-paper-2 px-2 py-0.5 text-xs font-semibold text-ink-2">{{ label(p) }}</span></p>
          <div v-if="m.status !== 'removed'" class="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
            <template v-if="m.status === 'invited'">
              <button class="btn btn-outline btn-sm" @click="done('Invitation re-sent')"><Send class="h-4 w-4" /> Re-send invitation</button>
              <button class="btn btn-ghost btn-sm text-danger" @click="m.status = 'removed'; done('Invitation revoked')"><X class="h-4 w-4" /> Revoke</button>
            </template>
            <template v-else>
              <button class="btn btn-outline btn-sm" @click="inviting = true">Permissions</button>
              <button v-if="m.status === 'active'" class="btn btn-ghost btn-sm" @click="suspend(m)"><ShieldOff class="h-4 w-4" /> Suspend</button>
              <button v-else class="btn btn-ghost btn-sm" @click="m.status = 'active'; done('Restored')">Restore</button>
              <button class="btn btn-ghost btn-sm text-danger" @click="remove(m)"><Trash2 class="h-4 w-4" /> Remove</button>
            </template>
          </div>
        </li>
      </ul>
    </PvState>

    <PvDrawer :open="inviting" title="Invite a team member" subtitle="They'll get an email to join this business." @close="inviting = false">
      <label class="label" for="t-email">Email</label>
      <div class="relative"><Mail class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden="true" /><input id="t-email" v-model="invite.email" type="email" class="field !pl-9" placeholder="name@example.com" /></div>
      <label class="label mt-4" for="t-title">Job title (shown to the team)</label>
      <input id="t-title" v-model="invite.title" class="field" placeholder="e.g. Cashier" />
      <fieldset class="mt-5">
        <legend class="label">Start from a preset</legend>
        <div class="flex flex-wrap gap-2"><button v-for="p in Object.keys(PRESETS)" :key="p" type="button" class="chip" :class="invite.preset === p && 'chip-on'" :aria-pressed="invite.preset === p" @click="pick(p)">{{ p }}</button></div>
      </fieldset>
      <fieldset class="mt-5">
        <legend class="label">What they can do</legend>
        <ul class="space-y-2">
          <li v-for="p in PERMISSIONS" :key="p.key">
            <label class="flex cursor-pointer gap-3 rounded-xl border p-3" :class="invite.perms.includes(p.key) ? 'border-[#159B83] bg-[#DDF3EE]/40' : 'border-line'">
              <input v-model="invite.perms" type="checkbox" :value="p.key" class="mt-1 h-4 w-4 accent-[#159B83]" @change="invite.preset = 'Custom'" />
              <span><strong class="text-sm">{{ p.label }}</strong><br /><span class="text-sm text-ink-2">{{ p.opens }}</span></span>
            </label>
          </li>
        </ul>
        <p class="hint mt-2">Team and owner settings, deleting the business and changing the owner always stay with you.</p>
      </fieldset>
      <template #footer>
        <button class="btn btn-ghost" @click="inviting = false">Cancel</button>
        <button class="btn btn-primary" :disabled="!invite.email || !invite.perms.length" @click="inviting = false; done('Invitation sent')"><Send class="h-4 w-4" /> Send invitation</button>
      </template>
    </PvDrawer>
  </template>
</template>
