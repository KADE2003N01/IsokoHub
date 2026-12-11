// Admin Portal session state. Separate from the shop auth store: signing in here never
// signs anyone in to the marketplace, and the reverse.
// What the portal shows is decided by `me` from the server; the server enforces every rule.
import { ref, computed } from "vue";
import { defineStore } from "pinia";
import { startAuthentication } from "@simplewebauthn/browser";
import platformApi, { readPlatformToken, writePlatformToken } from "../lib/platformApi.js";

export const usePlatformStore = defineStore("platform", () => {
  const token = ref(readPlatformToken());
  const me = ref(null);
  let meLoadedAt = 0;
  /** Milliseconds since `me` was last loaded from the server. */
  const meAge = () => Date.now() - meLoadedAt;

  const isSignedIn = computed(() => !!token.value && !!me.value);
  const isOwner = computed(() => !!me.value?.isOwner);
  const permissions = computed(() => me.value?.permissions || []);
  const can = (key) => isOwner.value || permissions.value.includes(key);

  function setToken(t) {
    token.value = t;
    writePlatformToken(t);
  }
  function clear() {
    token.value = null;
    me.value = null;
    writePlatformToken(null);
  }

  // ── Sign-in steps. The ticket stays in memory only (never stored). ──
  /** -> { step: "setup" | "verify", ticket } */
  async function login(email, password) {
    return (await platformApi.post("/auth/login", { email, password })).data;
  }
  /** -> { qrDataUrl, otpauthUrl, manualKey } */
  /** `pin`: the one-time enrolment PIN, only when login answered pinRequired (after a 2FA reset). */
  async function startSetup(ticket, pin) {
    return (await platformApi.post("/auth/2fa/setup", { ticket, ...(pin && { pin }) })).data;
  }
  /** -> { destination, recoveryCodes } (signed in) */
  // During onboarding (appointed, not yet activated) these answer { step: "acknowledge", ticket }
  // instead of a session: no token is issued until the owner activates the account.
  async function signedIn(data) {
    if (data.token) {
      setToken(data.token);
      await loadMe();
    }
    return data;
  }
  async function confirmSetup(ticket, code, pin) {
    return signedIn((await platformApi.post("/auth/2fa/confirm", { ticket, code, ...(pin && { pin }) })).data);
  }
  async function verify(ticket, code) {
    return signedIn((await platformApi.post("/auth/2fa/verify", { ticket, code })).data);
  }
  async function useRecoveryCode(ticket, code) {
    return signedIn((await platformApi.post("/auth/recovery", { ticket, code })).data);
  }
  /** Sign-in second factor with a security key / passkey (the browser asks for the key). */
  async function verifyWithSecurityKey(ticket) {
    const { options } = (await platformApi.post("/auth/security-key/options", { ticket })).data;
    const response = await startAuthentication({ optionsJSON: options });
    return signedIn((await platformApi.post("/auth/security-key/verify", { ticket, response })).data);
  }
  /** Onboarding: the new administrator confirms the recovery codes are saved. */
  async function acknowledgeRecoveryCodes(ticket) {
    return (await platformApi.post("/auth/onboarding/acknowledge", { ticket, confirmed: true })).data;
  }
  /** Fresh two-factor for sensitive actions: an authenticator code, or a security key. */
  async function stepUp(code) {
    const data = (await platformApi.post("/auth/step-up", { code })).data;
    if (data.token) setToken(data.token);
    return data;
  }
  async function stepUpWithSecurityKey() {
    const { options } = (await platformApi.post("/auth/step-up/security-key/options")).data;
    const response = await startAuthentication({ optionsJSON: options });
    const data = (await platformApi.post("/auth/step-up/security-key", { response })).data;
    if (data.token) setToken(data.token);
    return data;
  }

  /** Loads the signed-in account. Returns null (and forgets the session) if it's no longer valid. */
  async function loadMe() {
    if (!token.value) return null;
    try {
      me.value = (await platformApi.get("/auth/me")).data;
      meLoadedAt = Date.now();
      return me.value;
    } catch (e) {
      if ([401, 403].includes(e.response?.status)) clear();
      throw e;
    }
  }

  /** New recovery codes (needs a current authenticator code). -> { recoveryCodes, recoveryCodesLeft } */
  async function regenerateRecoveryCodes(code) {
    const data = (await platformApi.post("/auth/recovery-codes", { code })).data;
    if (me.value) me.value = { ...me.value, recoveryCodesLeft: data.recoveryCodesLeft };
    return data;
  }

  async function logout() {
    try {
      if (token.value) await platformApi.post("/auth/logout");
    } finally {
      clear();
    }
  }

  return { token, me, meAge, isSignedIn, isOwner, permissions, can, clear, login, startSetup, confirmSetup, verify, useRecoveryCode, verifyWithSecurityKey, acknowledgeRecoveryCodes, stepUp, stepUpWithSecurityKey, regenerateRecoveryCodes, loadMe, logout };
});
