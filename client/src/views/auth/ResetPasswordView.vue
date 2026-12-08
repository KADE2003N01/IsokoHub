<script setup>
// Opened from the reset email: /reset-password?token=...
// The link is checked first, so an expired link is reported before anyone types a password.
import { ref, onMounted } from "vue";
import { useRouter, useRoute } from "vue-router";
import { useAuthStore } from "../../stores/auth.js";
import { errMsg } from "../../composables/useApi.js";
import { afterLoginPath } from "../../lib/authRedirect.js";
import AuthShell from "./AuthShell.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";

const PASSWORD_MIN = 8; // same rule as the server

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();
const token = String(route.query.token || "");

const state = ref("checking"); // checking | ready | invalid
const password = ref("");
const confirm = ref("");
const busy = ref(false);
const error = ref("");

onMounted(async () => {
  // Keep the secret out of the address bar (and browser history) once it's been read.
  router.replace({ query: {} });
  if (!token) return (state.value = "invalid");
  try {
    await auth.checkResetLink(token);
    state.value = "ready";
  } catch (e) {
    error.value = errMsg(e);
    state.value = "invalid";
  }
});

async function submit() {
  error.value = "";
  if (password.value !== confirm.value) {
    error.value = "The two passwords don't match.";
    return;
  }
  busy.value = true;
  try {
    const { user } = await auth.resetPassword(token, password.value);
    router.replace(afterLoginPath(user));
  } catch (e) {
    error.value = errMsg(e);
    if (e.response?.data?.code === "RESET_LINK_INVALID") state.value = "invalid";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthShell>
    <h1 class="display text-[2.1rem] font-semibold">Choose a new password</h1>

    <p v-if="state === 'checking'" class="mt-6 text-sm text-muted" role="status">Checking your link…</p>

    <div v-else-if="state === 'invalid'" class="mt-6 space-y-4">
      <AuthAlert>{{ error || "This reset link is invalid or has expired." }}</AuthAlert>
      <RouterLink :to="{ name: 'forgot-password' }" class="btn btn-primary btn-lg w-full">Send me a new link</RouterLink>
    </div>

    <form v-else class="mt-6 space-y-4" @submit.prevent="submit">
      <p class="text-sm text-muted">After this, you'll be signed in here and signed out everywhere else.</p>
      <div>
        <label class="label" for="n-pw">New password</label>
        <input id="n-pw" v-model="password" type="password" :minlength="PASSWORD_MIN" maxlength="72" class="field" autocomplete="new-password" required />
        <p class="hint">At least {{ PASSWORD_MIN }} characters.</p>
      </div>
      <div>
        <label class="label" for="n-pw2">Type it again</label>
        <input id="n-pw2" v-model="confirm" type="password" :minlength="PASSWORD_MIN" maxlength="72" class="field" autocomplete="new-password" required />
      </div>
      <AuthAlert v-if="error">{{ error }}</AuthAlert>
      <button class="btn btn-primary btn-lg w-full" :disabled="busy">{{ busy ? "Saving…" : "Save new password" }}</button>
    </form>
  </AuthShell>
</template>
