<script setup>
// Security & audit log → Sign-in policy (OWNER ONLY). Whether Platform Owner and Platform Admin
// sign-in ask for the authenticator code (GET/PUT /platform/security/login-2fa, Stage 2 service).
//
//   - Two independent checkboxes (SecurityRequirementCheckbox: CHECKED = code required).
//     Ticking or unticking only changes this page's staged state; nothing is sent until "Save".
//   - Save opens one confirmation for every staged change: a reason always; turning a code OFF
//     also needs the owner's password and current authenticator code, a duration, and for "until
//     restored" the exact confirmation phrase. Turning it back ON needs only the reason.
//   - Status comes from the server's effective view (database clock): a timed exception that has
//     ended shows as ended even before the worker has recorded the restoration.
//   - The page reloads at the end of a timed exception, when the tab becomes visible again and
//     once a minute while an exception is active.
// The server checks everything (owner only, password, code, phrase, no extension, conflicts):
// this page only collects input. Passwords and codes are kept only while the dialog is open and
// are never logged or shown.
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import platformApi from "../../../lib/platformApi.js";
import { platformError } from "../../../lib/platformActions.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { useToast } from "../../../composables/useToast.js";
import { stamp } from "../../../lib/format.js";
import Badge from "../../../components/platform/Badge.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Modal from "../../../components/ui/Modal.vue";
import PasswordInput from "../../../components/auth/PasswordInput.vue";
import CodeInput from "../../../components/auth/CodeInput.vue";
import SecurityRequirementCheckbox from "../../../components/platform/SecurityRequirementCheckbox.vue";

const ROLES = [
  { key: "owner", label: "Require authenticator code for Platform Owner sign-in", who: "Platform Owner", description: "When checked, signing in as the Platform Owner needs the password and the current authenticator code (or a security key)." },
  { key: "admin", label: "Require authenticator code for Platform Admin sign-in", who: "Platform Admin", description: "When checked, every Platform Administrator signs in with the password and the current authenticator code (or a security key)." },
];
const DURATION_LABEL = { 15: "15 minutes", 30: "30 minutes", 60: "1 hour", 240: "4 hours", indefinite: "Until I restore it (no automatic end)" };

const platform = usePlatformStore();
const toast = useToast();

const status = ref(null);
const loading = ref(false);
const loadError = ref("");
const staged = reactive({ owner: { required: true, duration: 60 }, admin: { required: true, duration: 60 } });
const notice = ref(null); // { tone, text } shown above the form after a save, conflict or restoration

const saved = (key) => status.value?.policies?.[key]?.required ?? true;
const changes = computed(() => ROLES.filter((r) => status.value && staged[r.key].required !== saved(r.key)).map((r) => ({ ...r, required: staged[r.key].required, duration: staged[r.key].duration })));
const dirty = computed(() => changes.value.length > 0);
const relaxing = computed(() => changes.value.filter((c) => !c.required));
const indefinite = computed(() => relaxing.value.some((c) => c.duration === "indefinite"));
const endsMySession = computed(() => platform.me?.sessionAssurance === "password" && changes.value.some((c) => c.required && c.key === "owner"));

/** Applies a status from the server; staged values that weren't edited follow it. */
function applyStatus(next) {
  const before = status.value;
  status.value = next;
  for (const r of ROLES) {
    const was = before?.policies?.[r.key]?.required;
    const now = next.policies[r.key].required;
    if (before === null || staged[r.key].required === was) staged[r.key].required = now;
    if (was === false && now === true && before && !dirty.value) {
      notice.value = { tone: "good", text: `${r.who} sign-in asks for the authenticator code again: the temporary exception has ended.` };
    }
  }
  schedule();
}

async function load({ quiet = false } = {}) {
  if (!quiet) loading.value = true;
  try {
    applyStatus((await platformApi.get("/security/login-2fa")).data);
    loadError.value = "";
  } catch (e) {
    const code = e?.response?.data?.code;
    loadError.value = code === "PLATFORM_OWNER_ONLY" ? "Only the Platform Owner can view or change the sign-in policy." : platformError(e, "Couldn't load the sign-in policy.");
  } finally {
    loading.value = false;
  }
}

