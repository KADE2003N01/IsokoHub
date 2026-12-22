<script setup>
// Renders the action dialog (reason + extra fields) and the step-up dialog for the whole
// Admin Portal. See lib/platformActions.js.
import OnOffSwitch from "../ui/OnOffSwitch.vue";
import { ref, watch, computed } from "vue";
import Modal from "../ui/Modal.vue";
import CodeInput from "../auth/CodeInput.vue";
import { actionState, stepUpState, withStepUp, platformError, PLATFORM_ACTION_DONE } from "../../lib/platformActions.js";
import { usePlatformStore } from "../../stores/platform.js";

const platform = usePlatformStore();
const values = ref({});
const error = ref("");
const busy = ref(false);
// An administrator who opts out of action 2FA also opts out of typing an audit reason each
// time. Keep the action confirmation and record an explicit audit marker. The Owner always
// retains the reason prompt.
const promptReason = computed(() => !!actionState.value?.reason && (platform.isOwner || platform.me?.actionTwoFactorRequired !== false));
// Routine actions (runAction({ reason: "optional" })) may be saved without a reason while the
// owner's setting "Written reason optional for routine actions" is ON. The server decides in the
// end: if the setting was just turned OFF, it answers REASON_REQUIRED and the box must be filled.
const reasonOptional = computed(() => actionState.value?.reason === "optional" && platform.me?.routineReasonOptional !== false);
// Long forms (e.g. a vacancy) get a wide, two-column dialog; short ones a comfortable single column.
const wide = computed(() => (actionState.value?.fields?.length || 0) > 4);

watch(actionState, (a) => {
  error.value = "";
  busy.value = false;
  // "readonly" fields are shown for context only: never part of the submitted values.
  values.value = Object.fromEntries((a?.fields || []).filter((f) => f.type !== "readonly").map((f) => [f.key, f.value ?? (f.type === "checkbox" || f.type === "switch" ? false : f.type === "multi" ? [] : "")]));
  if (a?.reason) values.value.reason = a.reasonValue ?? "";
});

// Actions that set `cancellable` (or `timeoutMs`) get an AbortSignal as request(values, { signal }).
// Their Cancel button stays usable while the request runs ("Stop waiting"), so a slow or hung
// request can never trap the dialog. The caller then receives null and should re-check the
// server, because the change may still have gone through.
let controller = null;
let timer = null;
function stopWaiting() {
  clearTimeout(timer);
  timer = null;
  controller?.abort();
  controller = null;
}
function cancel() {
  stopWaiting();
  const a = actionState.value;
  actionState.value = null;
  a?.resolve(null);
}

async function confirm() {
  const a = actionState.value;
  error.value = "";
  if (promptReason.value && !reasonOptional.value && String(values.value.reason || "").trim().length < 5) return (error.value = "Give a reason of at least 5 characters. It's recorded in the audit log.");
  for (const f of a.fields) {
    if (f.type === "readonly") continue;
    const v = values.value[f.key];
    if (f.required && (v === "" || v == null || (Array.isArray(v) && !v.length))) return (error.value = `${f.label} is required.`);
  }
  busy.value = true;
  const ctl = (controller = new AbortController());
  let timedOut = false;
  // The time limit covers each request, not the time spent typing a two-factor code in between.
  const attempt = (out) => {
    if (a.timeoutMs) timer = setTimeout(() => ((timedOut = true), ctl.abort()), a.timeoutMs);
    return Promise.resolve(a.request(out, { signal: ctl.signal })).finally(() => {
      clearTimeout(timer);
      timer = null;
    });
  };
  try {
    const out = { ...values.value };
    if (!a.reason) delete out.reason;
    else if (!promptReason.value) out.reason = "Reason omitted: administrator disabled sensitive-action prompts.";
    else if (reasonOptional.value && !String(out.reason || "").trim()) delete out.reason; // left empty: none recorded
    const res = await withStepUp(() => attempt(out));
    if (actionState.value !== a) return; // stopped meanwhile: the caller already got null
    actionState.value = null;
    a.resolve(res?.data ?? res ?? {});
    window.dispatchEvent(new Event(PLATFORM_ACTION_DONE));
  } catch (e) {
    if (actionState.value !== a) return;
    if (timedOut) error.value = "The server took too long to answer. Your change may or may not have been saved: press Cancel and check, then try again.";
    else if (!e?.cancelled && e?.code !== "ERR_CANCELED") error.value = platformError(e);
  } finally {
    if (controller === ctl) {
      clearTimeout(timer);
      timer = null;
      controller = null;
    }
    if (actionState.value === a) busy.value = false;
  }
}

// ── Step-up ──
const code = ref("");
const stepError = ref("");
const stepBusy = ref(false);
const hasKey = computed(() => (platform.me?.securityKeys || 0) > 0);
watch(stepUpState, () => {
  code.value = "";
  stepError.value = "";
});
function stepCancel() {
  const s = stepUpState.value;
  stepUpState.value = null;
  s?.resolve(false);
}
async function stepConfirm(useKey = false) {
  stepError.value = "";
  if (!useKey && code.value.length !== 6) return (stepError.value = "Enter the 6-digit code from your authenticator app.");
  stepBusy.value = true;
  try {
    const kind = stepUpState.value?.kind || null;
    if (useKey) await platform.stepUpWithSecurityKey(kind);
    else await platform.stepUp(code.value, kind);
    const s = stepUpState.value;
    stepUpState.value = null;
    s?.resolve(true);
  } catch (e) {
    code.value = "";
    stepError.value = e?.name === "NotAllowedError" ? "The security key prompt was cancelled." : platformError(e);
  } finally {
    stepBusy.value = false;
  }
}
</script>

