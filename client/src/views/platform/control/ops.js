// Shared helpers for the Owner Control Room tabs. Every change goes through runAction (reason,
// server message on error, two-factor when the server asks); success is announced only after the
// server answered, and the view reloads from the server.
import platformApi from "../../../lib/platformApi.js";
import { runAction } from "../../../lib/platformActions.js";
import { useToast } from "../../../composables/useToast.js";

export const api = (path) => `/operations${path}`;

export const bytes = (n) => (n == null ? "—" : n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

/**
 * act({ title, body, danger, fields, path, payload(values), success, reload, confirmLabel })
 * POSTs to /operations<path>. Returns the server's answer, or null if cancelled.
 */
export function useAct() {
  const toast = useToast();
  return async function act({ title, body, danger = false, fields = [], path, payload = (v) => v, success = "Done.", reload, confirmLabel = "Confirm", reason = true }) {
    const res = await runAction({ title, body, danger, fields, reason, confirmLabel, request: (v) => platformApi.post(api(path), payload(v)) });
    if (!res) return null;
    toast.success(typeof success === "function" ? success(res) : success);
    await reload?.();
    return res;
  };
}
