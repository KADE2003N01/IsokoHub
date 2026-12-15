<script setup>
import { ref, computed } from "vue";
import { useRouter } from "vue-router";
import { errMsg } from "../../composables/useApi.js";
import { useAuthStore } from "../../stores/auth.js";
import { useToast } from "../../composables/useToast.js";
import PasswordInput from "../../components/auth/PasswordInput.vue";
import EmailVerifyCard from "../../components/auth/EmailVerifyCard.vue";
import CodeInput from "../../components/auth/CodeInput.vue";
import { assetUrl } from "../../lib/urls.js";
import { initials, stamp } from "../../lib/format.js";
import UserRef from "../../components/ui/UserRef.vue";
import AvatarCropper from "../../components/ui/AvatarCropper.vue";

const auth = useAuthStore();
const toast = useToast();
const router = useRouter();
const name = ref(auth.user.name);
const phone = ref(auth.user.phone || "");
const address = ref(auth.user.address || "");
const saving = ref(false);
const pw = ref({ current_password: "", new_password: "" });
const savingPw = ref(false);

async function save() {
  saving.value = true;
  try {
    await auth.updateMe({ name: name.value, phone: phone.value, address: address.value });
    toast.success("Your profile is up to date.", "Profile saved");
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

// ── Photo ──
const photoBusy = ref(false);
async function pickPhoto(e) {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return toast.error("Choose a JPG, PNG or WebP photo.");
  if (file.size > 4 * 1024 * 1024) return toast.error("The photo must be 4 MB or smaller.");
  cropFile.value = file; // adjust position and zoom first (AvatarCropper), then upload
}
const cropFile = ref(null);
async function savePhoto(cropped) {
  photoBusy.value = true;
  try {
    await auth.setAvatar(cropped);
    cropFile.value = null;
    toast.success("Your photo is updated.");
  } catch (err) {
    toast.error(errMsg(err));
  } finally {
    photoBusy.value = false;
  }
}
async function dropPhoto() {
  photoBusy.value = true;
  try {
    await auth.removeAvatar();
    toast.success("Photo removed.");
  } catch (err) {
    toast.error(errMsg(err));
  } finally {
    photoBusy.value = false;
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
  } catch (err) {
    toast.error(errMsg(err));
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
  } catch (err) {
    toast.error(errMsg(err));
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
  } catch (err) {
    toast.error(errMsg(err));
  } finally {
    emailBusy.value = false;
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
  <div class="mx-auto max-w-5xl px-4 py-10 sm:px-6">
    <h1 class="display text-[2.2rem] font-semibold">Account</h1>
    <p class="mt-1 text-sm text-muted"><span class="font-medium text-[#159B83]">{{ auth.user.email }}</span> · member since {{ stamp(auth.user.created_at) }}</p>
    <p v-if="auth.user.user_ref" class="mt-1"><UserRef :value="auth.user.user_ref" copy /> <span class="text-xs text-muted">· quote it when you contact support</span></p>

    <EmailVerifyCard class="mt-8" />

    <form class="card mt-8 space-y-4 p-6" @submit.prevent="save">
      <h2 class="display text-lg font-semibold">Profile</h2>
      <div class="flex flex-wrap items-center gap-4">
        <div class="h-16 w-16 shrink-0 overflow-hidden rounded-full bg-[#193B50] text-white">
          <img v-if="auth.user.avatar_url" :src="assetUrl(auth.user.avatar_url)" alt="Your profile photo" class="h-full w-full object-cover" />
          <span v-else class="flex h-full w-full items-center justify-center text-lg font-semibold">{{ initials(auth.user.name) }}</span>
        </div>
        <div class="flex flex-wrap gap-2">
          <label class="btn btn-outline btn-sm cursor-pointer" :class="photoBusy && 'pointer-events-none opacity-60'">
            {{ photoBusy ? "Uploading…" : auth.user.avatar_url ? "Change photo" : "Add a photo" }}
            <input type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" :disabled="photoBusy" @change="pickPhoto" />
          </label>
          <button v-if="auth.user.avatar_url" type="button" class="btn btn-ghost btn-sm" :disabled="photoBusy" @click="dropPhoto">Remove</button>
        </div>
        <p class="hint w-full">Optional. JPG, PNG or WebP, up to 4 MB.</p>
      </div>
      <div>
        <label class="label" for="acc-name">Name</label>
        <input id="acc-name" v-model="name" class="field" required />
      </div>
      <div>
        <label class="label" for="acc-phone">Mobile number</label>
        <input id="acc-phone" v-model="phone" class="field num" inputmode="tel" placeholder="0788123456" />
        <p class="hint">Pre-fills MoMo at checkout and lets the vendor call you if something's wrong.</p>
      </div>
      <div>
        <label class="label" for="acc-address">Address <span class="font-normal text-muted">(optional)</span></label>
        <input id="acc-address" v-model="address" class="field" maxlength="200" autocomplete="street-address" placeholder="e.g. KG 11 Ave, Kimihurura, Kigali" />
        <p class="hint">Not shown publicly. Only you and IsokoHub staff who look after your account can see it.</p>
      </div>
      <button class="btn btn-primary" :disabled="saving">{{ saving ? "Saving…" : "Save changes" }}</button>
    </form>

    <section class="card mt-6 space-y-4 p-6" aria-labelledby="email-h">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="email-h" class="display text-lg font-semibold">Sign-in email</h2>
          <p class="text-sm text-ink-2">{{ auth.user.email }}</p>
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
            <div>
              <label class="label" for="email-new">New email</label>
              <input id="email-new" v-model="emailForm.new_email" type="email" class="field" autocomplete="email" required />
            </div>
            <div>
              <label class="label" for="email-pw">Current password</label>
              <PasswordInput id="email-pw" v-model="emailForm.current_password" autocomplete="current-password" required />
            </div>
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
    <AvatarCropper :file="cropFile" :busy="photoBusy" @cancel="cropFile = null" @save="savePhoto" />
  </div>
</template>
