<script setup>
// Admin Portal sign-in. Steps:
//   password -> (first time) setup: scan QR, enter code -> codes: save recovery codes -> portal
//   password -> pin (after a two-factor reset: one-time enrolment PIN) -> setup -> codes -> portal
//   password -> verify: authenticator code, a recovery code or a security key -> portal
//   Appointed administrators (onboarding): ... -> codes -> acknowledge -> awaiting (the owner
//   activates the account; no session exists before that).
// The password-step "ticket", the setup key/QR code and the recovery codes are kept in memory
// only, never stored or logged, and dropped as soon as they're no longer needed.
// Two-factor is switched on by the server only after it verifies a code: scanning does nothing.
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from "vue";
import { useRoute, useRouter } from "vue-router";
import Logo from "../../components/ui/Logo.vue";
import PasswordInput from "../../components/auth/PasswordInput.vue";
import AuthAlert from "../../components/auth/AuthAlert.vue";
import CodeInput from "../../components/auth/CodeInput.vue";
import RecoveryCodesList from "../../components/platform/RecoveryCodesList.vue";
import { copyText } from "../../lib/recoveryCodes.js";
import { usePlatformStore } from "../../stores/platform.js";
import api from "../../composables/useApi.js";

const platform = usePlatformStore();
const portalCopy = ref({
  eyebrow: "Platform management", title: "Admin Portal",
  description: "The private workspace for running the IsokoHub marketplace.",
  points: ["Accounts are appointed by the Platform Owner; there is no public sign-up.", "Every account is protected by two-factor authentication.", "Sensitive actions are recorded in an audit log."],
});
const route = useRoute();
const router = useRouter();

const step = ref("password"); // password | pin | setup | verify | recovery | codes | acknowledge | awaiting
const onboarding = ref(false); // appointed admin, not yet activated
const ackTicket = ref("");
const ackSaved = ref(false);
const keyAvailable = ref(false);
const email = ref("");
const password = ref("");
const code = ref("");
const recovery = ref("");
const pin = ref(""); // one-time enrolment PIN, kept in memory until setup is confirmed
const errors = ref({});
const error = ref("");
const busy = ref(false);
const ticket = ref("");
const setup = ref(null); // { qrDataUrl, otpauthUrl, manualKey, accountLabel, ... }
const keyCopied = ref(false);
const recoveryCodes = ref([]);
const savedCodes = ref(false);
const destination = ref("/owner");
// Where "Lost everything? … Click here" leads. The platform support team page isn't built yet:
// until it is, the link stays put ("#"). Set the real address here when support is ready.
const SUPPORT_TEAM_URL = "#";
const showOther = ref(false); // "Can't use your authenticator app?" options, folded by default

/** k•••@isokohub.rw (or the Account ID): enough to recognise the account without showing it all. */
const maskedEmail = computed(() => {
  if (ACCOUNT_ID_RE.test(email.value.trim())) return `Account ID ${email.value.trim()}`;
  const [name = "", domain = ""] = email.value.trim().split("@");
  return name ? `${name.slice(0, 1)}•••@${domain}` : "";
});

// An administrator without a verified sign-in email can still use their Account ID.
const ACCOUNT_ID_RE = /^[1-9][0-9]{7}$/;

const NOTICES = {
  expired: "Your Admin Portal session has ended. Please sign in again.",
  disabled: "Admin Portal access for this account is suspended or revoked.",
  "signed-out": "You've signed out of the Admin Portal.",
  "password-changed": "Your password was changed. Sign in with the new password and your two-factor code.",
};
const notice = ref(NOTICES[route.query.notice] || "");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const message = (e, fallback = "Something went wrong. Please try again.") =>
  !e?.response ? "Can't reach the server. Check your connection and try again." : e.response.status >= 500 && e.response.status !== 503 ? fallback : e.response.data?.error || fallback;
const codeOf = (e) => e?.response?.data?.code || "";

function focus(id) {
  nextTick(() => document.getElementById(id)?.focus());
}

