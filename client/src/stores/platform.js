// Admin Portal session state. Separate from the shop auth store: signing in here never
// signs anyone in to the marketplace, and the reverse.
// What the portal shows is decided by `me` from the server; the server enforces every rule.
import { ref, computed, watch } from "vue";
import { defineStore } from "pinia";
import { startAuthentication } from "@simplewebauthn/browser";
import platformApi, { readPlatformToken, writePlatformToken } from "../lib/platformApi.js";
import { startPresence } from "../lib/presence.js";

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
  /** Kinds of sensitive action unlocked right now: [{ kind, label, until }] (server-computed). */
  const unlocks = ref([]);
  const setUnlocks = (list) => (unlocks.value = Array.isArray(list) ? list : []);

  function setToken(t) {
    token.value = t;
    writePlatformToken(t);
  }
  // Presence (online status): beats while this tab has a portal session.
  let stopPresence = null;
  watch(
    () => (token.value && me.value?.user?.id ? `${me.value.user.id}:${token.value}` : null),
    (key) => {
      stopPresence?.();
      stopPresence = null;
      if (!key) return;
      const auth = { headers: { Authorization: `Bearer ${token.value}` } };
      stopPresence = startPresence({ channel: "PLATFORM", userId: me.value.user.id, send: (path, body) => platformApi.post(path, body, auth).then((r) => r.data) });
    },
  );

  function clear() {
    stopPresence?.();
    stopPresence = null;
    token.value = null;
    me.value = null;
    unlocks.value = [];
    writePlatformToken(null);
  }

  // ── Sign-in steps. The ticket stays in memory only (never stored). ──
  /** -> { step: "setup" | "verify", ticket } */
  /**
   * Password step. Usually answers { step, ticket } (code next). When the owner turned off the
   * code requirement for this role (or the account's 2FA is temporarily suspended) it answers with
   * a session straight away ({ token, destination, passwordOnly | temporaryTwoFactorSuspension }):
   * that session is kept like one from the code step.
   */
  async function login(email, password) {
    return signedIn((await platformApi.post("/auth/login", { email, password })).data);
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
  /**
   * Two-factor for a sensitive action: an authenticator code, or a security key. `kind` is the
   * kind of action being unlocked (from the server's STEP_UP_REQUIRED answer); that kind stays
   * unlocked for the set time, other kinds still ask.
   */
  async function stepUp(code, kind = null) {
    const data = (await platformApi.post("/auth/step-up", { code, ...(kind && { kind }) })).data;
    if (data.token) setToken(data.token);
    if (data.unlocks) setUnlocks(data.unlocks);
    return data;
  }
  async function stepUpWithSecurityKey(kind = null) {
    const { options } = (await platformApi.post("/auth/step-up/security-key/options")).data;
    const response = await startAuthentication({ optionsJSON: options });
    const data = (await platformApi.post("/auth/step-up/security-key", { response, ...(kind && { kind }) })).data;
    if (data.token) setToken(data.token);
    if (data.unlocks) setUnlocks(data.unlocks);
    return data;
  }
  /** "Lock now": every unlocked kind of action asks for two-factor again. */
  async function lock() {
    const data = (await platformApi.post("/auth/lock")).data;
    if (data.token) setToken(data.token);
    setUnlocks([]);
    return data;
  }

  /** Loads the signed-in account. Returns null (and forgets the session) if it's no longer valid. */
  let meLoading = null; // one /auth/me at a time: concurrent callers share the request in flight
  function loadMe() {
    if (!token.value) return Promise.resolve(null);
    meLoading ??= (async () => {
      try {
        me.value = (await platformApi.get("/auth/me")).data;
        setUnlocks(me.value?.unlocks);
        meLoadedAt = Date.now();
        return me.value;
      } catch (e) {
        if ([401, 403].includes(e.response?.status)) clear();
        throw e;
      } finally {
        meLoading = null;
      }
    })();
    return meLoading;
  }

  /** New recovery codes (needs a current authenticator code). -> { recoveryCodes, recoveryCodesLeft } */
  async function regenerateRecoveryCodes(code) {
    const data = (await platformApi.post("/auth/recovery-codes", { code })).data;
    if (me.value) me.value = { ...me.value, recoveryCodesLeft: data.recoveryCodesLeft };
    return data;
  }

  async function logout() {
    try {
      const stop = stopPresence;
      stopPresence = null;
      await stop?.({ end: true }); // never throws
      if (token.value) await platformApi.post("/auth/logout");
    } finally {
      clear();
    }
  }

  return { token, me, meAge, isSignedIn, isOwner, permissions, can, clear, login, startSetup, confirmSetup, verify, useRecoveryCode, verifyWithSecurityKey, acknowledgeRecoveryCodes, stepUp, stepUpWithSecurityKey, lock, unlocks, regenerateRecoveryCodes, loadMe, logout };
});
