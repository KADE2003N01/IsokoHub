// The single place the frontend talks to /auth. Pages call these actions and only
// deal with showing results; they never call the auth API directly.
import { ref, computed, watch } from "vue";
import { defineStore } from "pinia";
import api from "../composables/useApi.js";
import { API_BASE_URL } from "../lib/urls.js";
import { startPresence } from "../lib/presence.js";

const TOKEN_KEY = "token";

export const useAuthStore = defineStore("auth", () => {
  const user = ref(null);
  const token = ref(localStorage.getItem(TOKEN_KEY));
  const googleEnabled = ref(false);

  // Presence (online status): beats while signed in. Each session's own token is used, so the
  // sign-out "end" still carries it after the store has forgotten it.
  let stopPresence = null;
  watch(
    () => (token.value && user.value?.id ? `${user.value.id}:${token.value}` : null),
    (key) => {
      stopPresence?.();
      stopPresence = null;
      if (!key) return;
      const auth = { headers: { Authorization: `Bearer ${token.value}` } };
      stopPresence = startPresence({ channel: "MARKETPLACE", userId: user.value.id, send: (path, body) => api.post(path, body, auth).then((r) => r.data) });
    },
  );

  const isAuthenticated = computed(() => !!token.value && !!user.value);
  const isVendor = computed(() => user.value?.role === "VENDOR");
  const isCustomer = computed(() => user.value?.role === "CUSTOMER");
  const isCandidate = computed(() => user.value?.role === "CANDIDATE");
  const firstName = computed(() => user.value?.name?.split(" ")[0] || "");

  function setSession(data) {
    token.value = data.token;
    user.value = data.user;
    localStorage.setItem(TOKEN_KEY, data.token);
  }

  /** Clears this browser's session. Other devices stay signed in (see logoutEverywhere). */
  function logout() {
    const stop = stopPresence;
    stopPresence = null;
    stop?.({ end: true }); // not awaited: sign-out never waits for it
    user.value = null;
    token.value = null;
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem("isoko-business");
  }

  // ── Email + password ──
  /** Creates the account. Resolves with { status: "VERIFICATION_REQUIRED", email, emailVia }. */
  // When the owner has switched email confirmation off, the answer is { status: "SIGNED_IN",
  // token, user } and the new account is signed in straight away.
  async function register(payload) {
    const { data } = await api.post("/auth/register", payload);
    if (data.token) setSession(data);
    return data;
  }

  async function registerCandidate(payload) {
    const { data } = await api.post("/auth/register/candidate", payload);
    if (data.token) setSession(data);
    return data;
  }

  /** { emailVerificationRequired: { CUSTOMER, VENDOR, CANDIDATE } }: which new accounts must confirm their email first. */
  async function signupOptions() {
    try {
      const { data } = await api.get("/auth/signup-options");
      return data;
    } catch {
      return { emailVerificationRequired: { CUSTOMER: true, VENDOR: true, CANDIDATE: true } };
    }
  }

  /** Rejects with code EMAIL_NOT_VERIFIED (403) when the email still needs confirming. */
  async function login(payload) {
    const { data } = await api.post("/auth/login", payload);
    setSession(data);
    return data;
  }

  async function verifyEmail(email, code) {
    const { data } = await api.post("/auth/verify-email", { email, code });
    setSession(data);
    return data;
  }

  async function resendVerification(email) {
    const { data } = await api.post("/auth/verify-email/resend", { email });
    return data;
  }

  // Forgotten password: email a code -> verify it -> set the new password.
  /** Also used for "Resend code". The answer is the same whether or not the email has an account. */
  async function forgotPassword(email) {
    const { data } = await api.post("/auth/forgot-password", { email });
    return data;
  }

  /** Resolves with { resetToken, expiresInMinutes }: permission to set a new password once. */
  async function verifyResetCode(email, code) {
    const { data } = await api.post("/auth/reset-password/verify", { email, code });
    return data;
  }

  /** Sets the new password and signs in (all other sessions are signed out). */
  async function resetPassword(resetToken, password) {
    const { data } = await api.post("/auth/reset-password", { resetToken, password });
    // Admin Portal accounts get no shop session: they continue at /admin/login with 2FA.
    if (data.token) setSession(data);
    return data;
  }

  // ── Google ──
  async function loadProviders() {
    try {
      const { data } = await api.get("/auth/providers");
      googleEnabled.value = !!data.google;
    } catch {
      googleEnabled.value = false;
    }
  }

  /** Full-page navigation to the API, which redirects to Google. */
  function startGoogleSignIn({ role = "CUSTOMER", redirect = "" } = {}) {
    const params = new URLSearchParams({ role, redirect });
    window.location.assign(`${API_BASE_URL}/auth/google?${params}`);
  }

  /** Called by the /auth/google page with the token from the URL fragment. */
  async function acceptGoogleToken(newToken) {
    token.value = newToken;
    localStorage.setItem(TOKEN_KEY, newToken);
    await fetchMe();
    if (!user.value) throw new Error("Google sign-in failed. Please try again.");
    return user.value;
  }

  // ── Signed-in account ──
  async function fetchMe() {
    if (!token.value) return;
    try {
      const { data } = await api.get("/auth/me");
      user.value = data.user;
    } catch (e) {
      if (e.response?.status === 401 || e.response?.status === 404) logout();
    }
  }

  async function updateMe(payload) {
    const { data } = await api.patch("/auth/me", payload);
    user.value = data.user;
    return data.user;
  }

  /** Changing the password signs out other sessions; the server returns a fresh token for this one. */
  async function changePassword(payload) {
    const { data } = await api.post("/auth/me/password", payload);
    setSession(data);
    return data;
  }

  // Profile photo (JPG/PNG/WebP; the server checks the file itself, not just its name).
  async function setAvatar(file) {
    const fd = new FormData();
    fd.append("avatar", file);
    const { data } = await api.post("/auth/me/avatar", fd);
    user.value = data.user;
  }
  async function removeAvatar() {
    const { data } = await api.delete("/auth/me/avatar");
    user.value = data.user;
  }

  // Changing the sign-in email: password, then a code sent to the new address. The email only
  // changes once the code is confirmed; other devices are signed out.
  async function requestEmailChange(payload) {
    const { data } = await api.post("/auth/me/email", payload);
    if (user.value) user.value = { ...user.value, pending_email: data.pending_email };
    return data;
  }
  async function confirmEmailChange(code) {
    const { data } = await api.post("/auth/me/email/confirm", { code });
    setSession(data);
    return data;
  }
  async function cancelEmailChange() {
    const { data } = await api.delete("/auth/me/email");
    user.value = data.user;
  }

  async function logoutEverywhere() {
    await api.post("/auth/logout-all");
    logout();
  }

  return {
    user, token, googleEnabled, isAuthenticated, isVendor, isCustomer, isCandidate, firstName,
    register, registerCandidate, signupOptions, login, logout, verifyEmail, resendVerification, forgotPassword, verifyResetCode, resetPassword,
    loadProviders, startGoogleSignIn, acceptGoogleToken, fetchMe, updateMe, changePassword, logoutEverywhere,
    setAvatar, removeAvatar, requestEmailChange, confirmEmailChange, cancelEmailChange,
  };
});
