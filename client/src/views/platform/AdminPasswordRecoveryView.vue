<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import { useRoute, useRouter } from "vue-router";
import api, { errMsg } from "../../composables/useApi.js";
import platformApi from "../../lib/platformApi.js";
import { loadSiteImages, siteImage } from "../../lib/siteImages.js";
import { useAuthStore } from "../../stores/auth.js";
import PasswordInput from "../../components/auth/PasswordInput.vue";
import CodeInput from "../../components/auth/CodeInput.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";
import Logo from "../../components/ui/Logo.vue";
import { PASSWORD_MIN, newPasswordProblem } from "../../lib/authForm.js";
import { useCooldown } from "../../composables/useCooldown.js";

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const email = ref(String(route.query.email || ""));
const identifier = ref(String(route.query.email || ""));
const step = ref("choose"); // choose | email-code | totp-code | password
const sentTo = ref("");
const code = ref("");
const resetToken = ref("");
const password = ref("");
const confirm = ref("");
const busy = ref(false);
const error = ref("");
const info = ref("");
const cooldown = useCooldown(60);
const sidebarImage = ref(siteImage("auth.admin"));
const content = ref({
  eyebrow: "Platform management", title: "Admin Portal",
  description: "The private workspace for running the IsokoHub marketplace.",
  points: ["Accounts are appointed by the Platform Owner; there is no public sign-up.", "Two-factor authentication is required for every account.", "Sensitive actions are recorded in an audit log."],
});
const passwordIssue = computed(() => password.value && password.value.length < PASSWORD_MIN
  ? `Password must be at least ${PASSWORD_MIN} characters`
  : confirm.value && password.value !== confirm.value ? "The two passwords don't match" : "");
let robots;

onMounted(async () => {
  robots = Object.assign(document.createElement("meta"), { name: "robots", content: "noindex, nofollow" });
  document.head.appendChild(robots);
  await Promise.all([
    loadSiteImages(true).then(() => { sidebarImage.value = siteImage("auth.admin"); }),
    api.get("/platform/website/admin-portal/public").then(({ data }) => { content.value = { ...content.value, ...data }; }).catch(() => {}),
  ]);
});
onBeforeUnmount(() => {
  robots?.remove();
  code.value = "";
  password.value = "";
  confirm.value = "";
  resetToken.value = "";
});

async function run(action) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  info.value = "";
  try { await action(); }
  catch (e) { error.value = errMsg(e); }
  finally { busy.value = false; }
}

function choose(next) {
  if (next === "email" && identifier.value.includes("@")) email.value = identifier.value.trim();
  step.value = next === "email" ? "email-code" : "totp-code";
  error.value = "";
}

async function sendEmailCode() {
  const address = email.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return (error.value = "Enter the email address for your Admin Portal account.");
  await run(async () => {
    const { message } = await auth.forgotPassword(address);
    sentTo.value = address;
    info.value = `${message} Check your inbox and spam folder.`;
    cooldown.start();
  });
}

async function verifyEmailCode() {
  if (!/^\d{6}$/.test(code.value)) return (error.value = "Enter the 6-digit code from your email.");
  await run(async () => {
    ({ resetToken: resetToken.value } = await auth.verifyResetCode(sentTo.value, code.value));
    code.value = "";
    step.value = "password";
    info.value = "Choose a new password for your Admin Portal account.";
  });
}

async function verifyTotp() {
  if (!identifier.value.trim()) return (error.value = "Enter your admin email or 8-digit Account ID.");
  if (!/^\d{6}$/.test(code.value)) return (error.value = "Enter the 6-digit code from your authenticator app.");
  await run(async () => {
    const { data } = await platformApi.post("/auth/password-reset/totp", { identifier: identifier.value.trim(), code: code.value });
    resetToken.value = data.resetToken;
    code.value = "";
    step.value = "password";
    info.value = "Authenticator verified. Choose a new password.";
  });
}

async function savePassword() {
  const issue = newPasswordProblem(password.value);
  if (issue) return (error.value = issue);
  if (password.value !== confirm.value) return (error.value = "The two passwords don't match.");
  await run(async () => {
    await auth.resetPassword(resetToken.value, password.value);
    password.value = "";
    confirm.value = "";
    resetToken.value = "";
    router.replace({ name: "admin-login", query: { notice: "password-changed" } });
  });
}
</script>

