// Pure helpers for the Owner's appointment decision (no database): kept apart so they can be
// unit-tested without a connection. See saveAppointmentDecision() in service.js.
//
// A decision is pending while the application is ACCEPTED and appointment_decided_at is set:
// the Owner decided to appoint, but no IsokoHub work email (and so no platform account,
// invitation or candidate-visible event) exists yet.

export const WORK_EMAIL_IS_ACCOUNT_EMAIL = "The platform (IsokoHub work) email must be a different address from the person's own account email.";

/** True when a proposed platform email is the same address as the person's marketplace account. */
export function isApplicantEmailReuse(platformEmail, accountEmail) {
  if (!platformEmail || !accountEmail) return false;
  return String(platformEmail).trim().toLowerCase() === String(accountEmail).trim().toLowerCase();
}

export const DECISION_FIELDS = ["appointment_decided_at", "appointment_decided_by_id", "appointment_decided_by", "appointment_reason", "appointment_responsibility_keys"];

/** The saved decision (for audit "previous" values), or null when none is pending. */
export const decisionSnapshot = (row) => (row?.appointment_decided_at ? { reason: row.appointment_reason, responsibilities: row.appointment_responsibility_keys || [] } : null);

/**
 * Replaces the raw columns on an application row with `appointment_decision`. Only the Owner
 * sees the reason, responsibilities and who decided; others see that one is pending.
 */
export function shapeAppointmentDecision(a, ownerView) {
  const pending = a.status === "ACCEPTED" && !!a.appointment_decided_at;
  const decision = !pending
    ? null
    : ownerView
      ? { pending: true, decidedAt: a.appointment_decided_at, decidedBy: a.appointment_decided_by || null, reason: a.appointment_reason, responsibilityKeys: a.appointment_responsibility_keys || [] }
      : { pending: true, decidedAt: a.appointment_decided_at };
  for (const k of DECISION_FIELDS) delete a[k];
  a.appointment_decision = decision;
  return a;
}

/**
 * What startOnboarding passes to appoint(): a reason or responsibilities given now win;
 * otherwise those of the pending decision (if any).
 */
export function onboardingInput(input = {}, pending = null) {
  const reason = typeof input.reason === "string" && input.reason.trim() ? input.reason : pending?.reason;
  const given = Array.isArray(input.responsibilities) && input.responsibilities.length ? input.responsibilities : null;
  const responsibilities = given ?? (pending?.responsibilities?.length ? pending.responsibilities : input.responsibilities);
  return { ...input, reason, responsibilities };
}
