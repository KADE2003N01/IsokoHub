<script setup>
// Security & audit log.
//   Everyone: their own security keys / passkeys (added with fresh two-factor) and recovery codes.
//   Owner: platform security status, owner sign-in history, "end all my sessions", full audit log,
//          and the sign-in policy (whether Owner / Admin sign-in asks for the code; LoginPolicyPanel).
//   Admins with audit.view: the audit log of marketplace actions only (the server filters it).
import { ref, onMounted, computed, watch } from "vue";
import { startRegistration } from "@simplewebauthn/browser";
import platformApi from "../../../lib/platformApi.js";
import { runAction, platformError } from "../../../lib/platformActions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { when, stamp } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import Pager from "../../../components/platform/Pager.vue";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import RecoveryCodesPanel from "../../../components/platform/RecoveryCodesPanel.vue";
import LoginPolicyPanel from "./LoginPolicyPanel.vue";

const platform = usePlatformStore();
const toast = useToast();
const tabs = computed(() => [{ key: "mine", label: "My security" }, ...(platform.isOwner ? [{ key: "platform", label: "Platform security" }, { key: "signin", label: "Sign-in policy" }] : []), ...(platform.can("audit.view") ? [{ key: "audit", label: "Audit log" }] : [])]);
const tab = ref("mine");

// ── My keys ──
const keys = ref([]);
const supported = typeof window !== "undefined" && !!window.PublicKeyCredential;
async function loadKeys() {
  try {
    keys.value = (await platformApi.get("/auth/security-keys")).data.keys;
  } catch (e) {
    toast.error(platformError(e));
  }
}
const adding = ref(false);
async function addKey() {
  adding.value = true;
  const keyError = (e) => (e?.name === "NotAllowedError" || e?.name === "AbortError" ? "The key prompt was cancelled or timed out." : e?.name === "InvalidStateError" ? "This key is already registered." : null);
  try {
    const res = await runAction({
      title: "Add a security key or passkey",
      body: "After you continue, your browser asks you to touch the key or confirm the passkey.",
      reason: false,
      confirmLabel: "Continue",
      fields: [{ key: "name", label: "Name (for example “YubiKey” or “Laptop passkey”)", value: "Security key", required: true }],
      request: async ({ name }) => {
        try {
          const { options } = (await platformApi.post("/auth/security-keys/options")).data;
          const response = await startRegistration({ optionsJSON: options });
          return await platformApi.post("/auth/security-keys", { name, response });
        } catch (e) {
          const msg = keyError(e);
          if (msg) throw { response: { status: 400, data: { error: msg } } };
          throw e;
        }
      },
    });
    if (!res) return;
    toast.success("Security key added. You can now use it instead of the 6-digit code.");
    await Promise.all([loadKeys(), platform.loadMe()]);
  } finally {
    adding.value = false;
  }
}
async function removeKey(k) {
  const res = await runAction({ title: `Remove “${k.name}”`, body: "It can no longer be used to sign in. Your authenticator app and recovery codes keep working.", reason: false, danger: true, confirmLabel: "Remove key", request: () => platformApi.delete(`/auth/security-keys/${k.id}`) });
  if (res) (await loadKeys(), platform.loadMe());
}

async function setActionTwoFactor(required) {
  const res = await runAction({
    title: required ? "Require two-factor for sensitive actions" : "Stop repeated two-factor prompts",
    body: required
      ? "Sensitive actions will ask for a fresh authenticator code again. Sign-in follows the platform's sign-in policy either way."
      : "You won't be asked for a fresh code again when performing sensitive actions. Sign-in follows the platform's sign-in policy, and permissions, reasons and audit logging still apply.",
    reason: false,
    danger: !required,
    confirmLabel: required ? "Require codes" : "Stop repeated prompts",
    request: () => platformApi.patch("/me/security/action-2fa", { required }),
  });
  if (res) {
    platform.me = { ...platform.me, actionTwoFactorRequired: required };
    toast.success(res.message || "Security preference saved.");
  }
}

// ── Owner ──
const sec = ref(null);
const ownerStatus = ref(null);
async function loadPlatform() {
  try {
    const [a, b] = await Promise.all([platformApi.get("/owner/security"), platformApi.get("/owner/status")]);
    sec.value = a.data;
    ownerStatus.value = b.data;
  } catch (e) {
    toast.error(platformError(e));
  }
}
async function endOwnerSessions() {
  const res = await runAction({ title: "End all my sessions", body: "Every Admin Portal session of the owner ends, including this one. You'll sign in again.", danger: true, confirmLabel: "End all sessions", request: (v) => platformApi.post("/owner/sessions/end", v) });
  if (res) {
    platform.clear();
    window.location.assign("/admin/login?notice=signed-out");
  }
}

