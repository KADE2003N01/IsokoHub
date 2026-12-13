<script setup>
// /owner/profile and /admin/profile: the signed-in platform account's OWN profile.
// Photo, name, phone and address; administrators can request an owner-approved sign-in email
// while retaining their Account ID; password, two-factor security, and owner shortcuts.
import { ref, computed, onMounted } from "vue";
import { useRouter } from "vue-router";
import { Camera, ShieldCheck, KeyRound, Fingerprint, Settings, Users, ScrollText, BriefcaseBusiness, LogOut, ChevronRight } from "lucide-vue-next";
import platformApi from "../../lib/platformApi.js";
import { withStepUp, platformError } from "../../lib/platformActions.js";
import { usePlatformStore } from "../../stores/platform.js";
import { useToast } from "../../composables/useToast.js";
import { assetUrl } from "../../lib/urls.js";
import { initials, when, stamp } from "../../lib/format.js";
import PageHeader from "../../components/platform/PageHeader.vue";
import RecoveryCodesPanel from "../../components/platform/RecoveryCodesPanel.vue";
import AvatarCropper from "../../components/ui/AvatarCropper.vue";
import { confirmDialog } from "../../composables/useConfirm.js";

const platform = usePlatformStore();
const router = useRouter();
const toast = useToast();
const base = computed(() => (platform.isOwner ? "/owner" : "/admin"));
const roleLabel = computed(() => (platform.isOwner ? "Platform Owner" : "Platform Admin"));

const data = ref(null);
const loadError = ref("");
const form = ref({ name: "", phone: "", address: "" });
function apply(res) {
  data.value = res;
  const p = res.profile;
  form.value = { name: p.name || "", phone: p.phone || "", address: p.address || "" };
  // Keep the header (name, photo) in step without another request.
  if (platform.me?.user) Object.assign(platform.me.user, { name: p.name, avatarUrl: p.avatarUrl });
}
async function load() {
  loadError.value = "";
  try {
    apply((await platformApi.get("/me/profile")).data);
  } catch (e) {
    loadError.value = platformError(e);
  }
}
onMounted(load);
const p = computed(() => data.value?.profile);
const s = computed(() => data.value?.security);
const dirty = computed(() => p.value && (form.value.name.trim() !== (p.value.name || "") || form.value.phone.trim() !== (p.value.phone || "") || form.value.address.trim() !== (p.value.address || "")));

// ── Personal details ──
const saving = ref(false);
const formError = ref("");
async function save() {
  formError.value = "";
  if (form.value.name.trim().length < 2) return (formError.value = "Enter your name.");
  saving.value = true;
  try {
    const res = (await platformApi.patch("/me/profile", { name: form.value.name.trim(), phone: form.value.phone.trim() || null, address: form.value.address.trim() || null })).data;
    apply(res);
    toast.success(res.message || "Profile saved.");
  } catch (e) {
    formError.value = platformError(e);
  } finally {
    saving.value = false;
  }
}

// ── Photo ──
const photoBusy = ref(false);
const cropFile = ref(null);
function pickPhoto(e) {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return toast.error("Choose a JPG, PNG or WebP photo.");
  if (file.size > 4 * 1024 * 1024) return toast.error("The photo must be 4 MB or smaller.");
  cropFile.value = file;
}
async function savePhoto(cropped) {
  photoBusy.value = true;
  try {
    const fd = new FormData();
    fd.append("avatar", cropped);
    apply((await platformApi.post("/me/avatar", fd)).data);
    cropFile.value = null;
    toast.success("Your photo is updated.");
  } catch (e) {
    toast.error(platformError(e));
  } finally {
    photoBusy.value = false;
  }
}
async function dropPhoto() {
  if (!(await confirmDialog({ title: "Remove your photo?", body: "Your initials show instead.", confirmLabel: "Remove photo", danger: true }))) return;
  photoBusy.value = true;
  try {
    apply((await platformApi.delete("/me/avatar")).data);
    toast.success("Photo removed.");
  } catch (e) {
    toast.error(platformError(e));
  } finally {
    photoBusy.value = false;
  }
}

