<script setup>
// Shows a set of recovery codes once, with copy / download and the "I have saved them"
// acknowledgement. Used after first two-factor setup and after creating new codes.
// `data-sensitive` marks what must never appear in screenshots or recordings.
import { ref } from "vue";
import { recoveryCodesText, copyText, downloadText } from "../../lib/recoveryCodes.js";

const props = defineProps({
  codes: { type: Array, required: true },
  account: { type: String, default: "" },
});
const saved = defineModel("saved", { type: Boolean, default: false });

const copied = ref(false);
const copyFailed = ref(false);
async function copy() {
  const ok = await copyText(recoveryCodesText(props.codes, props.account));
  copied.value = ok;
  copyFailed.value = !ok;
}
function download() {
  downloadText(recoveryCodesText(props.codes, props.account), "isokohub-admin-recovery-codes.txt");
}
</script>

<template>
  <div>
    <ul class="mt-2 space-y-1.5 text-sm text-ink-2">
      <li class="flex gap-2"><span class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#159B83]" aria-hidden="true" /><span>Each code works <strong class="font-semibold text-ink">only once</strong>. Use one when you can't use your authenticator app.</span></li>
      <li class="flex gap-2"><span class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#159B83]" aria-hidden="true" /><span>Keep them somewhere safe and <strong class="font-semibold text-ink">separate from your phone</strong>, such as a password manager or a printed copy kept securely.</span></li>
      <li class="flex gap-2"><span class="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#159B83]" aria-hidden="true" /><span>They are shown <strong class="font-semibold text-ink">only this one time</strong>. IsokoHub can't show them again.</span></li>
    </ul>

    <ul
      data-sensitive
      class="num mt-4 grid grid-cols-2 gap-x-3 gap-y-2 rounded-xl border border-line bg-paper-2 p-4 text-center text-[0.95rem] tracking-wider"
      aria-label="Recovery codes"
    >
      <li v-for="c in codes" :key="c" class="select-all">{{ c }}</li>
    </ul>

    <div class="mt-3 flex gap-2">
      <button type="button" class="btn btn-sm flex-1 border border-line-2" @click="copy">{{ copied ? "Copied" : "Copy codes" }}</button>
      <button type="button" class="btn btn-sm flex-1 border border-line-2" @click="download">Download .txt</button>
    </div>
    <p v-if="copyFailed" class="mt-2 text-xs text-danger" role="alert">Couldn't copy automatically. Select the codes and copy them, or download the file.</p>

    <label class="mt-5 flex cursor-pointer items-start gap-3 rounded-lg border border-line bg-card p-3 text-sm">
      <input v-model="saved" type="checkbox" class="mt-0.5 h-4 w-4 shrink-0 accent-[#159B83]" />
      <span>I have saved these recovery codes somewhere safe, separate from my phone.</span>
    </label>
  </div>
</template>
