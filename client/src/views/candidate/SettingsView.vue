<script setup>
// /candidate/settings: sign-in email, password and sessions for the signed-in account.
// Same server flows as the customer Account page (/auth/me/email, /auth/me/password,
// sign out everywhere); nothing here changes the account's role or permissions.
import { stamp } from "../../lib/format.js";
import { ref, computed } from "vue";
import { useRouter } from "vue-router";
import { errMsg } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { useCartStore } from "../../stores/cart.js";
import { useToast } from "../../composables/useToast.js";
import PasswordInput from "../../components/auth/PasswordInput.vue";
import EmailVerifyCard from "../../components/auth/EmailVerifyCard.vue";
import CodeInput from "../../components/auth/CodeInput.vue";
import UserRef from "../../components/ui/UserRef.vue";
import { resetCandidatePortal } from "../../composables/useCandidatePortal.js";

const auth = useAuthStore();
const cart = useCartStore();
const toast = useToast();
const router = useRouter();
const ROLE = { CANDIDATE: "Candidate account (careers only)", CUSTOMER: "Customer account", VENDOR: "Vendor account" };

// ── Password ──
const pw = ref({ current_password: "", new_password: "" });
const savingPw = ref(false);
async function changePw() {
  savingPw.value = true;
  try {
    await auth.changePassword(pw.value);
    pw.value = { current_password: "", new_password: "" };
    toast.success("You stay signed in here; other devices have been signed out.", "Password updated");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    savingPw.value = false;
  }
}

// ── Email change: password → code sent to the new address → confirm ──
const pending = computed(() => auth.user.pending_email);
const emailForm = ref({ new_email: "", current_password: "" });
const emailCode = ref("");
const emailBusy = ref(false);
const emailOpen = ref(false);
async function requestEmail() {
  emailBusy.value = true;
  try {
    const res = await auth.requestEmailChange(emailForm.value);
    emailForm.value = { new_email: "", current_password: "" };
    toast.success(res.message, "Check your new inbox");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    emailBusy.value = false;
  }
}
async function confirmEmail() {
  if (emailCode.value.length !== 6) return toast.error("Enter the 6-digit code.");
  emailBusy.value = true;
  try {
    await auth.confirmEmailChange(emailCode.value);
    emailCode.value = "";
    emailOpen.value = false;
    toast.success("You now sign in with your new email. Other devices were signed out.", "Email changed");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    emailBusy.value = false;
  }
}
async function cancelEmail() {
  emailBusy.value = true;
  try {
    await auth.cancelEmailChange();
    emailCode.value = "";
    toast.success("Your email stays the same.", "Change cancelled");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    emailBusy.value = false;
  }
}

// ── Sessions ──
const signingOut = ref(false);
async function signOutEverywhere() {
  signingOut.value = true;
  try {
    await auth.logoutEverywhere();
    resetCandidatePortal();
    cart.clear();
    router.push({ name: "login" });
  } catch (e) {
    toast.error(errMsg(e));
    signingOut.value = false;
  }
}
function signOut() {
  resetCandidatePortal();
  auth.logout();
  cart.clear();
  router.push({ name: "login" });
}
</script>

