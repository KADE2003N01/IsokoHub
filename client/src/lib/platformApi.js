// HTTP client for the Admin Portal API (/api/v1/platform). Completely separate from the
// shop client (composables/useApi.js): it never sends the customer/vendor token, and the
// shop client never sends this one.
//
// The platform session lives in sessionStorage: it ends when the tab is closed, and the
// server also ends it after 8 hours, on sign-out, password change or suspension.
import axios from "axios";
import { API_BASE_URL } from "./urls.js";

export const PLATFORM_TOKEN_KEY = "isoko-platform-session";

export const readPlatformToken = () => {
  try {
    return sessionStorage.getItem(PLATFORM_TOKEN_KEY);
  } catch {
    return null;
  }
};
export const writePlatformToken = (token) => {
  try {
    if (token) sessionStorage.setItem(PLATFORM_TOKEN_KEY, token);
    else sessionStorage.removeItem(PLATFORM_TOKEN_KEY);
  } catch {
    /* storage unavailable: the session simply won't survive a reload */
  }
};

const platformApi = axios.create({ baseURL: `${API_BASE_URL}/platform` });

platformApi.interceptors.request.use((config) => {
  const token = readPlatformToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

platformApi.interceptors.response.use(
  (r) => r,
  async (error) => {
    const code = error.response?.data?.code;
    const hadSession = !!error.config?.headers?.Authorization;
    // The session ended (expired, signed out elsewhere, password changed) or access was
    // suspended/revoked: forget it and go back to the portal sign-in page.
    if (hadSession && (code === "PLATFORM_SESSION_INVALID" || code === "PLATFORM_ACCESS_DISABLED")) {
      writePlatformToken(null);
      const [{ usePlatformStore }, { default: router }] = await Promise.all([import("../stores/platform.js"), import("../router/index.js")]);
      usePlatformStore().clear();
      const here = router.currentRoute.value;
      if (here.matched.length && here.name !== "admin-login") {
        router.replace({ name: "admin-login", query: { notice: code === "PLATFORM_ACCESS_DISABLED" ? "disabled" : "expired" } });
      }
    }
    return Promise.reject(error);
  },
);

export default platformApi;
