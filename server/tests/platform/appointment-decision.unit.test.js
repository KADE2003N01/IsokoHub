// DB-free checks for the pending appointment decision helpers (Stage 3).
import test from "node:test";
import assert from "node:assert/strict";
import { isApplicantEmailReuse, shapeAppointmentDecision, decisionSnapshot, onboardingInput, DECISION_FIELDS } from "../../src/platform/recruitment/appointmentDecision.js";

const decidedAt = new Date("2026-12-12T10:00:00Z");
const row = (over = {}) => ({
  id: 7,
  status: "ACCEPTED",
  appointment_decided_at: decidedAt,
  appointment_decided_by_id: 1,
  appointment_decided_by: { id: 1, name: "Owner" },
  appointment_reason: "Strong interview",
  appointment_responsibility_keys: ["customer_support"],
  ...over,
});

test("a work email equal to the applicant's account email is refused (case and spaces ignored)", () => {
  assert.equal(isApplicantEmailReuse("Jane@Example.com", " jane@example.com "), true);
  assert.equal(isApplicantEmailReuse("jane.staff@isokohub.com", "jane@example.com"), false);
  assert.equal(isApplicantEmailReuse("", "jane@example.com"), false);
  assert.equal(isApplicantEmailReuse("jane@example.com", null), false);
});

test("owner sees the full pending decision; raw columns are removed", () => {
  const a = shapeAppointmentDecision(row(), true);
  assert.deepEqual(a.appointment_decision, { pending: true, decidedAt, decidedBy: { id: 1, name: "Owner" }, reason: "Strong interview", responsibilityKeys: ["customer_support"] });
  for (const k of DECISION_FIELDS) assert.equal(k in a, false, k);
});

test("non-owner staff only learn that a decision is pending (no reason or responsibilities)", () => {
  const a = shapeAppointmentDecision(row(), false);
  assert.deepEqual(a.appointment_decision, { pending: true, decidedAt });
  assert.equal(JSON.stringify(a).includes("Strong interview"), false);
});

test("no decision, or the application moved on: appointment_decision is null", () => {
  assert.equal(shapeAppointmentDecision(row({ appointment_decided_at: null, appointment_reason: null, appointment_responsibility_keys: [] }), true).appointment_decision, null);
  // Once onboarding starts the saved values stay as history but are no longer "pending".
  const moved = shapeAppointmentDecision(row({ status: "ONBOARDING" }), true);
  assert.equal(moved.appointment_decision, null);
  assert.equal("appointment_reason" in moved, false);
});

test("decisionSnapshot gives the previous values for the audit log", () => {
  assert.deepEqual(decisionSnapshot(row()), { reason: "Strong interview", responsibilities: ["customer_support"] });
  assert.equal(decisionSnapshot(row({ appointment_decided_at: null })), null);
  assert.equal(decisionSnapshot(null), null);
});

test("starting onboarding reuses the pending reason and responsibilities unless new ones are given", () => {
  const pending = { reason: "Strong interview", responsibilities: ["customer_support"] };
  const base = { platformEmail: "jane.staff@isokohub.com" };
  assert.deepEqual(onboardingInput(base, pending), { ...base, reason: "Strong interview", responsibilities: ["customer_support"] });
  assert.deepEqual(onboardingInput({ ...base, reason: "Updated reason", responsibilities: ["content"] }, pending), { ...base, reason: "Updated reason", responsibilities: ["content"] });
  assert.equal(onboardingInput({ ...base, reason: "   " }, pending).reason, "Strong interview");
  // No pending decision: input passes through unchanged (appoint() validates the reason).
  assert.deepEqual(onboardingInput({ ...base, reason: "Offer accepted" }, null), { ...base, reason: "Offer accepted", responsibilities: undefined });
  // The work email is never filled in from anything else.
  assert.equal(onboardingInput({}, pending).platformEmail, undefined);
});