// ── Keeping the status current (automatic restoration) ──
let endTimer = null;
let minuteTimer = null;
function schedule() {
  clearTimeout(endTimer);
  clearInterval(minuteTimer);
  const p = status.value?.policies;
  if (!p) return;
  const ends = ROLES.map((r) => p[r.key]).filter((x) => !x.required && x.relaxedUntil).map((x) => new Date(x.relaxedUntil).getTime() - Date.now());
  if (ends.length) endTimer = setTimeout(() => load({ quiet: true }), Math.min(Math.max(Math.min(...ends), 0) + 1500, 2 ** 31 - 1));
  if (ROLES.some((r) => !p[r.key].required)) minuteTimer = setInterval(() => load({ quiet: true }), 60_000);
  // An ended exception the worker (every 30 s) hasn't recorded yet: look again shortly for its record.
  else if (ROLES.some((r) => p[r.key].endedUnrecorded)) endTimer = setTimeout(() => load({ quiet: true }), 35_000);
}
const onVisible = () => document.visibilityState === "visible" && status.value && load({ quiet: true });
onMounted(() => {
  load();
  document.addEventListener("visibilitychange", onVisible);
});
onBeforeUnmount(() => {
  clearTimeout(endTimer);
  clearInterval(minuteTimer);
  document.removeEventListener("visibilitychange", onVisible);
  wipe();
});

function cancel() {
  for (const r of ROLES) staged[r.key].required = saved(r.key);
  notice.value = null;
}

// ── Save (confirmation dialog) ──
const dialog = ref(false);
const saving = ref(false);
const form = reactive({ reason: "", password: "", code: "", confirmation: "" });
const formError = ref("");
const wipe = () => Object.assign(form, { password: "", code: "", confirmation: "" });

function openSave() {
  if (!dirty.value) return;
  formError.value = "";
  wipe();
  form.reason = "";
  dialog.value = true;
}
function closeSave() {
  if (saving.value) return;
  dialog.value = false;
  wipe();
}
const canSubmit = computed(() =>
  form.reason.trim().length >= 5
  && (!relaxing.value.length || (form.password && form.code.length === 6))
  && (!indefinite.value || form.confirmation.trim() === status.value?.options?.confirmationPhrase));

async function submit() {
  if (!canSubmit.value || saving.value) return;
  saving.value = true;
  formError.value = "";
  const body = { reason: form.reason.trim() };
  for (const c of changes.value) body[c.key] = c.required ? { required: true } : { required: false, duration: c.duration };
  if (relaxing.value.length) Object.assign(body, { password: form.password, code: form.code });
  if (indefinite.value) body.confirmation = form.confirmation.trim();
  try {
    const res = (await platformApi.put("/security/login-2fa", body)).data;
    dialog.value = false;
    wipe();
    if (res.yourSessionEnds) {
      // This session was signed in with the password only; the server ends it on the next request.
      platform.clear();
      window.location.assign("/admin/login?notice=expired");
      return;
    }
    applyStatus({ policies: res.policies, activeAdmins: res.activeAdmins, activeAdminsWithoutAuthenticator: res.activeAdminsWithoutAuthenticator, options: res.options });
    for (const r of ROLES) staged[r.key].required = res.policies[r.key].required;
    notice.value = { tone: "good", text: res.message };
    toast.success(res.changed?.length ? "Sign-in policy saved." : "Nothing changed.");
  } catch (e) {
    const d = e?.response?.data || {};
    const s = e?.response?.status;
    if (d.code === "PLATFORM_REAUTH_FAILED") {
      form.password = "";
      formError.value = d.error;
    } else if (d.code === "PLATFORM_CODE_INVALID") {
      form.code = "";
      formError.value = d.error;
    } else if (s === 409) {
      // Someone (or the expiry) changed a policy meanwhile: show the current state, keep nothing staged.
      dialog.value = false;
      wipe();
      await load({ quiet: true });
      cancel();
      notice.value = { tone: "warn", text: `${d.error || "The sign-in policy changed while you were editing."} The page now shows the current state; nothing was saved.` };
    } else if (s === 429) {
      form.code = "";
      formError.value = d.error || "Too many attempts. Please wait a few minutes and try again.";
    } else if (s === 403) {
      formError.value = d.error || "You don't have permission to change the sign-in policy.";
    } else {
      formError.value = platformError(e, "Couldn't save the sign-in policy. Nothing was changed.");
    }
  } finally {
    saving.value = false;
  }
}

