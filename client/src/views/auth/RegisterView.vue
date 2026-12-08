<script setup>
import { ref } from "vue";
import { useRouter, useRoute } from "vue-router";
import { useAuthStore } from "../../stores/auth.js";
import { errMsg, errCode } from "../../composables/useApi.js";
import AuthShell from "./AuthShell.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";
import GoogleButton from "../../components/auth/GoogleButton.vue";

const PASSWORD_MIN = 8; // same rule as the server (server/src/utils/validation.js)

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();

const role = ref(route.query.as === "vendor" ? "VENDOR" : "STUDENT");
const form = ref({ name: "", email: "", phone: "", password: "" });
const error = ref("");
const emailTaken = ref(false);
const busy = ref(false);

async function submit() {
  error.value = "";
  emailTaken.value = false;
  busy.value = true;
  try {
    const result = await auth.register({ ...form.value, phone: form.value.phone || undefined, role: role.value });
    // Vendors continue to shop setup after confirming their email.
    const redirect = role.value === "VENDOR" ? "/vendor/setup" : route.query.redirect;
    router.push({
      name: "verify-email",
      query: { email: result.email, redirect, sent: result.emailVia ? "1" : "failed" },
    });
  } catch (e) {
    emailTaken.value = errCode(e) === "EMAIL_TAKEN";
    error.value = errMsg(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthShell
    :image="role === 'VENDOR' ? 'https://images.unsplash.com/photo-1517433670267-08bbd4be890f?w=1400&q=72&auto=format&fit=crop' : 'https://images.unsplash.com/photo-1601050690597-df0568f70950?w=1400&q=72&auto=format&fit=crop'"
    :quote="role === 'VENDOR' ? 'Half my lunch orders come in before 11 now. I cook to the list instead of guessing.' : 'Cheaper than I expected, and I stopped missing the start of afternoon labs.'"
    :who="role === 'VENDOR' ? 'Diane U., Sweet Tooth Bakery' : 'Kevin N., Civil Engineering, Year 2'"
  >
    <h1 class="display text-[2.1rem] font-semibold">Create your account</h1>

    <div class="mt-6 grid grid-cols-2 rounded-lg border border-line-2 p-1 text-sm" role="radiogroup">
      <button type="button" class="rounded-md py-2 font-semibold transition" :class="role === 'STUDENT' ? 'bg-ink text-paper' : 'text-ink-2'" @click="role = 'STUDENT'">I'm ordering food</button>
      <button type="button" class="rounded-md py-2 font-semibold transition" :class="role === 'VENDOR' ? 'bg-ink text-paper' : 'text-ink-2'" @click="role = 'VENDOR'">I run a food stall</button>
    </div>

    <div class="mt-6">
      <GoogleButton
        :role="role"
        :redirect="role === 'VENDOR' ? '/vendor/setup' : String(route.query.redirect || '')"
        :label="role === 'VENDOR' ? 'Sign up with Google' : 'Continue with Google'"
      />
    </div>

    <form class="space-y-4" @submit.prevent="submit">
      <div>
        <label class="label" for="r-name">{{ role === "VENDOR" ? "Your name (owner)" : "Full name" }}</label>
        <input id="r-name" v-model="form.name" class="field" autocomplete="name" required />
      </div>
      <div>
        <label class="label" for="r-email">Email</label>
        <input id="r-email" v-model="form.email" type="email" class="field" autocomplete="email" required />
      </div>
      <div>
        <label class="label" for="r-phone">Mobile number <span class="font-normal text-muted">(optional, used for MoMo and if the vendor needs to reach you)</span></label>
        <input id="r-phone" v-model="form.phone" class="field num" inputmode="tel" placeholder="0788123456" />
      </div>
      <div>
        <label class="label" for="r-pw">Password</label>
        <input id="r-pw" v-model="form.password" type="password" :minlength="PASSWORD_MIN" maxlength="72" class="field" autocomplete="new-password" required />
        <p class="hint">At least {{ PASSWORD_MIN }} characters. We'll email you a code to confirm your address.</p>
      </div>
      <p class="rounded-md bg-paper-2 px-3 py-2.5 text-xs leading-relaxed text-ink-2">
        We only collect what's needed to process orders. Vendors see your name and number only while an order is in progress, and reviews show your first name and initial.
      </p>
      <AuthAlert v-if="error">
        {{ error }}
        <template v-if="emailTaken">
          <RouterLink :to="{ name: 'login', query: { ...route.query, email: form.email } }" class="font-semibold underline">Log in</RouterLink>
          or
          <RouterLink :to="{ name: 'forgot-password', query: { email: form.email } }" class="font-semibold underline">reset your password</RouterLink>.
        </template>
      </AuthAlert>
      <button class="btn btn-primary btn-lg w-full" :disabled="busy">
        {{ busy ? "Creating account…" : "Create account" }}
      </button>
    </form>
    <p class="mt-6 text-sm text-ink-2">Already have an account? <RouterLink :to="{ name: 'login', query: route.query }" class="link">Log in</RouterLink></p>
  </AuthShell>
</template>
