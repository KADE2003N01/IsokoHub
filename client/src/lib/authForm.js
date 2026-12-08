// Small helpers shared by the sign-in, sign-up and password pages.
// The server re-checks everything (server/src/utils/validation.js); these only give
// instant feedback with the same wording, so the user never sees two styles of message.
import { nextTick } from "vue";

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX_BYTES = 72;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "" when fine, otherwise the message to show. */
export function emailProblem(value) {
  const email = String(value ?? "").trim();
  if (!email) return "Email is required";
  if (!EMAIL_PATTERN.test(email)) return "Enter a valid email address, like name@example.com";
  return "";
}

/** Rules for a NEW password (sign-up, reset). */
export function newPasswordProblem(value) {
  if (!value) return "Password is required";
  if (value.length < PASSWORD_MIN) return `Password must be at least ${PASSWORD_MIN} characters`;
  if (new TextEncoder().encode(value).length > PASSWORD_MAX_BYTES) return "Password is too long (72 characters maximum)";
  return "";
}

// Phones and tablets: focusing a field on page load pops the on-screen keyboard over
// the page before the user has even seen it, so only focus there after a user action.
const touchFirst = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

/**
 * Moves focus to the field with this id once the DOM has updated.
 * onPageLoad: true for the first field of a freshly opened page (skipped on touch screens).
 * select: true to select the current text, so retyping replaces it (e.g. a wrong code).
 */
export function focusField(id, { onPageLoad = false, select = false } = {}) {
  if (onPageLoad && touchFirst()) return;
  nextTick(() => {
    const el = document.getElementById(id);
    if (!el || el.disabled) return;
    el.focus({ preventScroll: onPageLoad });
    if (select) el.select?.();
  });
}