<template>
  <div class="max-w-3xl">
    <p class="text-xs font-semibold uppercase tracking-wide text-[#159B83]">Account settings</p>
    <h1 class="display mt-1 text-2xl font-semibold sm:text-3xl">Account and security</h1>

    <EmailVerifyCard class="mt-6" />

    <section class="card mt-6 space-y-2 p-6" aria-labelledby="acct-h">
      <h2 id="acct-h" class="display text-lg font-semibold">Account</h2>
      <dl class="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt class="text-xs text-muted">Account type</dt><dd>{{ ROLE[auth.user.role] || auth.user.role }}</dd></div>
        <div><dt class="text-xs text-muted">Account ID</dt><dd><UserRef v-if="auth.user.user_ref" :value="auth.user.user_ref" copy /></dd></div>
        <div><dt class="text-xs text-muted">Member since</dt><dd>{{ stamp(auth.user.created_at) }}</dd></div>
        <div><dt class="text-xs text-muted">Email confirmed</dt><dd>{{ auth.user.email_verified ? "Yes" : "Not yet" }}</dd></div>
      </dl>
    </section>

    <section class="card mt-6 space-y-4 p-6" aria-labelledby="email-h">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="email-h" class="display text-lg font-semibold">Sign-in email</h2>
          <p class="text-sm text-[#159B83]">{{ auth.user.email }}</p>
        </div>
        <button v-if="!pending && !emailOpen" type="button" class="btn btn-outline btn-sm" @click="emailOpen = true">Change email</button>
      </div>
      <div v-if="pending" class="space-y-3 rounded-lg border border-[#F4A340]/50 bg-[#F4A340]/10 p-4">
        <p class="text-sm">We sent a 6-digit code to <strong>{{ pending }}</strong>. Your email changes only after you enter it.</p>
        <div class="max-w-[14rem]"><label class="label" for="email-code">Code</label><CodeInput id="email-code" v-model="emailCode" :disabled="emailBusy" @complete="confirmEmail" /></div>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="btn btn-primary btn-sm" :disabled="emailBusy || emailCode.length !== 6" @click="confirmEmail">{{ emailBusy ? "Checking…" : "Confirm new email" }}</button>
          <button type="button" class="btn btn-ghost btn-sm" :disabled="emailBusy" @click="cancelEmail">Cancel the change</button>
        </div>
      </div>
      <form v-else-if="emailOpen" class="space-y-4" @submit.prevent="requestEmail">
        <p v-if="!auth.user.has_password" class="text-sm text-ink-2">To change your email, first set a password (below).</p>
        <template v-else>
          <div class="grid gap-4 sm:grid-cols-2">
            <div><label class="label" for="email-new">New email</label><input id="email-new" v-model="emailForm.new_email" type="email" class="field" autocomplete="email" placeholder="you@example.com" required /></div>
            <div><label class="label" for="email-pw">Current password</label><PasswordInput id="email-pw" v-model="emailForm.current_password" autocomplete="current-password" required /></div>
          </div>
          <p class="hint">We'll send a code to the new address and let your current address know.</p>
          <div class="flex flex-wrap gap-2">
            <button class="btn btn-outline btn-sm" :disabled="emailBusy">{{ emailBusy ? "Sending…" : "Send code" }}</button>
            <button type="button" class="btn btn-ghost btn-sm" @click="emailOpen = false">Never mind</button>
          </div>
        </template>
      </form>
    </section>

    <div v-if="!auth.user.has_password" class="card mt-6 space-y-3 p-6">
      <h2 class="display text-lg font-semibold">Password</h2>
      <p class="text-sm text-ink-2">You sign in with Google. To also sign in with a password, we'll email you a code to set one.</p>
      <RouterLink :to="{ name: 'forgot-password', query: { email: auth.user.email } }" class="btn btn-outline">Set a password</RouterLink>
    </div>
    <form v-else class="card mt-6 space-y-4 p-6" @submit.prevent="changePw">
      <h2 class="display text-lg font-semibold">Password</h2>
      <div class="grid gap-4 sm:grid-cols-2">
        <div><label class="label" for="pw-cur">Current password</label><PasswordInput id="pw-cur" v-model="pw.current_password" autocomplete="current-password" required /></div>
        <div><label class="label" for="pw-new">New password</label><PasswordInput id="pw-new" v-model="pw.new_password" minlength="8" maxlength="72" autocomplete="new-password" required /><p class="hint">At least 8 characters.</p></div>
      </div>
      <button class="btn btn-outline" :disabled="savingPw">{{ savingPw ? "Updating…" : "Update password" }}</button>
    </form>

    <section class="card mt-6 space-y-4 p-6" aria-labelledby="sess-h">
      <h2 id="sess-h" class="display text-lg font-semibold">Sign out</h2>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-sm text-ink-2">Sign out of this browser only.</p>
        <button class="btn btn-outline" @click="signOut">Sign out</button>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <p class="text-sm text-ink-2">Lost a phone or used a shared computer? Sign out of IsokoHub everywhere, including here.</p>
        <button class="btn btn-outline" :disabled="signingOut" @click="signOutEverywhere">{{ signingOut ? "Signing out…" : "Sign out everywhere" }}</button>
      </div>
    </section>
  </div>
</template>
