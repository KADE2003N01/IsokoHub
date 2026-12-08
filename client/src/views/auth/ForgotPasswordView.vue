<script setup>
import { ref } from "vue";
import { useRoute } from "vue-router";
import { useAuthStore } from "../../stores/auth.js";
import { errMsg } from "../../composables/useApi.js";
import { useCooldown } from "../../composables/useCooldown.js";
import AuthShell from "./AuthShell.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";

const auth = useAuthStore();
const route = useRoute();
const email = ref(String(route.query.email || ""));
const busy = ref(false);
const error = ref("");
const sentMessage = ref("");
const cooldown = useCooldown(60);

async function submit() {
  error.value = "";
  busy.value = true;
  try {
    // The answer is the same whether or not the email has an account.
    const { message } = await auth.forgotPassword(email.value);
    sentMessage.value = message;
    cooldown.start();
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthShell>
    <h1 class="display text-[2.1rem] font-semibold">Forgot your password?</h1>
    <p class="mt-1 text-sm text-muted">Enter your account's email and we'll send you a link to choose a new one.</p>

    <form class="mt-8 space-y-4" @submit.prevent="submit">
      <AuthAlert v-if="sentMessage" tone="success">
        {{ sentMessage }} The link works once and expires soon. Check your spam folder if it doesn't arrive.
      </AuthAlert>
      <div>
        <label class="label" for="f-email">Email</label>
        <input id="f-email" v-model="email" type="email" class="field" autocomplete="email" required />
      </div>
      <AuthAlert v-if="error">{{ error }}</AuthAlert>
      <button class="btn btn-primary btn-lg w-full" :disabled="busy || cooldown.active.value">
        {{ busy ? "Sending…" : cooldown.active.value ? `Send again in ${cooldown.left.value}s` : sentMessage ? "Send again" : "Send reset link" }}
      </button>
    </form>

    <p class="mt-6 text-sm text-ink-2">Remembered it? <RouterLink :to="{ name: 'login', query: email ? { email } : {} }" class="link">Log in</RouterLink></p>
  </AuthShell>
</template>
