<script setup>
// Confirms the email with the 6-digit code. Reached after sign-up, after logging in
// with an unconfirmed email, or from the link in the email (?email=...&code=...).
import { ref, onMounted } from "vue";
import { useRouter, useRoute } from "vue-router";
import { useAuthStore } from "../../stores/auth.js";
import { errMsg, errCode } from "../../composables/useApi.js";
import { useCooldown } from "../../composables/useCooldown.js";
import { afterLoginPath } from "../../lib/authRedirect.js";
import { focusField } from "../../lib/authForm.js";
import AuthShell from "./AuthShell.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";
import CodeInput from "../../components/auth/CodeInput.vue";

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();
const redirect = String(route.query.redirect || "");

const email = ref(String(route.query.email || ""));
const code = ref(String(route.query.code || "").replace(/\D/g, "").slice(0, 6));
const busy = ref(false);
const error = ref("");
const errorCode = ref("");
const info = ref("");
const cooldown = useCooldown(60);

if (route.query.sent === "1") {
  info.value = `We've emailed a 6-digit code to ${email.value}. It can take a minute to arrive; check your spam folder too.`;
  cooldown.start();
} else if (route.query.sent === "existing") {
  info.value = `Enter the 6-digit code we already emailed to ${email.value}. If you can't find it, press “Send a new code”.`;
} else if (route.query.sent === "failed") {
  error.value = "Your account was created, but we couldn't send the confirmation email just now. Press “Send a new code” to try again.";
}

async function submit() {
  if (busy.value) return; // no double submissions
  if (code.value.length !== 6) {
    error.value = "Enter the 6-digit code from the email";
    return focusField("v-code");
  }
  error.value = "";
  errorCode.value = "";
  busy.value = true;
  try {
    const { user } = await auth.verifyEmail(email.value, code.value);
    router.replace(afterLoginPath(user, redirect));
  } catch (e) {
    error.value = errMsg(e);
    errorCode.value = errCode(e);
    // A wrong code stays (selected, so typing replaces it); an expired one is useless.
    if (errorCode.value === "CODE_EXPIRED") code.value = "";
    focusField("v-code", { select: true });
  } finally {
    busy.value = false;
  }
}

async function resend() {
  if (busy.value) return;
  error.value = "";
  info.value = "";
  busy.value = true;
  try {
    await auth.resendVerification(email.value);
    info.value = `If ${email.value} still needs confirming, a new code is on its way. Only the newest code works.`;
    cooldown.start();
    code.value = ""; // a new code makes the old one useless
    focusField("v-code");
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    busy.value = false;
  }
}

function onCodeComplete() {
  if (email.value && !busy.value) submit();
}

// Opened from the email link: the code is already filled in.
onMounted(() => {
  if (email.value && code.value.length === 6) submit();
  else focusField("v-code", { onPageLoad: true });
});
</script>

<template>
  <AuthShell>
    <h1 class="display text-[2.1rem] font-semibold">Confirm your email</h1>
    <p class="mt-1 text-sm text-muted">Enter the 6-digit code we emailed you. It works once, for a short time.</p>

    <form class="mt-8 space-y-4" novalidate @submit.prevent="submit">
      <AuthAlert v-if="info" tone="success">{{ info }}</AuthAlert>
      <div>
        <label class="label" for="v-email">Email</label>
        <input id="v-email" v-model="email" type="email" class="field" autocomplete="email" inputmode="email" placeholder="e.g. aline.uwase@example.com" required />
      </div>
      <div>
        <label class="label" for="v-code">Code</label>
        <CodeInput id="v-code" v-model="code" :disabled="busy" @complete="onCodeComplete" />
      </div>

      <AuthAlert v-if="error">
        {{ error }}
        <RouterLink v-if="errorCode === 'ALREADY_VERIFIED'" :to="{ name: 'login', query: { email, redirect } }" class="font-semibold hover:underline">Log in</RouterLink>
      </AuthAlert>

      <button class="btn btn-primary btn-lg w-full" :disabled="busy" :aria-busy="busy">
        {{ busy ? "Checking…" : "Confirm email" }}
      </button>
    </form>

    <div class="mt-6 flex flex-wrap items-center justify-between gap-2 text-sm text-ink-2">
      <span>Didn't get it?</span>
      <button type="button" class="link" :disabled="busy || cooldown.active.value || !email" @click="resend">
        {{ cooldown.active.value ? `Send a new code in ${cooldown.left.value}s` : "Send a new code" }}
      </button>
    </div>
    <p class="mt-4 text-sm text-ink-2"><RouterLink :to="{ name: 'login' }" class="link">Back to log in</RouterLink></p>
  </AuthShell>
</template>
