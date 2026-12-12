// Recruitment applications search box: the Prisma `where` it builds. No database is touched:
// applicationSearch.js is pure and imports nothing but the Account ID parser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applicationSearchWhere, parseApplicationId, searchTerm, SEARCH_MAX } from "../../src/platform/recruitment/applicationSearch.js";

const text = (s) => ({ contains: s, mode: "insensitive" });

test("an empty or missing search adds no condition", () => {
  for (const q of [undefined, null, "", "   ", 42, {}, ["x"]]) assert.deepEqual(applicationSearchWhere(q), {}, String(q));
});

test("text matches name and account email (via CandidateProfile → User) and vacancy title", () => {
  const { OR } = applicationSearchWhere("  Alice@Example.test ");
  assert.deepEqual(OR, [
    { candidate: { user: { name: text("Alice@Example.test") } } },
    { candidate: { user: { email: text("Alice@Example.test") } } },
    { vacancy: { title: text("Alice@Example.test") } },
  ]);
  // Never the snapshot copy inside application_data.
  assert.ok(!JSON.stringify(OR).includes("application_data"));
});

test("an eight-digit Account ID matches the applicant's account exactly", () => {
  const { OR } = applicationSearchWhere("4827-1639");
  assert.ok(OR.some((c) => c.candidate?.user?.user_ref === "48271639"));
});

test("APP-000123, app-123 and a bare number match the application id", () => {
  for (const q of ["APP-000123", "app-123", "APP 123", "123", "000123"]) {
    assert.ok(applicationSearchWhere(q).OR.some((c) => c.id === 123), q);
  }
  assert.equal(parseApplicationId("APP-"), null);
  assert.equal(parseApplicationId("APP-0"), null);
  assert.equal(parseApplicationId("12a"), null);
  assert.equal(parseApplicationId("9999999999"), null, "beyond PostgreSQL integer → no id clause (no database error)");
});

test("an eight-digit number is tried as both Account ID and application id", () => {
  const { OR } = applicationSearchWhere("48271639");
  assert.ok(OR.some((c) => c.candidate?.user?.user_ref === "48271639"));
  assert.ok(OR.some((c) => c.id === 48271639));
});

test("search text is trimmed and capped", () => {
  assert.equal(searchTerm("  hello  "), "hello");
  const long = "a".repeat(SEARCH_MAX + 50);
  assert.equal(searchTerm(long).length, SEARCH_MAX);
  assert.equal(applicationSearchWhere(long).OR[0].candidate.user.name.contains.length, SEARCH_MAX);
});

test("the result is a fresh object the caller may extend with filters", () => {
  const a = applicationSearchWhere("x");
  a.status = "SUBMITTED";
  assert.equal(applicationSearchWhere("x").status, undefined);
  const b = applicationSearchWhere("");
  b.vacancy_id = 3;
  assert.deepEqual(applicationSearchWhere(""), {});
});
