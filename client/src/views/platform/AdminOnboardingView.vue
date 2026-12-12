<script setup>
// /admin/onboarding?token=… — the link a newly appointed administrator receives at their
// platform email. Shows who it's for, sets the password, then sends them to /admin/login to
// set up two-factor and save recovery codes. Their access starts only when the owner activates it.
import { stamp } from "../../lib/format.js";
import { ref, onMounted } from "vue";
import { useRoute } from "vue-router";
import Logo from "../../components/ui/Logo.vue";
import PasswordInput from "../../components/auth/PasswordInput.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";
import platformApi from "../../lib/platformApi.js";
import { platformError } from "../../lib/platformActions.js";

const route = useRoute();
const token = String(route.query.token || "");
const info = ref(null);
const error = ref("");
const password = ref("");
const confirm = ref("");
const busy = ref(false);
const done = ref(false);

onMounted(async () => {
  // Keep the link out of the address bar history and referrers once read.
  if (token) window.history.replaceState(null, "", "/admin/onboarding");
  if (!token) return (error.value = "This page needs the onboarding link from your email.");
  try {
    info.value = (await platformApi.post("/onboarding/inspect", { token })).data;
  } catch (e) {
    error.value = platformError(e);
  }
});

async function submit() {
  error.value = "";
  if (password.value.length < 8) return (error.value = "Use at least 8 characters.");
  if (password.value !== confirm.value) return (error.value = "The two passwords don't match.");
  busy.value = true;
  try {
    await platformApi.post("/onboarding/accept", { token, password: password.value });
    password.value = confirm.value = "";
    done.value = true;
  } catch (e) {
    error.value = platformError(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center bg-[#193B50] px-4 py-10">
    <div class="w-full max-w-md rounded-2xl bg-card p-6 shadow-2xl sm:p-8">
      <Logo />
      <p class="eyebrow mt-6">IsokoHub Admin Portal</p>
      <h1 class="display mt-1 text-2xl font-semibold">Administrator onboarding</h1>

      <template v-if="done">
        <AuthAlert tone="info" class="mt-4">Password set. Next: sign in<template v-if="info?.signInWith === 'accountId'"> with your Account ID <strong class="font-mono">{{ info.accountId }}</strong></template> to set up two-factor sign-in and save your recovery codes.</AuthAlert>
        <RouterLink to="/admin/login" class="btn btn-lg mt-4 w-full bg-[#159B83] text-white">Continue to sign-in</RouterLink>
        <p class="mt-3 text-xs text-muted">After that, the platform owner activates your access. You can't use the portal before then.</p>
      </template>

      <template v-else-if="info">
        <p class="mt-2 text-sm text-ink-2">
          Welcome, <strong>{{ info.name }}</strong>. This sets up your dedicated platform account
          <strong>{{ info.email || `Account ID ${info.accountId}` }}</strong> (separate from any marketplace account you have).
        </p>
        <p v-if="info.signInWith === 'accountId'" class="mt-2 rounded-lg bg-paper-2 p-3 text-sm text-ink">
          You'll sign in to the Admin Portal with your Account ID <strong class="font-mono">{{ info.accountId }}</strong>, not an email address. Keep it somewhere safe.
        </p>
        <p v-if="info.responsibilities.length" class="mt-2 text-sm text-ink-2">Responsibilities: {{ info.responsibilities.join(", ") }}.</p>
        <p class="mt-1 text-xs text-muted">Link valid until {{ stamp(info.expiresAt) }}.</p>
        <form class="mt-5 space-y-4" novalidate @submit.prevent="submit">
          <div>
            <label class="label" for="ob-password">Choose a password</label>
            <PasswordInput id="ob-password" v-model="password" autocomplete="new-password" />
          </div>
          <div>
            <label class="label" for="ob-confirm">Type it again</label>
            <PasswordInput id="ob-confirm" v-model="confirm" autocomplete="new-password" />
          </div>
          <AuthAlert v-if="error">{{ error }}</AuthAlert>
          <button type="submit" class="btn btn-lg w-full bg-[#159B83] font-semibold text-white" :disabled="busy">{{ busy ? "Saving…" : "Set password" }}</button>
        </form>
      </template>

      <template v-else>
        <AuthAlert v-if="error" class="mt-4">{{ error }}</AuthAlert>
        <p v-else class="mt-4 text-sm text-muted">Checking your link…</p>
      </template>
    </div>
  </div>
</template>