<template>
  <div class="grid min-h-screen bg-paper lg:grid-cols-[1fr_1.05fr]">
    <aside class="relative flex min-h-[360px] flex-col justify-between overflow-hidden bg-[#193B50] px-6 py-6 text-white sm:px-12 lg:min-h-screen">
      <img v-if="sidebarImage" :src="sidebarImage" alt="" class="absolute inset-0 h-full w-full object-cover opacity-45" />
      <div class="absolute inset-0 bg-gradient-to-br from-[#193B50]/75 via-[#193B50]/65 to-[#0d7669]/55" />
      <RouterLink to="/" class="relative z-10 self-start"><Logo light /></RouterLink>
      <div class="relative z-10 max-w-lg py-10">
        <p class="eyebrow text-[#F4A340]">{{ content.eyebrow }}</p>
        <h1 class="display mt-3 text-4xl font-semibold sm:text-5xl">{{ content.title }}</h1>
        <p class="mt-3 max-w-md text-base leading-relaxed text-white/80">{{ content.description }}</p>
        <ul class="mt-8 hidden max-w-md space-y-3 text-sm text-white/80 lg:block">
          <li v-for="point in content.points" :key="point" class="flex gap-3"><span class="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#159B83]" aria-hidden="true" />{{ point }}</li>
        </ul>
      </div>
      <p class="relative z-10 mt-8 hidden text-xs text-white/50 lg:block">IsokoHub · Platform portal</p>
    </aside>

    <main class="flex flex-col bg-paper px-6 py-8 sm:px-12 lg:rounded-l-3xl lg:py-10">
      <div class="flex flex-1 items-center">
        <div class="mx-auto w-full max-w-sm">
          <template v-if="step === 'choose'">
            <h2 class="display text-2xl font-semibold">Recover admin access</h2>
            <p class="mt-1 text-sm text-ink-2">Choose a way to verify your administrator account.</p>
            <label class="label mt-6 block" for="admin-recovery-email">Admin email or Account ID</label>
            <input id="admin-recovery-email" v-model="identifier" class="field mt-1" autocomplete="username" autocapitalize="off" spellcheck="false" />
            <div class="mt-5 space-y-3">
              <button type="button" class="flex w-full items-start gap-3 rounded-xl border border-line bg-card p-4 text-left hover:border-[#159B83]" @click="choose('email')">
                <span class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#193B50]/10 text-[#193B50]" aria-hidden="true">✉</span>
                <span><strong class="block text-sm">Email reset code</strong><span class="mt-1 block text-xs text-muted">Send a one-time code to your admin email address.</span></span>
              </button>
              <button type="button" class="flex w-full items-start gap-3 rounded-xl border border-line bg-card p-4 text-left hover:border-[#159B83]" @click="choose('totp')">
                <span class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#159B83]/10 font-semibold text-[#159B83]" aria-hidden="true">▦</span>
                <span><strong class="block text-sm">Authenticator app</strong><span class="mt-1 block text-xs text-muted">Use a current code if you enrolled two-factor authentication before.</span></span>
              </button>
            </div>
          </template>

          <template v-else-if="step === 'email-code'">
            <button type="button" class="link mb-5 text-sm" @click="step = 'choose'; error = ''">‹ Back to recovery methods</button>
            <h2 class="display text-2xl font-semibold">Email recovery</h2>
            <p class="mt-1 text-sm text-ink-2">A reset code will be sent to the admin email you enter.</p>
            <form class="mt-5 space-y-4" @submit.prevent="sendEmailCode">
              <div><label class="label" for="recovery-email">Admin email</label><input id="recovery-email" v-model="email" class="field mt-1" type="email" autocomplete="email" /></div>
              <AuthAlert v-if="error">{{ error }}</AuthAlert><AuthAlert v-if="info" tone="info">{{ info }}</AuthAlert>
              <button class="btn btn-primary btn-lg w-full" :disabled="busy || cooldown.active.value">{{ busy ? "Sending…" : cooldown.active.value ? `Send a new code in ${cooldown.left.value}s` : sentTo ? "Send a new code" : "Send code" }}</button>
            </form>
            <form v-if="sentTo" class="mt-5 space-y-4 border-t border-line pt-5" @submit.prevent="verifyEmailCode">
              <p class="text-sm text-ink-2">Enter the code sent to <strong>{{ sentTo }}</strong>.</p>
              <div><label class="label" for="email-reset-code">6-digit email code</label><CodeInput id="email-reset-code" v-model="code" :disabled="busy" @complete="verifyEmailCode" /></div>
              <AuthAlert v-if="error">{{ error }}</AuthAlert>
              <button class="btn btn-primary btn-lg w-full" :disabled="busy">{{ busy ? "Checking…" : "Verify code" }}</button>
            </form>
          </template>

          <template v-else-if="step === 'totp-code'">
            <button type="button" class="link mb-5 text-sm" @click="step = 'choose'; error = ''">‹ Back to recovery methods</button>
            <h2 class="display text-2xl font-semibold">Authenticator recovery</h2>
            <p class="mt-1 text-sm text-ink-2">This works only for admin accounts that already have two-factor authentication enabled.</p>
            <form class="mt-5 space-y-4" @submit.prevent="verifyTotp">
              <div><label class="label" for="totp-identifier">Admin email or Account ID</label><input id="totp-identifier" v-model="identifier" class="field mt-1" autocomplete="username" autocapitalize="off" spellcheck="false" /></div>
              <div><label class="label" for="totp-reset-code">6-digit authenticator code</label><CodeInput id="totp-reset-code" v-model="code" :disabled="busy" @complete="verifyTotp" /></div>
              <AuthAlert v-if="error">{{ error }}</AuthAlert>
              <button class="btn btn-primary btn-lg w-full" :disabled="busy">{{ busy ? "Verifying…" : "Verify and continue" }}</button>
            </form>
          </template>

          <template v-else>
            <h2 class="display text-2xl font-semibold">Choose a new password</h2>
            <p class="mt-1 text-sm text-ink-2">Your existing authenticator and recovery codes will stay in place.</p>
            <form class="mt-5 space-y-4" @submit.prevent="savePassword">
              <div><label class="label" for="admin-new-password">New password</label><PasswordInput id="admin-new-password" v-model="password" autocomplete="new-password" /></div>
              <div><label class="label" for="admin-confirm-password">Confirm new password</label><PasswordInput id="admin-confirm-password" v-model="confirm" autocomplete="new-password" /></div>
              <p v-if="passwordIssue" class="text-sm text-danger">{{ passwordIssue }}</p>
              <AuthAlert v-if="info" tone="info">{{ info }}</AuthAlert><AuthAlert v-if="error">{{ error }}</AuthAlert>
              <button class="btn btn-primary btn-lg w-full" :disabled="busy">{{ busy ? "Saving…" : "Set new password" }}</button>
            </form>
          </template>
          <RouterLink to="/admin/login" class="link mt-7 inline-flex items-center gap-1.5 text-sm">‹ Back to Admin Portal sign in</RouterLink>
        </div>
      </div>
    </main>
  </div>
</template>
