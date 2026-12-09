<script setup>
// "Recovery codes" on the portal overview: how many are left, and creating a new set.
// Creating new codes needs a current authenticator code (a recovery code isn't accepted);
// the server cancels every earlier code. New codes are shown once, then dropped from memory.
import { ref, nextTick, onBeforeUnmount } from "vue";
import CodeInput from "../auth/CodeInput.vue";
import AuthAlert from "../auth/AuthAlert.vue";
import RecoveryCodesList from "./RecoveryCodesList.vue";
import { usePlatformStore } from "../../stores/platform.js";

const props = defineProps({ left: { type: Number, required: true }, account: { type: String, default: "" } });
const platform = usePlatformStore();

const mode = ref("idle"); // idle | confirm | show
const code = ref("");
const error = ref("");
const busy = ref(false);
const codes = ref([]);
const saved = ref(false);

function start() {
  mode.value = "confirm";
  error.value = "";
  code.value = "";
  nextTick(() => document.getElementById("regen-code")?.focus());
}
function cancel() {
  mode.value = "idle";
  code.value = "";
  error.value = "";
}

function warnBeforeLeaving(e) {
  e.preventDefault();
  e.returnValue = "";
}

async function submit() {
  error.value = "";
  if (code.value.length !== 6) return (error.value = "Enter the 6-digit code from your authenticator app.");
  busy.value = true;
  try {
    const res = await platform.regenerateRecoveryCodes(code.value);
    codes.value = res.recoveryCodes;
    saved.value = false;
    mode.value = "show";
    window.addEventListener("beforeunload", warnBeforeLeaving);
  } catch (e) {
    code.value = "";
    error.value = !e?.response ? "Can't reach the server. Check your connection and try again." : e.response.data?.error || "Something went wrong. Please try again.";
    nextTick(() => document.getElementById("regen-code")?.focus());
  } finally {
    busy.value = false;
  }
}

function done() {
  window.removeEventListener("beforeunload", warnBeforeLeaving);
  codes.value = []; // shown once
  mode.value = "idle";
}
onBeforeUnmount(() => {
  window.removeEventListener("beforeunload", warnBeforeLeaving);
  codes.value = [];
});
</script>

<template>
  <section class="rounded-xl border border-line bg-card p-5" aria-labelledby="recovery-heading">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="recovery-heading" class="font-semibold">Recovery codes</h2>
        <p class="mt-1 text-sm text-ink-2">
          <strong class="font-semibold" :class="props.left <= 3 ? 'text-[#c27716]' : 'text-ink'">{{ props.left }} of 10 left.</strong>
          Each one lets you sign in once without your authenticator app.
        </p>
      </div>
      <button v-if="mode === 'idle'" type="button" class="btn btn-sm border border-line-2" @click="start">Create new codes</button>
    </div>

    <form v-if="mode === 'confirm'" class="mt-4 max-w-sm" novalidate @submit.prevent="submit">
      <p class="text-sm leading-relaxed text-ink-2">
        You'll get 10 new codes and <strong class="font-semibold text-ink">all your current codes will stop working</strong>. To confirm it's you, enter the current
        code from your authenticator app.
      </p>
      <label class="mt-3 block text-sm font-semibold" for="regen-code">6-digit code</label>
      <CodeInput id="regen-code" v-model="code" class="mt-1.5" :disabled="busy" @complete="submit" />
      <AuthAlert v-if="error" class="mt-3">{{ error }}</AuthAlert>
      <div class="mt-3 flex gap-2">
        <button type="submit" class="btn btn-lg flex-1 bg-[#159B83] font-semibold text-white hover:bg-[#12866f]" :disabled="busy" :aria-busy="busy">
          {{ busy ? "Verifying…" : "Create new codes" }}
        </button>
        <button type="button" class="btn btn-lg border border-line-2" :disabled="busy" @click="cancel">Cancel</button>
      </div>
    </form>

    <div v-else-if="mode === 'show'" class="mt-4 max-w-md">
      <p class="rounded-lg border border-[#159B83]/40 bg-[#159B83]/10 px-3 py-2 text-sm" role="status">
        <strong class="font-semibold">New recovery codes created.</strong> Your previous codes no longer work.
      </p>
      <RecoveryCodesList v-model:saved="saved" :codes="codes" :account="props.account" />
      <button type="button" class="btn btn-lg mt-4 w-full bg-[#159B83] font-semibold text-white hover:bg-[#12866f] disabled:opacity-50" :disabled="!saved" @click="done">
        Done
      </button>
    </div>
  </section>
</template>