// ── Password ──
const pw = ref({ current: "", next: "", again: "" });
const pwBusy = ref(false);
const pwError = ref("");
async function changePassword() {
  pwError.value = "";
  if (!pw.value.current) return (pwError.value = "Enter your current password.");
  if (pw.value.next.length < 8) return (pwError.value = "The new password needs at least 8 characters.");
  if (pw.value.next !== pw.value.again) return (pwError.value = "The new passwords don't match.");
  if (pw.value.next === pw.value.current) return (pwError.value = "Choose a password different from the current one.");
  pwBusy.value = true;
  try {
    await withStepUp(() => platformApi.post("/me/password", { currentPassword: pw.value.current, newPassword: pw.value.next }));
    platform.clear();
    router.replace({ name: "admin-login", query: { notice: "password-changed" } });
  } catch (e) {
    if (!e?.cancelled) pwError.value = platformError(e);
  } finally {
    pwBusy.value = false;
    pw.value = { current: "", next: "", again: "" };
  }
}

// Active administrators can request an owner-approved email login. Their Account ID stays valid.
const emailForm = ref({ newEmail: "", currentPassword: "", code: "" });
const emailBusy = ref(false);
const emailError = ref("");
async function requestSignInEmail() {
  emailError.value = "";
  if (!emailForm.value.newEmail.trim()) return (emailError.value = "Enter the email address you want to add.");
  if (!emailForm.value.currentPassword) return (emailError.value = "Enter your current password.");
  emailBusy.value = true;
  try {
    const { data: result } = await withStepUp(() => platformApi.post("/me/email", {
      newEmail: emailForm.value.newEmail.trim(),
      currentPassword: emailForm.value.currentPassword,
    }));
    data.value.profile.pendingEmail = result.pending_email;
    emailForm.value.code = "";
    toast.success(result.message || "Verification code sent.");
  } catch (e) {
    if (!e?.cancelled) emailError.value = platformError(e);
  } finally {
    emailBusy.value = false;
    emailForm.value.currentPassword = "";
  }
}
async function confirmSignInEmail() {
  emailError.value = "";
  if (!/^\d{6}$/.test(emailForm.value.code.replace(/\s/g, ""))) return (emailError.value = "Enter the 6-digit code sent to the new email.");
  emailBusy.value = true;
  try {
    const { data: result } = await platformApi.post("/me/email/confirm", { code: emailForm.value.code });
    data.value.profile.pendingEmailVerifiedAt = new Date().toISOString();
    toast.success(result.message || "Email verified; awaiting Platform Owner approval.");
  } catch (e) {
    emailError.value = platformError(e);
  } finally {
    emailBusy.value = false;
    emailForm.value.code = "";
  }
}
async function cancelSignInEmail() {
  emailError.value = "";
  emailBusy.value = true;
  try {
    await platformApi.delete("/me/email");
    data.value.profile.pendingEmail = null;
    data.value.profile.pendingEmailVerifiedAt = null;
    emailForm.value = { newEmail: "", currentPassword: "", code: "" };
    toast.success("Pending email change cancelled.");
  } catch (e) {
    emailError.value = platformError(e);
  } finally {
    emailBusy.value = false;
  }
}

// ── Sessions ──
async function signOutEverywhere() {
  if (!(await confirmDialog({ title: "Sign out everywhere?", body: "Every Admin Portal session of your account ends, including this one. You'll sign in again with your password and two-factor.", confirmLabel: "Sign out everywhere", danger: true }))) return;
  await platform.logout().catch(() => null);
  router.replace({ name: "admin-login", query: { notice: "signed-out" } });
}

// Owner: where each part of the platform is set up.
const ownerTools = [
  { to: "/owner/settings", icon: Settings, title: "Platform settings", text: "Ordering and business sign-ups, the support email, the site-wide notice and Admin Portal session rules." },
  { to: "/owner/people?tab=administrators", icon: Users, title: "Administrators", text: "Appoint administrators, give responsibilities, activate or revoke them." },
  { to: "/owner/security", icon: ScrollText, title: "Security & audit log", text: "Security keys, owner sessions and every recorded action." },
  { to: "/owner/recruitment", icon: BriefcaseBusiness, title: "Recruitment", text: "Vacancies, applications and the hiring steps." },
];
</script>

