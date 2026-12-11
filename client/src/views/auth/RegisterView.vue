<script setup>
import { ref, onMounted } from "vue";
import { useRouter, useRoute } from "vue-router";
import { useAuthStore } from "../../stores/auth.js";
import { errMsg, errCode } from "../../composables/useApi.js";
import { PASSWORD_MIN, emailProblem, newPasswordProblem, focusField } from "../../lib/authForm.js";
import AuthShell from "./AuthShell.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";
import GoogleButton from "../../components/auth/GoogleButton.vue";
import PasswordInput from "../../components/auth/PasswordInput.vue";
// Site images "auth.register.sell" / "auth.register.shop" (built-in: the owner's own photos;
// replaceable in the Admin Portal → Marketplace → Site images).
import { siteImage } from "../../lib/siteImages.js";

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();

const isCandidateSignup = route.name === "candidate-register" || route.query.as === "candidate";
const role = ref(isCandidateSignup ? "CANDIDATE" : route.query.as === "vendor" ? "VENDOR" : "CUSTOMER");
const emptyForm = () => ({ name: "", email: String(route.query.email || ""), phone: "", password: "" });
const form = ref(emptyForm());
const error = ref("");
const emailTaken = ref(false);
const busy = ref(false);

onMounted(() => focusField("r-name", { onPageLoad: true }));

/** First problem found, checked top to bottom like the form reads. */
function formProblem() {
  const f = form.value;
  if (!f.name.trim()) return ["Name is required", "r-name"];
  const badEmail = emailProblem(f.email);
  if (badEmail) return [badEmail, "r-email"];
  if (f.phone.trim() && !/^07\d{8}$/.test(f.phone.replace(/\s+/g, ""))) return ["Enter a Rwandan mobile number like 0788123456, or leave it empty", "r-phone"];
  const badPassword = newPasswordProblem(f.password);
  if (badPassword) return [badPassword, "r-pw"];
  return null;
}

async function submit() {
  if (busy.value) return; // no double submissions
  error.value = "";
  emailTaken.value = false;
  const problem = formProblem();
  if (problem) {
    error.value = problem[0];
    focusField(problem[1], { select: true });
    return;
  }

  busy.value = true;
  try {
    const payload = { ...form.value, phone: form.value.phone.trim() || undefined, role: role.value };
    const result = isCandidateSignup ? await auth.registerCandidate(payload) : await auth.register(payload);
    form.value = { ...emptyForm(), email: "" }; // clear only once the account exists
    // Vendors continue to shop setup after confirming their email.
    const redirect = isCandidateSignup ? String(route.query.redirect || "/candidate") : role.value === "VENDOR" ? "/vendor/setup" : route.query.redirect;
    router.push({
      name: "verify-email",
      query: { email: result.email, redirect, sent: result.emailVia ? "1" : "failed" },
    });
  } catch (e) {
    // Everything typed stays in place so it can be corrected.
    emailTaken.value = errCode(e) === "EMAIL_TAKEN";
    error.value = errMsg(e);
    if (emailTaken.value) focusField("r-email", { select: true });
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthShell
    :image="siteImage(role === 'VENDOR' ? 'auth.register.sell' : 'auth.register.shop')"
  >
    <h1 class="display text-[2.1rem] font-semibold">{{ isCandidateSignup ? "Create your candidate account" : "Create your account" }}</h1>

    <div v-if="!isCandidateSignup" class="mt-6 grid grid-cols-2 rounded-lg border border-line-2 p-1 text-sm" role="radiogroup">
      <button type="button" class="rounded-md py-2 font-semibold transition" :class="role === 'CUSTOMER' ? 'bg-ink text-paper' : 'text-ink-2'" @click="role = 'CUSTOMER'">I want to shop</button>
      <button type="button" class="rounded-md py-2 font-semibold transition" :class="role === 'VENDOR' ? 'bg-ink text-paper' : 'text-ink-2'" @click="role = 'VENDOR'">I want to sell</button>
    </div>

    <div v-if="!isCandidateSignup" class="mt-6">
      <GoogleButton
        :role="role"
        :redirect="role === 'VENDOR' ? '/vendor/setup' : String(route.query.redirect || '')"
        :label="role === 'VENDOR' ? 'Sign up with Google' : 'Continue with Google'"
      />
    </div>

    <form class="space-y-4" novalidate @submit.prevent="submit">
      <div>
        <label class="label" for="r-name">{{ role === "VENDOR" ? "Your name (owner)" : "Full name" }}</label>
        <input id="r-name" v-model="form.name" class="field" autocomplete="name" placeholder="e.g. Aline Uwase" required />
      </div>
      <div>
        <label class="label" for="r-email">Email</label>
        <input id="r-email" v-model="form.email" type="email" class="field" autocomplete="email" inputmode="email" placeholder="e.g. aline.uwase@example.com" required />
      </div>
      <div>
        <label class="label" for="r-phone">Mobile number <span class="font-normal text-muted">(optional, used for MoMo and if the shop needs to reach you)</span></label>
        <input id="r-phone" v-model="form.phone" class="field num" inputmode="tel" autocomplete="tel-national" placeholder="e.g. 0788 123 456" />
      </div>
      <div>
        <label class="label" for="r-pw">Password</label>
        <PasswordInput id="r-pw" v-model="form.password" :minlength="PASSWORD_MIN" maxlength="72" autocomplete="new-password" placeholder="Create a password" required />
        <p class="hint">At least {{ PASSWORD_MIN }} characters. We'll email you a code to confirm your address.</p>
      </div>
      <p class="rounded-md bg-paper-2 px-3 py-2.5 text-xs leading-relaxed text-ink-2">
        <template v-if="isCandidateSignup">This account is for careers applications only. It does not create a customer, vendor, staff or platform-administrator account. Confirm your email before applying.</template>
        <template v-else>We only collect what's needed to process orders. Vendors see your name and number only while an order is in progress, and reviews show your first name and initial.</template>
      </p>
      <AuthAlert v-if="error">
        {{ error }}
        <template v-if="emailTaken">
          <RouterLink :to="{ name: 'login', query: { ...route.query, email: form.email.trim().toLowerCase() } }" class="font-semibold hover:underline">Go to sign in</RouterLink>
          or
          <RouterLink :to="{ name: 'forgot-password', query: { email: form.email.trim().toLowerCase() } }" class="font-semibold hover:underline">reset your password</RouterLink>.
        </template>
      </AuthAlert>
      <button class="btn btn-primary btn-lg w-full" :disabled="busy" :aria-busy="busy">
        {{ busy ? "Creating account…" : "Create account" }}
      </button>
    </form>
    <p class="mt-6 text-sm text-ink-2">Already have an account? <RouterLink :to="{ name: 'login', query: { ...route.query, ...(isCandidateSignup && { redirect: route.query.redirect || '/candidate' }) } }" class="link">Log in</RouterLink></p>
  </AuthShell>
</template>