// ── Display helpers ──
const viaLabel = (v) => ({ portal: "Admin Portal", terminal: "server terminal", system: "automatic" })[v] || v;
function stateOf(p) {
  if (!p.required) return p.indefinite ? { badge: "Not required · no end date", tone: "bad" } : { badge: "Temporarily not required", tone: "warn" };
  return { badge: "Required", tone: "good" };
}
</script>

<template>
  <section class="rounded-xl border border-line bg-card p-5" aria-labelledby="login-policy-title">
    <h2 id="login-policy-title" class="font-semibold">Authentication security</h2>
    <p class="mt-1 max-w-3xl text-sm text-ink-2">Choose whether signing in to the Admin Portal asks for the authenticator code. Sensitive actions always ask for a fresh code, and authenticators, recovery codes and security keys are never removed by these settings. Changes take effect only after you save and confirm.</p>

    <LoadState :loading="loading && !status" :error="loadError" :empty="!status" @retry="load()">
      <template v-if="status">
        <div v-if="notice" class="mt-4 rounded-lg px-4 py-3 text-sm" :class="notice.tone === 'good' ? 'bg-[#159B83]/10 text-[#0f7a67]' : 'bg-[#F4A340]/15 text-[#8a5a12]'" role="status">{{ notice.text }}</div>

        <form class="mt-4 space-y-3" @submit.prevent="openSave">
          <fieldset class="space-y-3">
            <legend class="sr-only">Sign-in requirements</legend>
            <SecurityRequirementCheckbox
              v-for="r in ROLES"
              :key="r.key"
              v-model="staged[r.key].required"
              :saved="status.policies[r.key].required"
              :label="r.label"
              :description="r.description"
              :disabled="saving"
            >
              <!-- Current state (from the server, database clock) -->
              <div class="mt-2 flex flex-wrap items-center gap-2" :data-testid="`policy-${r.key}-state`">
                <span class="text-xs text-muted">Now:</span>
                <Badge :tone="stateOf(status.policies[r.key]).tone">{{ stateOf(status.policies[r.key]).badge }}</Badge>
              </div>
              <template v-for="p in [status.policies[r.key]]" :key="r.key">
                <p v-if="!p.required && !p.indefinite" class="mt-1">Restores automatically on <strong>{{ stamp(p.relaxedUntil) }}</strong>.</p>
                <p v-else-if="!p.required" class="mt-1 text-danger">No automatic end: the code stays off until it is required again here or at the server terminal.</p>
                <p v-else-if="p.endedUnrecorded" class="mt-1">The temporary exception ended<template v-if="p.lastChange?.until"> on {{ stamp(p.lastChange.until) }}</template>; the code is required again. The restoration record is being written.</p>
                <p v-else-if="p.lastChange?.cause === 'expired'" class="mt-1">Restored automatically on {{ stamp(p.lastChange.at) }} when the temporary exception ended.</p>
                <p v-else-if="p.lastChange?.cause === 'restored'" class="mt-1">Required again since {{ stamp(p.lastChange.at) }}<template v-if="p.lastChange.by"> ({{ p.lastChange.by }}, {{ viaLabel(p.lastChange.via) }})</template>.</p>
                <p v-if="!p.required && p.lastChange" class="mt-1 text-xs text-muted">Turned off {{ stamp(p.lastChange.at) }}<template v-if="p.lastChange.by"> by {{ p.lastChange.by }}</template> ({{ viaLabel(p.lastChange.via) }}).</p>
                <p v-if="!p.required && p.lastChange?.reason" class="mt-1 text-xs"><span class="text-muted">Reason:</span> {{ p.lastChange.reason }}</p>
                <p v-if="p.noticePending" class="mt-1 text-xs text-muted">Email notices are still being delivered.</p>
              </template>

              <!-- Staging a relaxation: how long -->
              <div v-if="!staged[r.key].required && status.policies[r.key].required" class="mt-3 rounded-md bg-paper-2/60 p-3">
                <label :for="`duration-${r.key}`" class="block text-sm font-medium text-ink">For how long?</label>
                <select :id="`duration-${r.key}`" v-model="staged[r.key].duration" class="field mt-1 w-full sm:w-auto" :disabled="saving">
                  <option v-for="m in status.options.durationsMinutes" :key="m" :value="m">{{ DURATION_LABEL[m] || `${m} minutes` }}</option>
                  <option value="indefinite">{{ DURATION_LABEL.indefinite }}</option>
                </select>
                <p v-if="staged[r.key].duration === 'indefinite'" class="mt-2 text-sm text-danger">Warning: with no automatic end, anyone who learns the password can sign in until the code is required again. You'll be asked to type a confirmation phrase.</p>
                <p v-else class="mt-2 text-xs text-muted">The code is required again automatically at the end. A relaxation can't be extended later: it must end or be restored first.</p>
              </div>
              <p v-if="r.key === 'admin' && status.activeAdminsWithoutAuthenticator" class="mt-2 text-xs text-muted">{{ status.activeAdminsWithoutAuthenticator }} of {{ status.activeAdmins }} active administrators haven't set up an authenticator yet; they must set one up whatever this setting says.</p>
            </SecurityRequirementCheckbox>
          </fieldset>

          <div class="flex flex-col gap-2 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-end">
            <p v-if="dirty" class="order-1 text-sm text-[#8a5a12] sm:mr-auto" role="status">{{ changes.length === 1 ? "1 unsaved change" : `${changes.length} unsaved changes` }}</p>
            <button type="button" class="btn btn-outline order-3 sm:order-2" :disabled="!dirty || saving" @click="cancel">Cancel</button>
            <button type="submit" class="btn btn-primary order-2 sm:order-3" :disabled="!dirty || saving">Save security settings</button>
          </div>
        </form>
      </template>
    </LoadState>

    <Modal :open="dialog" title="Confirm sign-in policy change" @close="closeSave">
      <form id="login-policy-confirm" class="space-y-4" @submit.prevent="submit">
        <ul class="space-y-2 text-sm">
          <li v-for="c in changes" :key="c.key" class="rounded-md border border-line p-3">
            <template v-if="c.required"><strong>{{ c.who }}</strong> sign-in will ask for the authenticator code again. Sessions signed in with the password alone end on their next request.</template>
            <template v-else><strong>{{ c.who }}</strong> sign-in will <strong>not</strong> ask for the code <template v-if="c.duration === 'indefinite'"><strong>until it is restored by hand</strong></template><template v-else>for {{ DURATION_LABEL[c.duration] }}</template>. Anyone with the password can sign in. Sensitive actions still ask for a code.</template>
          </li>
        </ul>
        <p v-if="changes.some((c) => c.key === 'admin')" class="text-xs text-muted">The Owner and every active administrator are notified by email.</p>
        <p v-if="endsMySession" class="rounded-md bg-[#F4A340]/15 p-3 text-sm text-[#8a5a12]">You are signed in with your password only. Saving ends this session; sign in again with your authenticator code.</p>

        <div>
          <label for="lp-reason" class="block text-sm font-medium">Reason <span class="text-muted">(kept in the audit log<template v-if="relaxing.length"> and sent in the notices</template>)</span></label>
          <textarea id="lp-reason" v-model="form.reason" class="field mt-1 w-full" rows="2" maxlength="500" required minlength="5" autocomplete="off"></textarea>
          <p class="mt-1 text-xs text-muted">At least 5 characters.</p>
        </div>

        <template v-if="relaxing.length">
          <div>
            <label for="lp-password" class="block text-sm font-medium">Your password</label>
            <PasswordInput id="lp-password" v-model="form.password" class="mt-1" autocomplete="current-password" required />
          </div>
          <div>
            <label for="lp-code" class="block text-sm font-medium">Current authenticator code</label>
            <CodeInput id="lp-code" v-model="form.code" class="mt-1" :disabled="saving" />
          </div>
        </template>

        <div v-if="indefinite">
          <label for="lp-phrase" class="block text-sm font-medium">Type <span class="font-mono">{{ status?.options?.confirmationPhrase }}</span> to confirm</label>
          <input id="lp-phrase" v-model="form.confirmation" class="field mt-1 w-full font-mono" autocomplete="off" autocapitalize="characters" spellcheck="false" required />
        </div>

        <p v-if="formError" class="rounded-md bg-danger-soft p-3 text-sm text-danger" role="alert">{{ formError }}</p>
      </form>
      <template #footer>
        <button type="button" class="btn btn-outline" :disabled="saving" @click="closeSave">Cancel</button>
        <button type="submit" form="login-policy-confirm" class="btn" :class="relaxing.length ? 'btn-danger' : 'btn-primary'" :disabled="!canSubmit || saving">{{ saving ? "Saving…" : relaxing.length ? "Turn off the code requirement" : "Require the code" }}</button>
      </template>
    </Modal>
  </section>
</template>
