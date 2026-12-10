// User Reference parsing (no database): only a well-formed eight-digit reference is recognised.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseUserRef, userRefClauses, USER_REF_PATTERN } from "../../src/platform/userRef.js";

test("accepts eight digits not starting with 0, with optional spaces or a dash", () => {
  assert.equal(parseUserRef("48271639"), "48271639");
  assert.equal(parseUserRef(" 4827 1639 "), "48271639");
  assert.equal(parseUserRef("4827-1639"), "48271639");
  assert.equal(parseUserRef(48271639), "48271639");
});

test("rejects anything else", () => {
  for (const bad of ["", "1234567", "123456789", "01234567", "4827163a", "ref48271639", null, undefined, {}, [], "4827--1639x"]) {
    assert.equal(parseUserRef(bad), null, String(bad));
  }
});

test("search clauses only for a reference, scoped by the caller's path", () => {
  assert.deepEqual(userRefClauses("Jane"), []);
  assert.deepEqual(userRefClauses("123"), []);
  assert.deepEqual(userRefClauses("48271639"), [{ user_ref: "48271639" }]);
  assert.deepEqual(userRefClauses("48271639", (r) => ({ user: { user_ref: r } })), [{ user: { user_ref: "48271639" } }]);
});

test("the pattern matches the database check constraint", () => {
  const sql = require_sql();
  assert.match(sql, /CHECK \("user_ref" ~ '\^\[1-9\]\[0-9\]\{7\}\$'\)/);
  assert.equal(USER_REF_PATTERN.source, "^[1-9][0-9]{7}$");
});

function require_sql() {
  const fs = globalThis.process.getBuiltinModule("node:fs");
  return fs.readFileSync(new URL("../../prisma/migrations/h_user_reference_numbers/migration.sql", import.meta.url), "utf8");
}
