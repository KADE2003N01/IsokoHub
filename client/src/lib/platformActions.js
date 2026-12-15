// One way to perform an Admin Portal change from any page:
//
//   const data = await runAction({
//     title: "Suspend customer", body: "…", danger: true,
//     reason: true,                       // ask for a reason (recorded in the audit log)
//     fields: [{ key: "resolution", label: "Resolution", type: "textarea", required: true }],
//     request: (values) => platformApi.post(`/customers/${id}/suspend`, values),
//   });                                   // -> response data, or null if cancelled
//
// The dialog stays open on errors and shows the server's message. When the server answers
// STEP_UP_REQUIRED (two-factor older than 10 minutes) it asks for a fresh code (or a security
// key) and retries once. Nothing here decides who may do what: the server checks every request.
import { ref } from "vue";

export const actionState = ref(null);
/** Window event sent after an action succeeds (the bell uses it to refresh its list soon). */
export const PLATFORM_ACTION_DONE = "isokohub:platform-action-done";
export const stepUpState = ref(null);

export function runAction(options) {
  actionState.value?.resolve(null);
  return new Promise((resolve) => {
    actionState.value = { confirmLabel: "Confirm", reason: true, danger: false, fields: [], ...options, resolve };
  });
}

/**
 * Asks for two-factor. `info` comes from the server's STEP_UP_REQUIRED answer: { kind,
 * kindLabel, always, hours }. Resolves true when that kind was unlocked (or confirmed).
 */
export function requestStepUp(info = {}) {
  stepUpState.value?.resolve(false);
  return new Promise((resolve) => {
    stepUpState.value = { ...info, resolve };
  });
}

/** Runs `fn`; on STEP_UP_REQUIRED asks for fresh two-factor and runs it once more. */
export async function withStepUp(fn) {
  try {
    return await fn();
  } catch (e) {
    const d = e?.response?.data;
    if (d?.code !== "STEP_UP_REQUIRED") throw e;
    if (!(await requestStepUp({ kind: d.kind || null, kindLabel: d.kindLabel || "", always: !!d.always, hours: d.hours || null }))) throw Object.assign(new Error("cancelled"), { cancelled: true });
    return fn();
  }
}

export const platformError = (e, fallback = "Something went wrong. Please try again.") =>
  !e?.response ? "Can't reach the server. Check your connection and try again." : e.response.status >= 500 ? fallback : e.response.data?.error || fallback;