/** A ticket problem sends the person back to the password step. */
function handleStepError(e) {
  const c = codeOf(e);
  if (c === "PLATFORM_AWAITING_ACTIVATION") {
    ticket.value = "";
    step.value = "awaiting";
    return;
  }
  const wasSetup = step.value === "setup";
  if (c === "PLATFORM_TICKET_EXPIRED" || c === "PLATFORM_2FA_ALREADY_SET" || c === "PLATFORM_ACCESS_DISABLED" || c === "PLATFORM_PIN_EXPIRED") {
    restart();
  }
  error.value = message(e);
  if (wasSetup && c === "PLATFORM_TICKET_EXPIRED") {
    error.value += " If you already added IsokoHub to your authenticator app, delete that entry: you'll get a new QR code.";
  }
}

function restart() {
  step.value = "password";
  showOther.value = false;
  ticket.value = "";
  setup.value = null;
  keyCopied.value = false;
  code.value = "";
  recovery.value = "";
  pin.value = "";
  password.value = "";
  focus("admin-password");
}

async function submitPassword() {
  notice.value = "";
  error.value = "";
  const e = {};
  if (!email.value.trim()) e.email = "Enter your email address or Account ID.";
  else if (!EMAIL_RE.test(email.value.trim()) && !ACCOUNT_ID_RE.test(email.value.trim())) e.email = "Enter a valid email address or your 8-digit Account ID.";
  if (!password.value) e.password = "Enter your password.";
  errors.value = e;
  if (Object.keys(e).length) return focus(e.email ? "admin-email" : "admin-password");

  busy.value = true;
  try {
    const res = await platform.login(email.value.trim(), password.value);
    password.value = ""; // not needed any more
    // Signed in with the password alone (code not required for this role right now, or a
    // temporary 2FA suspension): the store already kept the session; go to the portal.
    if (res.token) return router.replace(res.destination || "/admin");
    ticket.value = res.ticket;
    keyAvailable.value = !!res.securityKeyAvailable;
    if (res.step === "setup" && res.pinRequired) {
      step.value = "pin";
      focus("enrol-pin");
    } else if (res.step === "setup") {
      setup.value = await platform.startSetup(res.ticket);
      step.value = "setup";
      focus("setup-code");
    } else {
      step.value = "verify";
      focus("verify-code");
    }
  } catch (err) {
    error.value = message(err);
    password.value = "";
    focus("admin-password");
  } finally {
    busy.value = false;
  }
}

async function submitPin() {
  error.value = "";
  if (pin.value.replace(/[^a-z0-9]/gi, "").length !== 12) return (error.value = "Enter the 12-character enrolment PIN you were given.");
  busy.value = true;
  try {
    setup.value = await platform.startSetup(ticket.value, pin.value);
    step.value = "setup";
    focus("setup-code");
  } catch (err) {
    handleStepError(err);
    if (step.value === "pin") focus("enrol-pin");
  } finally {
    busy.value = false;
  }
}

async function submitSetup() {
  error.value = "";
  if (code.value.length !== 6) return (error.value = "Enter the 6-digit code from your authenticator app.");
  busy.value = true;
  try {
    const res = await platform.confirmSetup(ticket.value, code.value, pin.value);
    ticket.value = "";
    pin.value = ""; // used up
    setup.value = null; // the QR code and key leave the page
    keyCopied.value = false;
    recoveryCodes.value = res.recoveryCodes;
    destination.value = res.destination;
    if (res.step === "acknowledge") {
      onboarding.value = true;
      ackTicket.value = res.ticket;
    }
    step.value = "codes";
  } catch (err) {
    code.value = "";
    handleStepError(err);
    if (step.value === "setup") focus("setup-code");
  } finally {
    busy.value = false;
  }
}

async function submitVerify() {
  error.value = "";
  if (code.value.length !== 6) return (error.value = "Enter the 6-digit code from your authenticator app.");
  busy.value = true;
  try {
    const res = await platform.verify(ticket.value, code.value);
    ticket.value = "";
    afterSecondFactor(res);
  } catch (err) {
    code.value = "";
    handleStepError(err);
    if (step.value === "verify") focus("verify-code");
  } finally {
    busy.value = false;
  }
}

