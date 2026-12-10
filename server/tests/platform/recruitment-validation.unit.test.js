import assert from "node:assert/strict";
import { test } from "node:test";
import { GENUINE_STATEMENT } from "./fixtures/statement.js";
import {
  applicationSnapshot,
  mapApplicationUploads,
  validateApplicationStatement,
  countWords,
  countStatementWords,
} from "../../src/recruitment/applicationValidation.js";

const futureDate = new Date(Date.now() + 86400000 * 10).toISOString().slice(0, 10);
const account = { id: 21, name: "Marketplace Display Name", email: "applicant@example.test", role: "CUSTOMER" };
const vacancy = { allow_immediate_availability: false };
const validInput = {
  legalName: "Anne-Marie O'Neil",
  idNumber: "1 1990 8 0012345 0 12",
  contactChannels: ["EMAIL", "PHONE"],
  graduationYear: 2020,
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

const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

test("optional links are optional; the application statement must be 300 to 500 words", () => {
  const data = applicationSnapshot({ ...validInput, profileLinks: [] }, account, vacancy);
  assert.deepEqual(data.profileLinks, []);
  assert.equal(countWords("I'm applying to IsokoHub — customer-support role, 2 years."), 8);
  assert.equal(countWords(validateApplicationStatement(words(300))), 300);
  assert.equal(countWords(validateApplicationStatement(words(500))), 500);
  assert.throws(() => validateApplicationStatement(words(299)), { code: "VALIDATION", message: /300 to 500 words \(yours has 299;/ });
  assert.throws(() => validateApplicationStatement(words(501)), { code: "VALIDATION" });
  assert.throws(() => validateApplicationStatement("too short"), { code: "VALIDATION" });
});

test("the statement rejects obvious padding but accepts genuine writing with links and role terms", () => {
  // Genuine: one link, repeated role words ("support", "customers"), ~340 words.
  assert.ok(validateApplicationStatement(GENUINE_STATEMENT));
  assert.ok(validateApplicationStatement(`${GENUINE_STATEMENT} My portfolio is at https://example.org/me and www.example.net/cv.`));
  // Links don't count as words.
  assert.equal(countStatementWords("See https://example.org/a/b/c?x=1 now"), 2);
  assert.equal(countStatementWords("http://localhost:5173/careers/2#applyhttp://localhost:5173/careers/2#apply"), 0);
  // The real-world case: the same link pasted over and over (glued together, no spaces).
  const link = "http://localhost:5173/careers/2#apply";
  assert.throws(() => validateApplicationStatement(link.repeat(120)), { code: "VALIDATION", message: /links don't count/ });
  assert.throws(() => validateApplicationStatement(`${GENUINE_STATEMENT} ${link} ${link} ${link}`), { code: "VALIDATION", message: /same link/ });
  assert.throws(() => validateApplicationStatement(`${GENUINE_STATEMENT} ${Array.from({ length: 11 }, (_, i) => `https://example.org/${i}`).join(" ")}`), { code: "VALIDATION", message: /at most 10 links/ });
  // The same sentence three times.
  const sentence = " I am a hard working and honest person.";
  assert.throws(() => validateApplicationStatement(GENUINE_STATEMENT + sentence.repeat(3)), { code: "VALIDATION", message: /same sentence/ });
  // Meaningless repetition without punctuation.
  assert.throws(() => validateApplicationStatement("job work job work good ".repeat(70)), { code: "VALIDATION", message: /same few words/ });
  // One word stuffed through otherwise varied text.
  const stuffed = GENUINE_STATEMENT.split(" ").slice(0, 260).map((w, i) => (i % 3 === 0 ? `${w} customer` : w)).join(" ");
  assert.throws(() => validateApplicationStatement(stuffed), { code: "VALIDATION", message: /one word/ });
});

test("ID number is required, cleaned and kept separate from the account", () => {
  const data = applicationSnapshot(validInput, account, vacancy);
  assert.equal(data.idNumber, "1 1990 8 0012345 0 12");
  assert.equal(applicationSnapshot({ ...validInput, idNumber: " pc123456 " }, account, vacancy).idNumber, "PC123456");
  for (const bad of ["", "   ", "1234", "ID#1234567", "<script>"]) {
    assert.throws(() => applicationSnapshot({ ...validInput, idNumber: bad }, account, vacancy), { code: "VALIDATION" }, JSON.stringify(bad));
  }
});

test("institution, graduation year and experience years are required only for the matching statuses", () => {
  const without = (status, field) => ({ ...validInput, employmentStatus: status, [field]: "" });
  for (const s of ["EMPLOYED", "SELF_EMPLOYED", "STUDENT"]) assert.throws(() => applicationSnapshot(without(s, "institution"), account, vacancy), { code: "VALIDATION" }, `institution for ${s}`);
  for (const s of ["UNEMPLOYED"]) assert.equal(applicationSnapshot(without(s, "institution"), account, vacancy).education.institution, null);
  for (const s of ["STUDENT", "EMPLOYED"]) assert.throws(() => applicationSnapshot(without(s, "graduationYear"), account, vacancy), { code: "VALIDATION" }, `graduation year for ${s}`);
  for (const s of ["SELF_EMPLOYED", "UNEMPLOYED"]) assert.equal(applicationSnapshot(without(s, "graduationYear"), account, vacancy).education.graduationYear, null);
  for (const s of ["STUDENT", "EMPLOYED", "SELF_EMPLOYED"]) assert.throws(() => applicationSnapshot(without(s, "experienceYears"), account, vacancy), { code: "VALIDATION" }, `experience for ${s}`);
  assert.equal(applicationSnapshot(without("UNEMPLOYED", "experienceYears"), account, vacancy).experience.years, 0);
  assert.equal(applicationSnapshot({ ...validInput, employmentStatus: "STUDENT", experienceYears: 0 }, account, vacancy).experience.years, 0);
  for (const field of ["fieldOfStudy", "experienceSummary"]) assert.throws(() => applicationSnapshot({ ...validInput, [field]: "" }, account, vacancy), { code: "VALIDATION" }, field);
});

test("uploads require one CV and exactly one file for each stable vacancy requirement", () => {
  const requirements = [{ id: 41, label: "References" }, { id: 42, label: "Academic certificate" }];
  const mapped = mapApplicationUploads([
    file("cv"),
    file("id_document"),
    file("requirement_41"),
    file("requirement_42"),
    file("optional_PORTFOLIO"),
  ], requirements);
  assert.equal(mapped.length, 5);
  assert.equal(mapped.find((item) => item.category === "ID_DOCUMENT").kind, "SUPPORTING");
  assert.equal(mapped.find((item) => item.requirementId === 41).requirementLabel, "References");
  assert.equal(mapped.find((item) => item.category === "PORTFOLIO").kind, "SUPPORTING");
  const id = file("id_document");
  assert.throws(() => mapApplicationUploads([file("cv"), id, file("requirement_41")], requirements), { code: "VALIDATION" });
  assert.throws(() => mapApplicationUploads([file("cv"), id, file("requirement_41"), file("requirement_41"), file("requirement_42")], requirements), { code: "VALIDATION" });
  assert.throws(() => mapApplicationUploads([file("cv"), id, file("requirement_999")], requirements), { code: "VALIDATION" });
  assert.throws(() => mapApplicationUploads([file("cv"), id, file("supportingDocuments")], []), { code: "VALIDATION" });
  assert.throws(() => mapApplicationUploads([file("cv"), id], []), { code: "VALIDATION", message: /at least one supporting document/ });
  assert.equal(mapApplicationUploads([file("cv"), id, file("optional_REFERENCE")], []).length, 3);
  // The ID/passport file is required, exactly once, and does not count as a supporting document.
  assert.throws(() => mapApplicationUploads([file("cv"), file("optional_REFERENCE")], []), { code: "VALIDATION", message: /ID or passport/ });
  assert.throws(() => mapApplicationUploads([file("cv"), id, id, file("optional_REFERENCE")], []), { code: "VALIDATION", message: /only one ID/ });
});

test("the applicant chooses at least one first contact channel: phone and/or email", () => {
  assert.deepEqual(applicationSnapshot(validInput, account, vacancy).contactChannels, ["PHONE", "EMAIL"]);
  assert.deepEqual(applicationSnapshot({ ...validInput, contactChannels: ["EMAIL", "EMAIL"] }, account, vacancy).contactChannels, ["EMAIL"]);
  for (const bad of [undefined, [], ["SMS"], "PHONE"]) {
    assert.throws(() => applicationSnapshot({ ...validInput, contactChannels: bad }, account, vacancy), { code: "VALIDATION" }, JSON.stringify(bad));
  }
});