// ── Audit ──
const category = ref("");
const action = ref("");
const audit = usePlatformList("/audit", () => ({ category: category.value, action: action.value.trim(), pageSize: 50 }));
let t;
watch(action, () => (clearTimeout(t), (t = setTimeout(() => audit.load(1), 300))));
watch(category, () => audit.load(1));
watch(tab, (v) => (v === "platform" ? loadPlatform() : v === "audit" ? audit.load(1) : v === "signin" ? null : loadKeys()));
onMounted(loadKeys);
</script>

<template>
  <div>
    <PageHeader eyebrow="Security" title="Security & audit log" />
    <Tabs v-model="tab" :tabs="tabs" />

    <template v-if="tab === 'mine'">
      <section class="mb-5 rounded-xl border border-line bg-card p-5">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div class="max-w-2xl">
            <h2 class="font-semibold">Two-factor confirmation for sensitive actions</h2>
            <p class="mt-1 text-sm text-ink-2">{{ platform.me?.actionTwoFactorRequired === false ? "Repeated codes and the per-action reason field are off for your internal actions. The audit log records when a reason was omitted." : "Two-factor confirmation and an audit reason are enabled for sensitive internal actions; some action groups stay unlocked for the configured period." }} Whether signing in asks for the code is set by the platform's sign-in policy.</p>
          </div>
          <button class="btn btn-sm" :class="platform.me?.actionTwoFactorRequired === false ? 'btn-outline' : 'btn-danger'" @click="setActionTwoFactor(platform.me?.actionTwoFactorRequired === false)">{{ platform.me?.actionTwoFactorRequired === false ? "Require codes for actions" : "Stop repeated prompts" }}</button>
        </div>
      </section>
      <section class="rounded-xl border border-line bg-card p-5">
        <h2 class="font-semibold">Security keys & passkeys</h2>
        <p class="mt-1 text-sm text-ink-2">An additional way to confirm sign-ins and sensitive actions. Your authenticator app and recovery codes stay in place as before.</p>
        <p v-if="!supported" class="mt-3 text-sm text-[#8a5a12]">This browser doesn't support security keys.</p>
        <ul class="mt-4 divide-y divide-line text-sm">
          <li v-for="k in keys" :key="k.id" class="flex flex-wrap items-center justify-between gap-2 py-2.5">
            <span><strong>{{ k.name }}</strong> <span class="text-xs text-muted">added {{ when(k.createdAt) }}<template v-if="k.lastUsedAt"> · last used {{ when(k.lastUsedAt) }}</template></span></span>
            <span v-if="k.revokedAt"><Badge value="REVOKED">Removed {{ stamp(k.revokedAt) }}</Badge></span>
            <button v-else class="btn btn-sm btn-ghost text-danger" @click="removeKey(k)">Remove</button>
          </li>
          <li v-if="!keys.length" class="py-2.5 text-muted">No security keys yet.</li>
        </ul>
        <button v-if="supported" class="btn btn-sm mt-3 bg-[#159B83] text-white" :disabled="adding" @click="addKey">{{ adding ? "Waiting for the key…" : "Add a security key" }}</button>
      </section>
      <RecoveryCodesPanel class="mt-6" :left="platform.me?.recoveryCodesLeft ?? 0" :account="platform.me?.user?.email || ''" />
    </template>

    <template v-else-if="tab === 'platform'">
      <LoadState :empty="!sec" :loading="!sec">
        <div class="grid gap-4 md:grid-cols-3">
          <section class="rounded-xl border border-line bg-card p-4"><p class="text-xs font-semibold uppercase tracking-wide text-muted">Database</p><p class="mt-1 font-semibold" :class="sec.database.ok ? 'text-[#159B83]' : 'text-danger'">{{ sec.database.ok ? "All migrations applied" : "Problems found" }}</p><ul class="mt-1 text-xs text-danger"><li v-for="p in sec.database.problems" :key="p">{{ p }}</li></ul></section>
          <section class="rounded-xl border border-line bg-card p-4"><p class="text-xs font-semibold uppercase tracking-wide text-muted">Administrators</p><p class="mt-1 text-sm"><span v-for="(n, s) in sec.admins" :key="s" class="mr-2">{{ s.replace('_', ' ').toLowerCase() }}: <strong>{{ n }}</strong></span><span v-if="!Object.keys(sec.admins).length">None</span></p><p class="mt-1 text-xs" :class="sec.activeAdminsWithout2fa ? 'text-danger' : 'text-muted'">{{ sec.activeAdminsWithout2fa }} active without two-factor</p></section>
          <section class="rounded-xl border border-line bg-card p-4"><p class="text-xs font-semibold uppercase tracking-wide text-muted">Locked now</p><p class="mt-1 text-xl font-semibold">{{ sec.accountsLockedNow }}</p><p class="text-xs text-muted">accounts after too many wrong codes</p></section>
        </div>
        <section class="mt-4 rounded-xl border border-line bg-card p-4">
          <h2 class="font-semibold">Last 7 days</h2>
          <dl class="mt-2 grid gap-3 text-sm sm:grid-cols-3">
            <div><dt class="text-muted">Failed sign-ins</dt><dd class="text-lg font-semibold">{{ sec.last7Days.failedLogins }}</dd></div>
            <div><dt class="text-muted">Lock-outs</dt><dd class="text-lg font-semibold">{{ sec.last7Days.lockouts }}</dd></div>
            <div><dt class="text-muted">Refused shop sign-ins (platform accounts)</dt><dd class="text-lg font-semibold">{{ sec.last7Days.refusedShopLogins }}</dd></div>
            <div><dt class="text-muted">Owner recoveries</dt><dd class="text-lg font-semibold">{{ sec.last7Days.ownerRecoveries }}</dd></div>
            <div><dt class="text-muted">Administrator changes</dt><dd class="text-lg font-semibold">{{ sec.last7Days.adminChanges }}</dd></div>
            <div><dt class="text-muted">Two-factor resets</dt><dd class="text-lg font-semibold">{{ sec.last7Days.twoFactorResets }}</dd></div>
          </dl>
        </section>
        <section v-if="ownerStatus" class="mt-4 rounded-xl border border-line bg-card p-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="font-semibold">Owner sessions</h2>
            <button class="btn btn-sm btn-danger" @click="endOwnerSessions">End all my sessions</button>
          </div>
          <p class="mt-1 text-sm text-ink-2">Sessions last {{ ownerStatus.sessions.lengthHours }} hours. Recent sign-in activity:</p>
          <ul class="mt-2 space-y-1 text-sm">
            <li v-for="(s, i) in ownerStatus.sessions.recent" :key="i">{{ when(s.at) }} · {{ s.action.replace('platform.', '') }}<template v-if="s.method"> ({{ s.method }})</template> · <span class="num text-muted">{{ s.ip || "—" }}</span></li>
          </ul>
        </section>
      </LoadState>
    </template>

    <LoginPolicyPanel v-else-if="tab === 'signin' && platform.isOwner" />

    <template v-else>
      <p v-if="audit.extra.ownerView === false" class="mb-3 text-sm text-ink-2">You see marketplace actions (customers, businesses, reviews, support, categories). Platform security, administrator and owner records are visible to the owner only.</p>
      <div class="mb-4 flex flex-wrap gap-2">
        <select v-model="category" class="field w-auto" aria-label="Category"><option value="">All categories</option><option v-for="(label, k) in audit.extra.categories" :key="k" :value="k">{{ label }}</option></select>
        <input v-model="action" class="field max-w-xs" placeholder="Action starts with…" aria-label="Action filter" />
      </div>
      <LoadState :loading="audit.loading" :error="audit.error" :empty="!audit.items.length" empty-text="No records." @retry="audit.load()">
        <div class="overflow-x-auto rounded-xl border border-line bg-card">
          <table class="w-full min-w-[960px] text-left text-sm">
            <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted"><tr><th class="px-4 py-2.5">When</th><th class="px-4 py-2.5">Action</th><th class="px-4 py-2.5">By</th><th class="px-4 py-2.5">Role</th><th class="px-4 py-2.5">Target</th><th class="px-4 py-2.5">Target ID</th><th class="px-4 py-2.5">Reason</th></tr></thead>
            <tbody>
              <tr v-for="a in audit.items" :key="a.id" class="border-b border-line align-top last:border-0">
                <td class="whitespace-nowrap px-4 py-2.5 text-ink-2">{{ when(a.at) }}</td>
                <td class="px-4 py-2.5 font-medium">{{ a.action }}</td>
                <td class="px-4 py-2.5">{{ a.actorLabel || "—" }}</td>
                <td class="whitespace-nowrap px-4 py-2.5 text-ink-2">{{ a.actorRole || "—" }}</td>
                <td class="px-4 py-2.5 text-ink-2">{{ a.targetType || "—" }}</td>
                <td class="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-ink-2">{{ a.targetId ?? "—" }}</td>
                <td class="px-4 py-2.5 text-ink-2">{{ a.reason || "—" }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <Pager :page="audit.page" :pages="audit.pages" :total="audit.total" @go="audit.load" />
      </LoadState>
    </template>
  </div>
</template>
