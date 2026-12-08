<script setup>
import { ref } from "vue";
import { useRouter } from "vue-router";
import { errMsg } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { useToast } from "../../composables/useToast.js";
import PasswordInput from "../../components/auth/PasswordInput.vue";

const auth = useAuthStore();
const toast = useToast();
const router = useRouter();
const name = ref(auth.user.name);
const phone = ref(auth.user.phone || "");
const saving = ref(false);
const pw = ref({ current_password: "", new_password: "" });
const savingPw = ref(false);

async function save() {
  saving.value = true;
  try {
    await auth.updateMe({ name: name.value, phone: phone.value });
    toast.success("Your name and number are up to date.", "Profile saved");
  } catch (e) {
    toast.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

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

const signingOut = ref(false);
async function signOutEverywhere() {
  signingOut.value = true;
  try {
    await auth.logoutEverywhere();
    router.push({ name: "login" });
  } catch (e) {
    toast.error(errMsg(e));
    signingOut.value = false;
  }
}
</script>

<template>
  <div class="mx-auto max-w-2xl px-4 py-10 sm:px-6">
    <h1 class="display text-[2.2rem] font-semibold">Account</h1>
    <p class="mt-1 text-sm text-muted">{{ auth.user.email }} · member since {{ new Date(auth.user.created_at).toLocaleDateString("en-GB", { month: "long", year: "numeric" }) }}</p>

    <form class="card mt-8 space-y-4 p-6" @submit.prevent="save">
      <h2 class="display text-lg font-semibold">Profile</h2>
      <div>
        <label class="label" for="acc-name">Name</label>
        <input id="acc-name" v-model="name" class="field" required />
      </div>
      <div>
        <label class="label" for="acc-phone">Mobile number</label>
        <input id="acc-phone" v-model="phone" class="field num" inputmode="tel" placeholder="0788123456" />
        <p class="hint">Pre-fills MoMo at checkout and lets the vendor call you if something's wrong.</p>
      </div>
      <button class="btn btn-primary" :disabled="saving">{{ saving ? "Saving…" : "Save changes" }}</button>
    </form>

    <div v-if="!auth.user.has_password" class="card mt-6 space-y-3 p-6">
      <h2 class="display text-lg font-semibold">Password</h2>
      <p class="text-sm text-ink-2">You sign in with Google. To also sign in with a password, we'll email you a link to set one.</p>
      <RouterLink :to="{ name: 'forgot-password', query: { email: auth.user.email } }" class="btn btn-outline">Set a password</RouterLink>
    </div>

    <form v-else class="card mt-6 space-y-4 p-6" @submit.prevent="changePw">
      <h2 class="display text-lg font-semibold">Password</h2>
      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <label class="label" for="pw-cur">Current password</label>
          <PasswordInput id="pw-cur" v-model="pw.current_password" autocomplete="current-password" required />
        </div>
        <div>
          <label class="label" for="pw-new">New password</label>
          <PasswordInput id="pw-new" v-model="pw.new_password" minlength="8" maxlength="72" autocomplete="new-password" required />
          <p class="hint">At least 8 characters.</p>
        </div>
      </div>
      <button class="btn btn-outline" :disabled="savingPw">{{ savingPw ? "Updating…" : "Update password" }}</button>
    </form>

    <div class="card mt-6 flex flex-wrap items-center justify-between gap-3 p-6">
      <div>
        <h2 class="display text-lg font-semibold">Sessions</h2>
        <p class="text-sm text-ink-2">Lost a phone or used a shared computer? Sign out of IsokoHub everywhere, including here.</p>
      </div>
      <button class="btn btn-outline" :disabled="signingOut" @click="signOutEverywhere">{{ signingOut ? "Signing out…" : "Sign out everywhere" }}</button>
    </div>
  </div>
</template>
