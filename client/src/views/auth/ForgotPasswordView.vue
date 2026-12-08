<script setup>
// Forgotten password in three steps on one page:
//   1. "email"     enter the account email; a 6-digit code is emailed
//   2. "code"      enter the code (resend after a cooldown)
//   3. "password"  choose the new password; then the user is signed in
// The code never leaves the server except in the email; step 2 returns a short-lived
// reset token that step 3 spends.
import { ref, computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../../stores/auth.js";
import { errMsg, errCode } from "../../composables/useApi.js";
import { useCooldown } from "../../composables/useCooldown.js";
import { afterLoginPath } from "../../lib/authRedirect.js";
import AuthShell from "./AuthShell.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";
import CodeInput from "../../components/auth/CodeInput.vue";

const PASSWORD_MIN = 8; // same rule as the server (server/src/utils/validation.js)

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const step = ref("email");
const email = ref(String(route.query.email || ""));
const code = ref("");
const resetToken = ref("");
const password = ref("");
const confirm = ref("");
const busy = ref(false);
const error = ref("");
const info = ref(route.query.expired ? "Reset links are no longer used. Enter your email to get a 6-digit code instead." : "");
const cooldown = useCooldown(60);

const passwordProblem = computed(() => {
  if (password.value && password.value.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (confirm.value && password.value !== confirm.value) return "The two passwords don't match.";
  return "";
});

/** Runs one request with shared busy/error handling; returns false if it failed. */
async function attempt(action) {
  if (busy.value) return false; // no double submissions
  error.value = "";
  busy.value = true;
  try {
    await action();
    return true;
  } catch (e) {
    error.value = errMsg(e);
    return errCode(e);
  } finally {
    busy.value = false;
  }
}

async function sendCode() {
  const ok = await attempt(async () => {
    // Same answer whether or not the email is registered.
    const { message } = await auth.forgotPassword(email.value);
    info.value = `${message} It can take a minute to arrive; check your spam folder too.`;
    code.value = "";
    cooldown.start();
  });
  if (ok === true) step.value = "code";
}

async function verifyCode() {
  if (code.value.length !== 6) return;
  const ok = await attempt(async () => {
    ({ resetToken: resetToken.value } = await auth.verifyResetCode(email.value, code.value));
  });
  if (ok === true) {
    info.value = "";
    step.value = "password";
  } else {
    code.value = "";
  }
}

async function savePassword() {
  if (passwordProblem.value || password.value !== confirm.value) {
    error.value = passwordProblem.value || "The two passwords don't match.";
    return;
  }
  let user = null;
  const ok = await attempt(async () => {
    ({ user } = await auth.resetPassword(resetToken.value, password.value));
  });
  if (ok === true) {
    router.replace(afterLoginPath(user));
  } else if (ok === "RESET_SESSION_EXPIRED") {
    // The 10-minute window closed (or the token was already used): start again.
    step.value = "email";
    resetToken.value = "";
  }
}

function changeEmail() {
  step.value = "email";
  error.value = "";
  info.value = "";
}
</script>

<template>
  <AuthShell>
    <!-- Step indicator -->
    <ol class="mb-6 flex gap-2 text-xs font-medium text-muted" aria-label="Progress">
      <li v-for="(label, key) in { email: '1. Email', code: '2. Code', password: '3. New password' }" :key="key"
        class="flex-1 border-t-2 pt-2" :class="step === key ? 'border-ink text-ink' : 'border-line'" :aria-current="step === key ? 'step' : undefined">
        {{ label }}
      </li>
    </ol>

    <!-- 1. Email -->
    <template v-if="step === 'email'">
      <h1 class="display text-[2.1rem] font-semibold">Forgot your password?</h1>
      <p class="mt-1 text-sm text-muted">Enter your account's email and we'll send you a 6-digit code.</p>
      <form class="mt-8 space-y-4" @submit.prevent="sendCode">
        <AuthAlert v-if="info" tone="info">{{ info }}</AuthAlert>
        <div>
          <label class="label" for="f-email">Email</label>
          <input id="f-email" v-model="email" type="email" class="field" autocomplete="email" required />
        </div>
        <AuthAlert v-if="error">{{ error }}</AuthAlert>
        <button class="btn btn-primary btn-lg w-full" :disabled="busy">{{ busy ? "Sending…" : "Send code" }}</button>
      </form>
    </template>

    <!-- 2. Code -->
    <template v-else-if="step === 'code'">
      <h1 class="display text-[2.1rem] font-semibold">Enter your code</h1>
      <p class="mt-1 text-sm text-muted">
        Sent to <strong class="text-ink-2">{{ email }}</strong>.
        <button type="button" class="link" :disabled="busy" @click="changeEmail">Change</button>
      </p>
      <form class="mt-8 space-y-4" @submit.prevent="verifyCode">
        <AuthAlert v-if="info" tone="success">{{ info }}</AuthAlert>
        <div>
          <label class="label" for="f-code">6-digit code</label>
          <CodeInput id="f-code" v-model="code" :disabled="busy" @complete="verifyCode" />
          <p class="hint">The code expires after a few minutes and allows 5 tries. Only the newest code works.</p>
        </div>
        <AuthAlert v-if="error">{{ error }}</AuthAlert>
        <button class="btn btn-primary btn-lg w-full" :disabled="busy || code.length !== 6">{{ busy ? "Checking…" : "Verify code" }}</button>
      </form>
      <div class="mt-6 flex flex-wrap items-center justify-between gap-2 text-sm text-ink-2">
        <span>Didn't get it?</span>
        <button type="button" class="link" :disabled="busy || cooldown.active.value" @click="sendCode">
          {{ cooldown.active.value ? `Send a new code in ${cooldown.left.value}s` : "Send a new code" }}
        </button>
      </div>
    </template>

    <!-- 3. New password -->
    <template v-else>
      <h1 class="display text-[2.1rem] font-semibold">Choose a new password</h1>
      <p class="mt-1 text-sm text-muted">After this you'll be signed in here and signed out everywhere else.</p>
      <form class="mt-8 space-y-4" @submit.prevent="savePassword">
        <div>
          <label class="label" for="n-pw">New password</label>
          <input id="n-pw" v-model="password" type="password" :minlength="PASSWORD_MIN" maxlength="72" class="field" autocomplete="new-password" required />
          <p class="hint">At least {{ PASSWORD_MIN }} characters.</p>
        </div>
        <div>
          <label class="label" for="n-pw2">Confirm new password</label>
          <input id="n-pw2" v-model="confirm" type="password" :minlength="PASSWORD_MIN" maxlength="72" class="field" autocomplete="new-password" required />
        </div>
        <AuthAlert v-if="error || passwordProblem">{{ error || passwordProblem }}</AuthAlert>
        <button class="btn btn-primary btn-lg w-full" :disabled="busy || !!passwordProblem">{{ busy ? "Saving…" : "Save new password" }}</button>
      </form>
    </template>

    <p class="mt-6 text-sm text-ink-2">Remembered it? <RouterLink :to="{ name: 'login', query: email ? { email } : {} }" class="link">Log in</RouterLink></p>
  </AuthShell>
</template>