<template>
  <div>
    <PageHeader eyebrow="Account" title="My profile" :description="platform.isOwner ? 'Your personal details, sign-in security and shortcuts to everything you set up as the Platform Owner.' : 'Your personal details and sign-in security.'" />

    <p v-if="loadError" class="rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">{{ loadError }} <button class="ml-2 font-semibold hover:underline" @click="load">Try again</button></p>
    <div v-else-if="!p" class="space-y-3"><div class="skeleton h-32 rounded-xl" /><div class="skeleton h-64 rounded-xl" /></div>

    <template v-else>
      <!-- Identity -->
      <section class="flex flex-wrap items-center gap-5 rounded-xl border border-line bg-card p-5">
        <div class="relative">
          <span class="flex h-24 w-24 items-center justify-center overflow-hidden rounded-full bg-[#193B50] text-2xl font-semibold text-white">
            <img v-if="p.avatarUrl" :src="assetUrl(p.avatarUrl)" alt="Your profile photo" class="h-full w-full object-cover object-center" />
            <template v-else>{{ initials(p.name || "") }}</template>
          </span>
          <label class="absolute -bottom-1 -right-1 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border-2 border-card bg-[#159B83] text-white hover:bg-[#12866f]" :class="photoBusy && 'pointer-events-none opacity-60'" :title="p.avatarUrl ? 'Change photo' : 'Add a photo'">
            <Camera class="h-4 w-4" aria-hidden="true" />
            <span class="sr-only">{{ p.avatarUrl ? "Change photo" : "Add a photo" }}</span>
            <input type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" :disabled="photoBusy" @change="pickPhoto" />
          </label>
        </div>
        <div class="min-w-0 flex-1">
          <h2 class="display text-2xl font-semibold">{{ p.name }}</h2>
          <p class="mt-0.5 text-sm font-semibold" :class="platform.isOwner ? 'text-[#c27716]' : 'text-[#159B83]'">{{ roleLabel }}</p>
          <p class="mt-1 font-mono text-xs text-muted">Account ID: <span class="font-semibold text-ink">{{ p.userRef }}</span></p>
          <p class="text-sm text-ink-2">{{ p.email }}</p>
          <p class="mt-1 text-xs text-muted">Joined {{ stamp(p.memberSince) }}</p>
          <button v-if="p.avatarUrl" class="mt-2 text-xs font-semibold text-danger hover:underline" :disabled="photoBusy" @click="dropPhoto">Remove photo</button>
        </div>
      </section>

      <div class="mt-6 grid gap-6 lg:grid-cols-2">
        <!-- Personal details -->
        <form class="rounded-xl border border-line bg-card p-5" @submit.prevent="save">
          <h2 class="font-semibold">Personal details</h2>
          <p class="mt-1 text-sm text-ink-2">Shown to your team in the Admin Portal. Never used for sign-in.</p>
          <div class="mt-4 space-y-4">
            <div><label class="label" for="pf-name">Full name</label><input id="pf-name" v-model="form.name" class="field" maxlength="80" autocomplete="name" /></div>
            <div><label class="label" for="pf-phone">Phone (optional)</label><input id="pf-phone" v-model="form.phone" class="field" type="tel" maxlength="20" autocomplete="tel" placeholder="e.g. 0788 123 456" /></div>
            <div><label class="label" for="pf-address">Address or area (optional)</label><input id="pf-address" v-model="form.address" class="field" maxlength="200" autocomplete="street-address" /></div>
            <div>
              <p class="label">Sign-in email</p>
              <p class="rounded-lg bg-paper-2 px-3 py-2 text-sm">{{ p.signInEmail || "Not set" }}</p>
              <p class="hint">{{ p.role === "PLATFORM_ADMIN" ? "Your Account ID remains a sign-in option even after you add an email." : "Used for your Platform Owner sign-in." }}</p>
            </div>
          </div>
          <p v-if="formError" class="mt-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">{{ formError }}</p>
          <button class="btn mt-4 bg-[#159B83] text-white hover:bg-[#12866f] disabled:opacity-50" :disabled="saving || !dirty">{{ saving ? "Saving…" : "Save changes" }}</button>
        </form>

        <!-- Password -->
        <form class="rounded-xl border border-line bg-card p-5" @submit.prevent="changePassword">
          <h2 class="flex items-center gap-2 font-semibold"><KeyRound class="h-4 w-4" aria-hidden="true" /> Password</h2>
          <p class="mt-1 text-sm text-ink-2">You'll confirm with a fresh two-factor code. Afterwards every session of your account ends and you sign in again with the new password.</p>
          <div class="mt-4 space-y-4">
            <div><label class="label" for="pw-current">Current password</label><input id="pw-current" v-model="pw.current" class="field" type="password" autocomplete="current-password" /></div>
            <div><label class="label" for="pw-next">New password</label><input id="pw-next" v-model="pw.next" class="field" type="password" autocomplete="new-password" minlength="8" /><p class="hint">At least 8 characters. A long passphrase is best.</p></div>
            <div><label class="label" for="pw-again">Repeat the new password</label><input id="pw-again" v-model="pw.again" class="field" type="password" autocomplete="new-password" /></div>
          </div>
          <p v-if="pwError" class="mt-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">{{ pwError }}</p>
          <button class="btn btn-primary mt-4" :disabled="pwBusy">{{ pwBusy ? "Changing…" : "Change password" }}</button>
        </form>
      </div>

      <section v-if="p.role === 'PLATFORM_ADMIN'" class="mt-6 rounded-xl border border-line bg-card p-5" aria-labelledby="admin-email-h">
        <h2 id="admin-email-h" class="font-semibold">Admin Portal sign-in email</h2>
        <p class="mt-1 text-sm text-ink-2">Request an Admin Portal email sign-in. You may use the same address as your customer, vendor or candidate account; it stays attached to that account too. After you verify it, the Platform Owner must approve it before it works for sign-in. Your Account ID remains available throughout.</p>
        <p class="mt-3 text-sm"><span class="font-medium">Current Admin Portal email:</span> {{ p.signInEmail || "None" }}</p>
        <p v-if="p.pendingEmail" class="mt-2 rounded-lg bg-paper-2 px-3 py-2 text-sm"><span v-if="p.pendingEmailVerifiedAt">You verified <strong>{{ p.pendingEmail }}</strong>. It is waiting for Platform Owner approval.</span><span v-else>A verification code was sent to <strong>{{ p.pendingEmail }}</strong>.</span></p>
        <button v-if="p.pendingEmail && p.pendingEmailVerifiedAt" type="button" class="btn btn-outline mt-3" :disabled="emailBusy" @click="cancelSignInEmail">Cancel request</button>
        <form v-if="!p.pendingEmail" class="mt-4 grid max-w-xl gap-3 sm:grid-cols-2" @submit.prevent="requestSignInEmail">
          <div><label class="label" for="admin-signin-email">{{ p.signInEmail ? "New sign-in email" : "Email address" }}</label><input id="admin-signin-email" v-model="emailForm.newEmail" class="field" type="email" autocomplete="email" maxlength="254" required /></div>
          <div><label class="label" for="admin-email-password">Current password</label><input id="admin-email-password" v-model="emailForm.currentPassword" class="field" type="password" autocomplete="current-password" required /></div>
          <p v-if="emailError" class="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger sm:col-span-2" role="alert">{{ emailError }}</p>
          <button class="btn bg-[#159B83] text-white hover:bg-[#12866f] disabled:opacity-50 sm:col-span-2 sm:w-fit" :disabled="emailBusy">{{ emailBusy ? "Sending code…" : p.signInEmail ? "Request email change" : "Request email" }}</button>
        </form>
        <form v-else-if="!p.pendingEmailVerifiedAt" class="mt-4 grid max-w-xl gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end" @submit.prevent="confirmSignInEmail">
          <div><label class="label" for="admin-email-code">6-digit verification code</label><input id="admin-email-code" v-model="emailForm.code" class="field font-mono" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required /></div>
          <button class="btn bg-[#159B83] text-white hover:bg-[#12866f] disabled:opacity-50" :disabled="emailBusy">{{ emailBusy ? "Confirming…" : "Verify email" }}</button>
          <button type="button" class="btn btn-outline" :disabled="emailBusy" @click="cancelSignInEmail">Cancel</button>
          <p v-if="emailError" class="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger sm:col-span-3" role="alert">{{ emailError }}</p>
        </form>
      </section>

      <!-- Sign-in security -->
      <section class="mt-6 rounded-xl border border-line bg-card p-5" aria-labelledby="sec-h">
        <h2 id="sec-h" class="font-semibold">Sign-in security</h2>
        <div class="mt-4 grid gap-3 sm:grid-cols-3">
          <div class="flex items-center gap-3 rounded-lg border border-line p-3">
            <ShieldCheck class="h-5 w-5 shrink-0 text-[#159B83]" aria-hidden="true" />
            <div class="min-w-0"><p class="text-sm font-semibold">Two-factor is on</p><p class="text-xs text-muted">Since {{ s.twoFactorEnabledAt ? stamp(s.twoFactorEnabledAt) : "—" }} · last verified {{ when(s.verifiedAt) }}</p></div>
          </div>
          <RouterLink :to="`${base}/security`" class="flex items-center gap-3 rounded-lg border border-line p-3 hover:border-[#159B83]">
            <Fingerprint class="h-5 w-5 shrink-0 text-[#159B83]" aria-hidden="true" />
            <div class="min-w-0 flex-1"><p class="text-sm font-semibold">Security keys & passkeys</p><p class="text-xs text-muted">{{ s.securityKeys ? `${s.securityKeys} registered` : "None yet: add one for faster, safer sign-in" }}</p></div>
            <ChevronRight class="h-4 w-4 text-muted" aria-hidden="true" />
          </RouterLink>
          <button type="button" class="flex items-center gap-3 rounded-lg border border-line p-3 text-left hover:border-danger" @click="signOutEverywhere">
            <LogOut class="h-5 w-5 shrink-0 text-danger" aria-hidden="true" />
            <div class="min-w-0"><p class="text-sm font-semibold">Sign out everywhere</p><p class="text-xs text-muted">Ends every Admin Portal session, this one too</p></div>
          </button>
        </div>
        <RecoveryCodesPanel class="mt-4" :left="s.recoveryCodesLeft" :account="p.email" />
      </section>

      <!-- Owner: where the platform is set up -->
      <section v-if="platform.isOwner" class="mt-6" aria-labelledby="tools-h">
        <h2 id="tools-h" class="font-semibold">Set up the platform</h2>
        <p class="mt-1 text-sm text-ink-2">Everything you configure as the Platform Owner, in one place.</p>
        <div class="mt-3 grid gap-3 sm:grid-cols-2">
          <RouterLink v-for="t in ownerTools" :key="t.to" :to="t.to" class="flex items-start gap-3 rounded-xl border border-line bg-card p-4 transition hover:border-[#159B83] hover:shadow-sm">
            <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#159B83]/12 text-[#0f7a67] dark:text-[#5fd3bd]"><component :is="t.icon" class="h-5 w-5" aria-hidden="true" /></span>
            <span class="min-w-0 flex-1"><span class="block font-semibold">{{ t.title }}</span><span class="block text-sm text-ink-2">{{ t.text }}</span></span>
            <ChevronRight class="mt-2 h-4 w-4 text-muted" aria-hidden="true" />
          </RouterLink>
        </div>
      </section>
    </template>

    <AvatarCropper :file="cropFile" :busy="photoBusy" @cancel="cropFile = null" @save="savePhoto" />
  </div>
</template>
