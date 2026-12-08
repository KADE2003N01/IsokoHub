<script setup>
import { ref } from "vue";
import { useRouter, useRoute } from "vue-router";
import { useAuthStore } from "../../stores/auth.js";
import { errMsg, errCode } from "../../composables/useApi.js";
import { afterLoginPath } from "../../lib/authRedirect.js";
import AuthShell from "./AuthShell.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";
import GoogleButton from "../../components/auth/GoogleButton.vue";

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();
const email = ref(String(route.query.email || ""));
const password = ref("");
const error = ref("");
const busy = ref(false);
// Set by other pages, e.g. after a password reset elsewhere or an expired session.
const notice = ref(route.query.notice === "expired" ? "Your session has expired. Please log in again." : "");

async function submit() {
  error.value = "";
  busy.value = true;
  try {
    const { user } = await auth.login({ email: email.value, password: password.value });
    router.push(afterLoginPath(user, route.query.redirect));
  } catch (e) {
    if (errCode(e) === "EMAIL_NOT_VERIFIED") {
      // The server has just emailed a fresh code.
      router.push({ name: "verify-email", query: { email: email.value, redirect: route.query.redirect, sent: "1" } });
      return;
    }
    error.value = errMsg(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthShell
    image="https://images.unsplash.com/photo-1555939594-58d7cb561ad1?w=1400&q=72&auto=format&fit=crop"
    quote="I order the brochettes during my 10 o'clock and they're waiting for me at 11. Game changer during exams."
    who="Grace I., Computer Engineering, Year 3"
  >
    <h1 class="display text-[2.1rem] font-semibold">Welcome back</h1>
    <p class="mt-1 text-sm text-muted">Log in to order, or to run your shop.</p>

    <div class="mt-8">
      <GoogleButton :redirect="String(route.query.redirect || '')" />
    </div>

    <form class="space-y-4" @submit.prevent="submit">
      <AuthAlert v-if="notice" tone="info">{{ notice }}</AuthAlert>
      <div>
        <label class="label" for="email">Email</label>
        <input id="email" v-model="email" type="email" class="field" autocomplete="email" required />
      </div>
      <div>
        <div class="flex items-baseline justify-between">
          <label class="label" for="password">Password</label>
          <RouterLink :to="{ name: 'forgot-password', query: email ? { email } : {} }" class="link text-xs">Forgot password?</RouterLink>
        </div>
        <input id="password" v-model="password" type="password" class="field" autocomplete="current-password" required />
      </div>
      <AuthAlert v-if="error">{{ error }}</AuthAlert>
      <button class="btn btn-primary btn-lg w-full" :disabled="busy">{{ busy ? "Logging in…" : "Log in" }}</button>
    </form>

    <p class="mt-6 text-sm text-ink-2">New here? <RouterLink :to="{ name: 'register', query: route.query }" class="link">Create an account</RouterLink></p>

    <section class="mt-8 border-t border-line pt-5 text-xs leading-relaxed text-muted" aria-labelledby="disclaimer-title">
      <h2 id="disclaimer-title" class="eyebrow mb-2">Please note</h2>
      <ul class="space-y-1.5">
        <li><strong class="font-semibold text-ink-2">Academic prototype.</strong> Built by Group 5, Year 3 Computer Science, UR-CST, for an e-commerce course. It is not a commercial or official University of Rwanda service.</li>
        <li>
          <strong class="font-semibold text-ink-2">Photos.</strong> Food and venue photos come from
          <a href="https://unsplash.com" target="_blank" rel="noopener noreferrer" class="underline underline-offset-2 hover:text-ink">Unsplash</a>
          and are used under the
          <a href="https://unsplash.com/license" target="_blank" rel="noopener noreferrer" class="underline underline-offset-2 hover:text-ink">Unsplash License</a>.
          They illustrate dishes and are not photos of the listed vendors' food.
        </li>
        <li><strong class="font-semibold text-ink-2">Sample data.</strong> Shops, people, reviews and orders are fictional demo data. Any resemblance to real people is coincidental.</li>
        <li><strong class="font-semibold text-ink-2">No real payments.</strong> MTN MoMo and Airtel Money are simulated and no money is charged. Those names belong to their owners.</li>
        <li><strong class="font-semibold text-ink-2">Your account.</strong> Don't reuse a password you use elsewhere. We only store what's needed to process orders.</li>
      </ul>
    </section>
  </AuthShell>
</template>