<template>
  <Modal :open="!!actionState" :title="actionState?.title" :width="wide ? 'max-w-4xl' : 'max-w-2xl'" @close="cancel">
    <template v-if="actionState">
      <p v-if="actionState.body" class="whitespace-pre-line text-sm text-ink-2">{{ actionState.body }}</p>
      <div :class="wide ? 'grid gap-x-5 sm:grid-cols-2' : ''">
      <div v-for="f in actionState.fields" :key="f.key" class="mt-4" :class="wide && ['textarea', 'multi', 'checkbox', 'switch'].includes(f.type) && 'sm:col-span-2'">
        <label v-if="f.type === 'checkbox'" class="flex items-start gap-2 text-sm"><input v-model="values[f.key]" type="checkbox" class="mt-1" /> {{ f.label }}</label>
        <label v-else-if="f.type === 'switch'" class="flex cursor-pointer items-center justify-between gap-3 text-sm"><span>{{ f.label }}</span><OnOffSwitch v-model="values[f.key]" :aria-label="f.label" /></label>
        <template v-else>
          <label class="label" :for="`af-${f.key}`">{{ f.label }}</label>
          <textarea v-if="f.type === 'textarea'" :id="`af-${f.key}`" v-model="values[f.key]" class="field" :class="actionState.fields.length === 1 ? 'min-h-44' : 'min-h-28'" :placeholder="f.placeholder" />
          <select v-else-if="f.type === 'select'" :id="`af-${f.key}`" v-model="values[f.key]" class="field">
            <option value="" disabled>Choose…</option>
            <option v-for="o in f.options" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
          <div v-else-if="f.type === 'multi'" :id="`af-${f.key}`" class="grid gap-1.5 sm:grid-cols-2">
            <label v-for="o in f.options" :key="o.value" class="flex items-start gap-2 text-sm"><input v-model="values[f.key]" type="checkbox" :value="o.value" class="mt-1" /> {{ o.label }}</label>
          </div>
          <input v-else-if="f.type === 'readonly'" :id="`af-${f.key}`" :value="f.value || '—'" type="text" class="field bg-paper-2 text-ink-2 cursor-default" readonly aria-readonly="true" />
          <input v-else :id="`af-${f.key}`" v-model="values[f.key]" :type="f.type || 'text'" class="field" :placeholder="f.placeholder" />
          <p v-if="f.hint" class="hint">{{ f.hint }}</p>
        </template>
      </div>
      </div>
      <div v-if="promptReason" class="mt-4">
        <label class="label" for="af-reason">Reason <span class="font-normal text-muted">{{ reasonOptional ? "(optional, recorded in the audit log)" : "(recorded in the audit log)" }}</span></label>
        <textarea id="af-reason" v-model="values.reason" class="field min-h-20" :placeholder="reasonOptional ? 'Optional. You can leave this empty.' : 'Why are you doing this?'" />
      </div>
      <p v-if="error" class="mt-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">{{ error }}</p>
    </template>
    <template #footer>
      <button class="btn btn-ghost" :disabled="busy && !actionState?.cancellable && !actionState?.timeoutMs" @click="cancel">{{ busy ? "Stop waiting" : "Cancel" }}</button>
      <button class="btn" :class="actionState?.danger ? 'btn-danger' : 'bg-[#159B83] text-white hover:bg-[#12866f]'" :disabled="busy" @click="confirm">
        {{ busy ? "Working…" : actionState?.confirmLabel }}
      </button>
    </template>
  </Modal>

  <Modal :open="!!stepUpState" title="Confirm it's you" width="max-w-sm" @close="stepCancel">
    <template v-if="stepUpState?.kindLabel">
      <p class="text-sm font-semibold text-ink">{{ stepUpState.kindLabel }}</p>
      <p v-if="stepUpState.always" class="mt-1 text-sm text-ink-2">This action always asks for a fresh code. Enter the current code from your authenticator app.</p>
      <p v-else class="mt-1 text-sm text-ink-2">
        Enter the current code from your authenticator app. This kind of action then stays unlocked for {{ stepUpState.hours || 6 }} hours (until you lock it or sign out). Other kinds of action still ask.
      </p>
    </template>
    <p v-else class="text-sm text-ink-2">Enter the current code from your authenticator app to continue.</p>
    <form class="mt-4" @submit.prevent="stepConfirm(false)">
      <label class="sr-only" for="stepup-code">6-digit code</label>
      <CodeInput id="stepup-code" v-model="code" :disabled="stepBusy" @complete="stepConfirm(false)" />
      <p v-if="stepError" class="mt-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">{{ stepError }}</p>
      <button type="submit" class="btn mt-3 w-full bg-[#159B83] text-white hover:bg-[#12866f]" :disabled="stepBusy">{{ stepBusy ? "Checking…" : "Confirm" }}</button>
      <button v-if="hasKey" type="button" class="btn btn-outline mt-2 w-full" :disabled="stepBusy" @click="stepConfirm(true)">Use a security key instead</button>
    </form>
  </Modal>
</template>