async function submitRecovery() {
  error.value = "";
  if (!recovery.value.trim()) return (error.value = "Enter one of your recovery codes.");
  busy.value = true;
  try {
    const res = await platform.useRecoveryCode(ticket.value, recovery.value);
    ticket.value = "";
    recovery.value = "";
    if (res.step === "acknowledge") return afterSecondFactor(res);
    router.replace({ path: res.destination, query: { recovery: String(res.recoveryCodesLeft) } });
  } catch (err) {
    handleStepError(err);
    if (step.value === "recovery") focus("recovery-code");
  } finally {
    busy.value = false;
  }
}

/** After a correct second factor: into the portal, or (onboarding) confirm the codes. */
function afterSecondFactor(res) {
  if (res.step === "acknowledge") {
    onboarding.value = true;
    ackTicket.value = res.ticket;
    ackSaved.value = false;
    step.value = "acknowledge";
    return;
  }
  router.replace(res.destination);
}

async function useSecurityKey() {
  error.value = "";
  busy.value = true;
  try {
    const res = await platform.verifyWithSecurityKey(ticket.value);
    ticket.value = "";
    afterSecondFactor(res);
  } catch (err) {
    if (err?.name === "NotAllowedError" || err?.name === "AbortError") error.value = "The security key prompt was cancelled or timed out. Try again, or use your authenticator code.";
    else handleStepError(err);
  } finally {
    busy.value = false;
  }
}

async function acknowledge() {
  error.value = "";
  busy.value = true;
  try {
    await platform.acknowledgeRecoveryCodes(ackTicket.value);
    ackTicket.value = "";
    recoveryCodes.value = [];
    window.removeEventListener("beforeunload", warnBeforeLeaving);
    step.value = "awaiting";
  } catch (err) {
    handleStepError(err);
  } finally {
    busy.value = false;
  }
}

async function copyKey() {
  keyCopied.value = await copyText(setup.value?.manualKey.replace(/\s/g, "") || "");
}

// Leaving while the recovery codes are on screen would lose them for good: ask first.
function warnBeforeLeaving(e) {
  e.preventDefault();
  e.returnValue = "";
}
watch(step, (now) => {
  if (now === "codes") window.addEventListener("beforeunload", warnBeforeLeaving);
  else window.removeEventListener("beforeunload", warnBeforeLeaving);
});

function finish() {
  if (onboarding.value) return acknowledge();
  window.removeEventListener("beforeunload", warnBeforeLeaving);
  recoveryCodes.value = []; // shown once: gone from the page now
  router.replace(destination.value);
}

// Already signed in to the portal? Go straight in.
onMounted(async () => {
  api.get("/platform/website/admin-portal/public").then(({ data }) => { portalCopy.value = { ...portalCopy.value, ...data }; }).catch(() => {});
  if (platform.token) {
    try {
      const me = await platform.loadMe();
      if (me) return router.replace(me.destination);
    } catch {
      /* session over: stay here */
    }
  }
  focus("admin-email");
});

// Keep the portal out of search engines.
let robots;
onMounted(() => {
  robots = Object.assign(document.createElement("meta"), { name: "robots", content: "noindex, nofollow" });
  document.head.appendChild(robots);
});
onBeforeUnmount(() => {
  robots?.remove();
  window.removeEventListener("beforeunload", warnBeforeLeaving);
  recoveryCodes.value = [];
  setup.value = null;
  ticket.value = "";
  pin.value = "";
});
</script>

