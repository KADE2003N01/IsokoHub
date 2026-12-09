// Admin Portal session state. Separate from the shop auth store: signing in here never
// signs anyone in to the marketplace, and the reverse.
// What the portal shows is decided by `me` from the server; the server enforces every rule.
import { ref, computed } from "vue";
import { defineStore } from "pinia";
import platformApi, { readPlatformToken, writePlatformToken } from "../lib/platformApi.js";

export const usePlatformStore = defineStore("platform", () => {
  const token = ref(readPlatformToken());
  const me = ref(null);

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
  async function startSetup(ticket) {
    return (await platformApi.post("/auth/2fa/setup", { ticket })).data;
  }
  /** -> { destination, recoveryCodes } (signed in) */
  async function confirmSetup(ticket, code) {
    const data = (await platformApi.post("/auth/2fa/confirm", { ticket, code })).data;
    setToken(data.token);
    await loadMe();
    return data;
  }
  async function verify(ticket, code) {
    const data = (await platformApi.post("/auth/2fa/verify", { ticket, code })).data;
    setToken(data.token);
    await loadMe();
    return data;
  }
  async function useRecoveryCode(ticket, code) {
    const data = (await platformApi.post("/auth/recovery", { ticket, code })).data;
    setToken(data.token);
    await loadMe();
    return data;
  }

  /** Loads the signed-in account. Returns null (and forgets the session) if it's no longer valid. */
  async function loadMe() {
    if (!token.value) return null;
    try {
      me.value = (await platformApi.get("/auth/me")).data;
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

  return { token, me, isSignedIn, isOwner, permissions, can, clear, login, startSetup, confirmSetup, verify, useRecoveryCode, regenerateRecoveryCodes, loadMe, logout };
});
