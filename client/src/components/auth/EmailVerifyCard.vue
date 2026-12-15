<script setup>
// "Confirm your email" from inside the account, for people who signed up while the
// platform owner had email confirmation switched off (Admin Portal -> Settings -> Sign-up).
// Hidden once the email is confirmed. A code is emailed only when the person presses
// "Send code"; the code box then appears. Nothing is ever sent automatically.
import { ref } from "vue";
import { useAuthStore } from "../../stores/auth.js";
import { errMsg } from "../../composables/useApi.js";
import { useCooldown } from "../../composables/useCooldown.js";
import { useToast } from "../../composables/useToast.js";
import CodeInput from "./CodeInput.vue";
import AuthAlert from "./AuthAlert.vue";

const auth = useAuthStore();
const toast = useToast();
const showCode = ref(false);
const code = ref("");
const busy = ref(false);
const error = ref("");
const info = ref("");
const cooldown = useCooldown(60);

async function sendCode() {
  if (busy.value || cooldown.active.value) return;
  error.value = "";
  busy.value = true;
  try {
    await auth.resendVerification(auth.user.email);
    info.value = `We've emailed a 6-digit code to ${auth.user.email}. Only the newest code works.`;
    showCode.value = true;
    code.value = "";
    cooldown.start();
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    busy.value = false;
  }
}

async function confirm() {
  if (busy.value) return;
  if (code.value.length !== 6) {
    error.value = "Enter the 6-digit code from the email";
    return;
  }
  error.value = "";
  busy.value = true;
  try {
    await auth.verifyEmail(auth.user.email, code.value); // refreshes the signed-in user
    toast.success("Email confirmed. Thank you!");
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section v-if="auth.user && auth.user.email_verified === false" class="card space-y-4 border-[#F4A340]/60 p-6" aria-labelledby="verify-h">
    <div>
      <h2 id="verify-h" class="display text-lg font-semibold">Confirm your email</h2>
      <p class="text-sm text-ink-2">
        <strong>{{ auth.user.email }}</strong> isn't confirmed yet. Confirming it makes sure you get order updates and can recover your account.
      </p>
    </div>

    <AuthAlert v-if="info" tone="success">{{ info }}</AuthAlert>

    <form v-if="showCode" class="space-y-3" novalidate @submit.prevent="confirm">
      <div>
        <label class="label" for="acct-verify-code">Code</label>
        <CodeInput id="acct-verify-code" v-model="code" :disabled="busy" @complete="confirm" />
      </div>
      <button class="btn btn-primary" :disabled="busy" :aria-busy="busy">{{ busy ? "Checking…" : "Confirm email" }}</button>
    </form>

    <AuthAlert v-if="error">{{ error }}</AuthAlert>

    <div class="flex flex-wrap items-center gap-3 text-sm">
      <button type="button" :class="showCode ? 'link' : 'btn btn-outline'" :disabled="busy || cooldown.active.value" @click="sendCode">
        {{ cooldown.active.value ? `Send a new code in ${cooldown.left.value}s` : showCode ? "Send a new code" : "Send code" }}
      </button>
      <button v-if="!showCode" type="button" class="link" @click="showCode = true">I already have a code</button>
    </div>
  </section>
</template>
