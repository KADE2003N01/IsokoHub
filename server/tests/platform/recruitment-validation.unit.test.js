import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applicationSnapshot,
  mapApplicationUploads,
  validateApplicationStatement,
} from "../../src/recruitment/applicationValidation.js";

const futureDate = new Date(Date.now() + 86400000 * 10).toISOString().slice(0, 10);
const account = { id: 21, name: "Marketplace Display Name", email: "applicant@example.test", role: "CUSTOMER" };
const vacancy = { allow_immediate_availability: false };
const validInput = {
  legalName: "Anne-Marie O'Neil",
  phone: "+250 788 123 456",
  alternativePhone: "",
  country: "Rwanda",
  city: "Kigali",
  employmentStatus: "EMPLOYED",
  educationLevel: "Bachelor's degree",
  institution: "University of Rwanda",
  fieldOfStudy: "Business",
  experienceYears: 2,
  experienceSummary: "Two years supporting customers and resolving service issues.",
  skills: ["Customer support", "Writing"],
  softSkills: ["Communication", "Teamwork"],
  profileLinks: ["https://example.test/portfolio"],
  availableFrom: futureDate,
  availableImmediately: false,
  declaration: true,
};
const file = (fieldname) => ({ fieldname, originalname: `${fieldname}.pdf` });

test("application snapshots keep the legal name separate from account identity", () => {
  const data = applicationSnapshot(validInput, account, vacancy);
  assert.equal(data.legalName, "Anne-Marie O'Neil");
  assert.deepEqual(data.accountIdentity, {
    userId: 21,
    displayName: "Marketplace Display Name",
    email: "applicant@example.test",
    role: "CUSTOMER",
  });
  assert.equal(data.country, "Rwanda");
  assert.equal(data.city, "Kigali");
  assert.equal(data.alternativePhone, null);
  assert.equal(data.employmentStatus, "EMPLOYED");
  assert.deepEqual(data.profileLinks, ["https://example.test/portfolio"]);
});

test("application validation rejects invalid personal, employment and availability data", () => {
  for (const [field, value] of [
    ["legalName", "Candidate 123"],
    ["phone", "abc"],
    ["country", "Rwanda 123"],
    ["city", ""],
    ["employmentStatus", "OTHER_VALUE"],
    ["availableFrom", "2000-01-01"],
  ]) {
    assert.throws(() => applicationSnapshot({ ...validInput, [field]: value }, account, vacancy), { code: "VALIDATION" }, field);
  }
  assert.throws(
    () => applicationSnapshot({ ...validInput, employmentStatus: "OTHER" }, account, vacancy),
    { code: "VALIDATION" },
    "Other requires an explanation",
  );
  assert.throws(
    () => applicationSnapshot({ ...validInput, availableImmediately: true, availableFrom: "" }, account, vacancy),
    { code: "VALIDATION" },
    "immediate availability must be allowed by the vacancy",
  );
  const immediate = applicationSnapshot(
    { ...validInput, availableImmediately: true, availableFrom: "" },
    account,
    { allow_immediate_availability: true },
  );
  assert.equal(immediate.availableFrom, null);
  assert.equal(immediate.availableImmediately, true);
});

test("optional links and the long application statement are validated without reducing capacity", () => {
  const data = applicationSnapshot({ ...validInput, profileLinks: [] }, account, vacancy);
  assert.deepEqual(data.profileLinks, []);
  assert.equal(validateApplicationStatement("A sufficiently detailed application statement.").length > 30, true);
  assert.equal(validateApplicationStatement("A".repeat(6000)).length, 6000);
  assert.throws(() => validateApplicationStatement("too short"), { code: "VALIDATION" });
  assert.throws(() => validateApplicationStatement("A".repeat(6001)), { code: "VALIDATION" });
});

test("uploads require one CV and exactly one file for each stable vacancy requirement", () => {
  const requirements = [{ id: 41, label: "References" }, { id: 42, label: "Academic certificate" }];
  const mapped = mapApplicationUploads([
    file("cv"),
    file("requirement_41"),
    file("requirement_42"),
    file("optional_PORTFOLIO"),
  ], requirements);
  assert.equal(mapped.length, 4);
  assert.equal(mapped.find((item) => item.requirementId === 41).requirementLabel, "References");
  assert.equal(mapped.find((item) => item.category === "PORTFOLIO").kind, "SUPPORTING");
  assert.throws(() => mapApplicationUploads([file("cv"), file("requirement_41")], requirements), { code: "VALIDATION" });
  assert.throws(() => mapApplicationUploads([file("cv"), file("requirement_41"), file("requirement_41"), file("requirement_42")], requirements), { code: "VALIDATION" });
  assert.throws(() => mapApplicationUploads([file("cv"), file("requirement_999")], requirements), { code: "VALIDATION" });
  assert.throws(() => mapApplicationUploads([file("cv"), file("supportingDocuments")], []), { code: "VALIDATION" });
});