<template>
  <div class="grid min-h-screen bg-[#193B50] lg:grid-cols-[1fr_1.1fr]">
    <!-- Brand panel -->
    <aside class="relative flex flex-col overflow-hidden px-6 pb-8 pt-6 text-white sm:px-12 lg:py-10">
      <div class="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#159B83]/20 blur-3xl" aria-hidden="true" />
      <div class="pointer-events-none absolute -bottom-32 -left-20 h-80 w-80 rounded-full bg-[#F4A340]/10 blur-3xl" aria-hidden="true" />

      <RouterLink to="/" class="relative self-start rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#F4A340]" aria-label="IsokoHub home">
        <Logo light />
      </RouterLink>

      <div class="relative mt-8 lg:mt-0 lg:flex lg:flex-1 lg:flex-col lg:justify-center">
        <p class="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-[#F4A340]">
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" />
          </svg>
          {{ portalCopy.eyebrow }}
        </p>
        <h1 class="display mt-3 text-[2rem] font-semibold leading-tight sm:text-[2.6rem]">{{ portalCopy.title }}</h1>
        <p class="mt-3 max-w-md text-white/75 lg:text-[1.05rem] lg:leading-relaxed">{{ portalCopy.description }}</p>

        <ul class="mt-8 hidden max-w-md space-y-3 text-sm text-white/80 lg:block">
          <li v-for="point in portalCopy.points" :key="point" class="flex gap-3"><span class="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#159B83]" aria-hidden="true" />{{ point }}</li>
        </ul>
      </div>

      <p class="relative mt-8 hidden text-xs text-white/50 lg:block">IsokoHub · Platform portal</p>
    </aside>

    <!-- Sign-in panel -->
    <main class="flex flex-col bg-paper px-6 py-8 sm:px-12 lg:rounded-l-3xl lg:py-10">
      <div class="flex flex-1 items-center">
        <div class="mx-auto w-full max-w-sm">
          <!-- Step: password -->
          <template v-if="step === 'password'">
            <h2 class="display text-2xl font-semibold">Sign in</h2>
            <p class="mt-1 text-sm text-ink-2">Use the account you were appointed with.</p>

            <div class="mt-5 flex gap-3 rounded-lg border border-[#F4A340]/50 bg-[#F4A340]/10 px-4 py-3 text-sm leading-relaxed text-ink" role="note">
              <svg class="mt-0.5 h-4 w-4 shrink-0 text-[#c27716]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="4" y="11" width="16" height="10" rx="2" />
                <path d="M8 11V7a4 4 0 0 1 8 0v4" />
              </svg>
              <p><strong class="font-semibold">Restricted access.</strong> This portal is exclusively for administrators appointed by the IsokoHub Platform Owner.</p>
            </div>

            <form class="mt-6 space-y-4" novalidate @submit.prevent="submitPassword">
              <AuthAlert v-if="notice" tone="info">{{ notice }}</AuthAlert>
              <div>
                <label class="label" for="admin-email">Email or Account ID</label>
                <input
                  id="admin-email"
                  v-model="email"
                  type="text"
                  inputmode="email"
                  class="field"
                  autocomplete="username"
                  autocapitalize="off"
                  spellcheck="false"
                  :aria-invalid="Boolean(errors.email)"
                  :aria-describedby="errors.email ? 'admin-email-error' : undefined"
                  :disabled="busy"
                  @input="errors.email = ''"
                />
                <p v-if="errors.email" id="admin-email-error" class="mt-1.5 text-sm text-danger">{{ errors.email }}</p>
              </div>
              <div>
                <label class="label" for="admin-password">Password</label>
                <PasswordInput
                  id="admin-password"
                  v-model="password"
                  autocomplete="current-password"
                  :aria-invalid="Boolean(errors.password)"
                  :aria-describedby="errors.password ? 'admin-password-error' : undefined"
                  :disabled="busy"
                  @input="errors.password = ''"
                />
                <p v-if="errors.password" id="admin-password-error" class="mt-1.5 text-sm text-danger">{{ errors.password }}</p>
                <div class="mt-1.5 text-right">
                  <RouterLink :to="{ name: 'admin-forgot-password', query: email ? { email: email.trim() } : {} }" class="link text-xs">Forgot password?</RouterLink>
                </div>
              </div>
              <AuthAlert v-if="error">{{ error }}</AuthAlert>
              <button type="submit" class="btn btn-lg w-full bg-[#159B83] font-semibold text-white hover:bg-[#12866f] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#193B50]" :disabled="busy" :aria-busy="busy">
                {{ busy ? "Checking…" : "Continue" }}
              </button>
            </form>
          </template>

          <!-- Step: one-time enrolment PIN (after a two-factor reset) -->
          <template v-else-if="step === 'pin'">
            <p class="eyebrow">Two-factor reset</p>
            <h2 class="display mt-1 text-2xl font-semibold">Enter your enrolment PIN</h2>
            <p class="mt-2 text-sm leading-relaxed text-ink-2">
              Your two-factor authentication was reset. To set it up again, enter the one-time PIN you were given personally. It is valid for 30 minutes and works once.
            </p>
            <form class="mt-5" novalidate @submit.prevent="submitPin">
              <label class="label" for="enrol-pin">Enrolment PIN</label>
              <input
                id="enrol-pin"
                v-model="pin"
                data-sensitive
                class="field num uppercase tracking-wider"
                autocomplete="off"
                autocapitalize="characters"
                spellcheck="false"
                placeholder="XXXX-XXXX-XXXX"
                maxlength="20"
                :disabled="busy"
              />
              <AuthAlert v-if="error" class="mt-3">{{ error }}</AuthAlert>
              <button type="submit" class="btn btn-lg mt-3 w-full bg-[#159B83] font-semibold text-white hover:bg-[#12866f]" :disabled="busy" :aria-busy="busy">
                {{ busy ? "Checking…" : "Continue to setup" }}
              </button>
            </form>
            <p class="mt-4 text-xs leading-relaxed text-muted">No PIN, or it expired? Contact the Platform Owner (administrators) or follow the owner recovery procedure.</p>
            <button type="button" class="link mt-3 text-sm" @click="restart">Start again</button>
          </template>

          <!-- Step: first-time two-factor setup -->
          <template v-else-if="step === 'setup'">
            <p class="eyebrow">Step 2 of 3 · Required</p>
            <h2 class="display mt-1 text-2xl font-semibold">Set up two-factor authentication</h2>
            <p class="mt-2 text-sm leading-relaxed text-ink-2">
              Every Admin Portal account is protected by your password <em>and</em> a 6-digit code from an authenticator app on your phone.
            </p>

            <div class="mt-4 rounded-lg border border-line bg-card px-4 py-3 text-sm leading-relaxed">
              <p class="font-semibold">What is an authenticator app?</p>
              <p class="mt-1 text-ink-2">
                A free phone app that shows a new 6-digit code every 30 seconds. It makes the codes on the phone itself, so it works without SMS,
                mobile data or Wi-Fi. You'll enter its code each time you sign in here.
              </p>
            </div>

            <ol class="mt-6 space-y-6 text-sm">
              <li class="flex gap-3">
                <span class="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#193B50] text-xs font-semibold text-white" aria-hidden="true">1</span>
                <div class="min-w-0 flex-1">
                  <p class="font-semibold">Install or open an authenticator app</p>
                  <p class="mt-1 leading-relaxed text-ink-2">
                    Use <strong class="font-semibold text-ink">Google Authenticator</strong> or <strong class="font-semibold text-ink">Microsoft Authenticator</strong>, free on
                    the App Store and Google Play. Any app that supports standard time-based codes also works.
                  </p>
                </div>
              </li>

              <li class="flex gap-3">
                <span class="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#193B50] text-xs font-semibold text-white" aria-hidden="true">2</span>
                <div class="min-w-0 flex-1">
                  <p class="font-semibold">Add IsokoHub to the app</p>
                  <p class="mt-1 leading-relaxed text-ink-2">
                    In the app, tap <strong class="font-semibold text-ink">+</strong> (add an account), choose <strong class="font-semibold text-ink">Scan a QR code</strong>, and point
                    your camera at this code.
                  </p>
                  <div class="mt-3 flex justify-center rounded-xl border border-line bg-white p-3">
                    <img
                      v-if="setup?.qrDataUrl"
                      data-sensitive
                      :src="setup.qrDataUrl"
                      width="220"
                      height="220"
                      class="h-[220px] w-[220px]"
                      alt="QR code to add IsokoHub to your authenticator app. If you can't scan it, use the setup key option below."
                    />
                  </div>
                  <a
                    v-if="setup?.otpauthUrl"
                    data-sensitive
                    :href="setup.otpauthUrl"
                    class="btn btn-sm mt-3 w-full border border-line-2 sm:hidden"
                  >
                    Using this phone? Open in authenticator app
                  </a>

                  <details class="mt-3 rounded-lg border border-line bg-card">
                    <summary class="cursor-pointer px-3 py-2.5 font-medium text-ink">Can't scan it? Enter a setup key instead</summary>
                    <div class="border-t border-line px-3 pb-3 pt-2.5">
                      <p class="leading-relaxed text-ink-2">
                        In the app choose <strong class="font-semibold text-ink">Enter a setup key</strong> (Google) or
                        <strong class="font-semibold text-ink">Enter code manually</strong> (Microsoft), then enter:
                      </p>
                      <dl class="mt-3 space-y-2">
                        <div>
                          <dt class="text-xs font-semibold uppercase tracking-wider text-muted">Account name</dt>
                          <dd class="mt-0.5">{{ setup?.issuer }}: {{ setup?.accountLabel }}</dd>
                        </div>
                        <div>
                          <dt class="text-xs font-semibold uppercase tracking-wider text-muted">Key</dt>
                          <dd class="mt-1 flex items-stretch gap-2">
                            <span data-sensitive class="num flex-1 select-all break-all rounded-md bg-paper-2 px-3 py-2 text-[0.95rem] tracking-wider">{{ setup?.manualKey }}</span>
                            <button type="button" class="btn btn-sm shrink-0 border border-line-2" @click="copyKey">{{ keyCopied ? "Copied" : "Copy" }}</button>
                          </dd>
                        </div>
                        <div>
                          <dt class="text-xs font-semibold uppercase tracking-wider text-muted">Type of key</dt>
                          <dd class="mt-0.5">Time-based (6 digits, every 30 seconds)</dd>
                        </div>
                      </dl>
                      <p class="mt-3 rounded-md border border-[#F4A340]/50 bg-[#F4A340]/10 px-3 py-2 text-xs leading-relaxed text-ink" role="note">
                        <strong class="font-semibold">Keep this key private.</strong> Anyone who has it can create your sign-in codes. Don't share it, take a
                        screenshot of it, or save it in notes or chats.
                      </p>
                    </div>
                  </details>
                </div>
              </li>

              <li class="flex gap-3">
                <span class="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#193B50] text-xs font-semibold text-white" aria-hidden="true">3</span>
                <form class="min-w-0 flex-1" novalidate @submit.prevent="submitSetup">
                  <label class="font-semibold" for="setup-code">Enter the 6-digit code from the app</label>
                  <p id="setup-code-help" class="mt-1 leading-relaxed text-ink-2">The app now shows IsokoHub with a code. If it's about to change, wait for the next one.</p>
                  <CodeInput id="setup-code" v-model="code" class="mt-2" :disabled="busy" aria-describedby="setup-code-help" @complete="submitSetup" />
                  <AuthAlert v-if="error" class="mt-3">{{ error }}</AuthAlert>
                  <button type="submit" class="btn btn-lg mt-3 w-full bg-[#159B83] font-semibold text-white hover:bg-[#12866f]" :disabled="busy" :aria-busy="busy">
                    <svg v-if="busy" class="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity=".3" stroke-width="3" />
                      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
                    </svg>
                    {{ busy ? "Verifying…" : "Verify and turn on two-factor" }}
                  </button>
                  <p class="mt-2 text-xs leading-relaxed text-muted">Two-factor is turned on only after this code is verified. Scanning the QR code alone doesn't turn it on.</p>
                </form>
              </li>
            </ol>

            <p class="mt-6 border-t border-line pt-4 text-xs leading-relaxed text-muted">
              This setup step expires {{ setup?.ticketMinutes || 10 }} minutes after you entered your password. Started before and didn't finish? Delete the old
              IsokoHub entry from your app: only this QR code works now.
            </p>
            <button type="button" class="link mt-3 text-sm" @click="restart">Cancel and start again</button>
          </template>

          <!-- Step: recovery codes, shown once -->
          <template v-else-if="step === 'codes'">
            <div class="flex gap-3 rounded-lg border border-[#159B83]/40 bg-[#159B83]/10 px-4 py-3 text-sm leading-relaxed" role="status">
              <svg class="mt-0.5 h-5 w-5 shrink-0 text-[#159B83]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M8 12.5l2.5 2.5L16 9.5" />
              </svg>
              <p><strong class="font-semibold">Two-factor authentication is on.</strong> From now on you'll sign in with your password and a code from your app.</p>
            </div>
            <p class="eyebrow mt-6">Step 3 of 3 · Save these now</p>
            <h2 class="display mt-1 text-2xl font-semibold">Save your recovery codes</h2>
            <p class="mt-2 text-sm leading-relaxed text-ink-2">If you lose your phone or can't open your app, a recovery code lets you sign in instead.</p>
            <RecoveryCodesList v-model:saved="savedCodes" :codes="recoveryCodes" :account="email.trim()" />
            <button type="button" class="btn btn-lg mt-4 w-full bg-[#159B83] font-semibold text-white hover:bg-[#12866f] disabled:opacity-50" :disabled="!savedCodes" @click="finish">
              {{ onboarding ? (busy ? "Saving…" : "I saved my codes, finish onboarding") : "Continue to the portal" }}
            </button>
            <AuthAlert v-if="error && onboarding" class="mt-3">{{ error }}</AuthAlert>
            <p v-if="!savedCodes" class="mt-2 text-center text-xs text-muted">Tick the box above once your codes are saved.</p>
          </template>

          <!-- Step: two-factor code -->
          <template v-else-if="step === 'verify'">
            <div class="mb-6 flex items-center justify-between gap-3 text-sm">
              <button type="button" class="inline-flex items-center gap-1 font-semibold text-[#193B50] hover:underline" title="Not you? Use a different account" @click="restart">
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
                Back
              </button>
              <span class="truncate text-xs text-muted">Signing in as {{ maskedEmail }}</span>
            </div>
            <p class="eyebrow">Two-factor authentication</p>
            <h2 class="display mt-1 text-2xl font-semibold">Enter your code</h2>
            <p class="mt-2 text-sm text-ink-2">Open your authenticator app and enter the current 6-digit code shown for <strong class="font-semibold text-ink">IsokoHub</strong>.</p>
            <form class="mt-5" novalidate @submit.prevent="submitVerify">
              <label class="sr-only" for="verify-code">6-digit code</label>
              <CodeInput id="verify-code" v-model="code" :disabled="busy" @complete="submitVerify" />
              <AuthAlert v-if="error" class="mt-3">{{ error }}</AuthAlert>
              <button type="submit" class="btn btn-lg mt-3 w-full bg-[#159B83] font-semibold text-white hover:bg-[#12866f]" :disabled="busy" :aria-busy="busy">
                {{ busy ? "Checking…" : "Sign in" }}
              </button>
            </form>

            <button v-if="!showOther" type="button" class="mt-6 block w-full text-center text-sm font-semibold text-[#159B83] hover:underline" aria-expanded="false" @click="showOther = true">
              Can't use your authenticator app?
              <span class="block text-xs font-normal text-muted">Lost or changed phone</span>
            </button>
            <div v-else class="mt-5 overflow-hidden rounded-xl border border-line bg-card text-sm">
              <div class="flex items-center justify-between border-b border-line bg-paper-2/60 px-4 py-2.5">
                <p class="text-xs font-semibold text-[#193B50]">Other ways to confirm it's you</p>
                <button type="button" class="text-xs text-muted hover:underline" aria-expanded="true" @click="showOther = false">Hide</button>
              </div>
              <button type="button" class="flex w-full items-start gap-3 border-b border-line px-4 py-3 text-left hover:bg-paper-2/40" @click="step = 'recovery'; error = ''; focus('recovery-code')">
                <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#159B83]/10 font-semibold text-[#159B83]" aria-hidden="true">#</span>
                <span><span class="block font-semibold">Use a recovery code</span><span class="block text-xs text-muted">One of the 10 codes you saved. Each works once.</span></span>
              </button>
              <button v-if="keyAvailable" type="button" class="flex w-full items-start gap-3 border-b border-line px-4 py-3 text-left hover:bg-paper-2/40 disabled:opacity-50" :disabled="busy" @click="useSecurityKey">
                <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#159B83]/10 text-[#159B83]" aria-hidden="true">
                  <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4" /><path d="M10.8 12.2L20 3M16 7l3 3M14 9l2 2" /></svg>
                </span>
                <span><span class="block font-semibold">Use a security key or passkey</span><span class="block text-xs text-muted">The key or passkey you registered for this account.</span></span>
              </button>
              <div class="flex items-start gap-3 px-4 py-3">
                <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#F4A340]/15" aria-hidden="true">⚠️</span>
                <span>
                  <span class="block font-semibold">Lost everything?</span>
                  <span class="block text-xs leading-relaxed text-muted">
                    Contact The Platform Support Team To Recover Your Account.
                    <a :href="SUPPORT_TEAM_URL" class="font-semibold text-[#159B83] hover:underline" @click="SUPPORT_TEAM_URL === '#' && $event.preventDefault()">Click here</a>
                  </span>
                </span>
              </div>
            </div>
          </template>

          <!-- Step: recovery code -->
          <template v-else-if="step === 'recovery'">
            <div class="mb-6 flex items-center justify-between gap-3 text-sm">
              <button type="button" class="inline-flex items-center gap-1 font-semibold text-[#193B50] hover:underline" @click="step = 'verify'; error = ''; focus('verify-code')">
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
                Back
              </button>
              <span class="truncate text-xs text-muted">Signing in as {{ maskedEmail }}</span>
            </div>
            <p class="eyebrow">Two-factor authentication</p>
            <h2 class="display mt-1 text-2xl font-semibold">Use a recovery code</h2>
            <p class="mt-2 text-sm text-ink-2">Each recovery code works once. Its use is recorded in the audit log.</p>
            <form class="mt-5" novalidate @submit.prevent="submitRecovery">
              <label class="label" for="recovery-code">Recovery code</label>
              <input id="recovery-code" v-model="recovery" class="field num tracking-wider" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="xxxxx-xxxxx" :disabled="busy" />
              <AuthAlert v-if="error" class="mt-3">{{ error }}</AuthAlert>
              <button type="submit" class="btn btn-lg mt-3 w-full bg-[#159B83] font-semibold text-white hover:bg-[#12866f]" :disabled="busy" :aria-busy="busy">
                {{ busy ? "Checking…" : "Sign in" }}
              </button>
            </form>
          </template>

          <!-- Onboarding: confirm the recovery codes (shown during setup) are saved -->
          <template v-else-if="step === 'acknowledge'">
            <p class="eyebrow">Onboarding · last step</p>
            <h2 class="display mt-1 text-2xl font-semibold">Confirm your recovery codes</h2>
            <p class="mt-2 text-sm leading-relaxed text-ink-2">
              Your recovery codes were shown once when you set up two-factor. Confirm they're stored somewhere safe (offline, not in this browser).
              If you didn't save them, ask the platform owner to reset your two-factor before activation.
            </p>
            <label class="mt-4 flex items-start gap-2 text-sm"><input v-model="ackSaved" type="checkbox" class="mt-1" /> I saved my recovery codes somewhere safe.</label>
            <AuthAlert v-if="error" class="mt-3">{{ error }}</AuthAlert>
            <button type="button" class="btn btn-lg mt-4 w-full bg-[#159B83] font-semibold text-white hover:bg-[#12866f] disabled:opacity-50" :disabled="!ackSaved || busy" @click="acknowledge">
              {{ busy ? "Saving…" : "Finish onboarding" }}
            </button>
          </template>

          <!-- Onboarding complete: the owner activates the account -->
          <template v-else-if="step === 'awaiting'">
            <p class="eyebrow">Onboarding complete</p>
            <h2 class="display mt-1 text-2xl font-semibold">Waiting for activation</h2>
            <p class="mt-2 text-sm leading-relaxed text-ink-2" role="status">
              Your password, two-factor sign-in and recovery codes are set up. The platform owner still has to activate your access.
              You'll get an email when that's done; then sign in here with your password and authenticator code.
            </p>
            <button type="button" class="link mt-5 text-sm" @click="restart(); onboarding = false">Back to sign-in</button>
          </template>

          <RouterLink v-if="step === 'password'" to="/" class="link mt-8 inline-flex items-center gap-1.5 text-sm">
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
            Back to the IsokoHub marketplace
          </RouterLink>
        </div>
      </div>
    </main>
  </div>
</template>
