import axios from "axios";
import { API_BASE_URL } from "../lib/urls.js";

const api = axios.create({ baseURL: API_BASE_URL });

api.interceptors.request.use((config) => {
  const token = localStorage.getItem("token");
  if (token) config.headers.Authorization = `Bearer ${token}`;
  // Business staff: which business a /vendor request acts in (the server checks membership).
  const business = localStorage.getItem("isoko-business");
  if (business && token && config.url?.startsWith("/vendor")) config.headers["X-Business-Id"] = business;
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    // A signed-in request was rejected: the session expired or was revoked (for example
    // after a password change on another device). Sign out and go to the login page.
    const hadSession = !!error.config?.headers?.Authorization;
    const isAuthCall = error.config?.url?.startsWith("/auth/") && !error.config.url.startsWith("/auth/me");
    if (error.response?.status === 401 && hadSession && !isAuthCall) {
      const [{ useAuthStore }, { default: router }] = await Promise.all([import("../stores/auth.js"), import("../router/index.js")]);
      useAuthStore().logout();
      const here = router.currentRoute.value;
      // Skip during app start-up (router not ready yet); the route guard handles that case.
      if (here.matched.length && here.name !== "login") router.push({ name: "login", query: { notice: "expired", redirect: here.fullPath } });
    }
    return Promise.reject(error);
  },
);

export function useApi() {
  return api;
}

// Server 5xx codes whose message may be shown as written (fixed text, see the server's AppError calls).
const PUBLIC_5XX = new Set(["ORDERING_PAUSED", "VENDOR_REGISTRATION_CLOSED", "EMAIL_DELIVERY_FAILED", "DEMO_STATUS_UNAVAILABLE"]);

export function errMsg(e, fallback = "Something went wrong. Try again.") {
  if (!e?.response) return "Can't reach the server. Check your connection and try again.";
  // Never show raw server/database failures; the server already hides details, this
  // also covers proxies and gateways (502/503/504) that answer with HTML.
  // Exception: a few deliberate refusals whose server message is a fixed sentence written for
  // people (no paths, settings or command output). Only these codes; every other 5xx stays generic.
  if (e.response.status >= 500) {
    const { error, code } = e.response.data || {};
    if (PUBLIC_5XX.has(code) && typeof error === "string" && error) return error;
    return "Something went wrong on our side. Please try again in a moment.";
  }
  return e.response.data?.error || fallback;
}

export default api;

/** The server's machine-readable reason, e.g. "EMAIL_NOT_VERIFIED", or "". */
export function errCode(e) {
  return e?.response?.data?.code || "";
}
