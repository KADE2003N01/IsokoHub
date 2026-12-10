// Personal-data masking and the owner-only reveal in the terminal. No database: every database
// call is a stub, and DATABASE_URL points at a closed local port so nothing could reach one.
import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(process.env, {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://unit:unit@127.0.0.1:9/unit_privacy",
  DIRECT_URL: "postgresql://unit:unit@127.0.0.1:9/unit_privacy",
  JWT_SECRET: "j".repeat(40),
  PLATFORM_SECRET_KEY: "p".repeat(40),
  PLATFORM_JWT_SECRET: "q".repeat(40),
  BREVO_API_KEY: "",
  BREVO_SENDER_EMAIL: "",
  GOOGLE_CLIENT_ID: "",
  GOOGLE_CLIENT_SECRET: "",
});

const { masked, run, table, cards, grid, COMMANDS } = await import("../../scripts/ops/cli.js");
const { revealScope, authorizeTerminalReveal, REVEAL_PERMISSION, REVEAL_ACTION, maskIp, maskAddress } = await import("../../src/platform/privacy.js");
const { OWNER_ONLY, resolvePermissions } = await import("../../src/platform/permissions.js");
const { terminalActor } = await import("../../src/platform/actors.js");

const PERSON = {
  id: 7,
  name: "Jane Uwase",
  email: "jane.uwase@example.test",
  phone: "+250788123456",
  address: "KG 11 Ave, house 42, Kigali",
  pendingEmail: "jane.new@example.test",
  ip: "196.12.40.7",
  application: { id: 3, alternativePhone: "+250722000111" },
};
const SECRETS = {
  password_hash: "$2b$12$abcdefghijklmnopqrstuv",
  totp_secret_enc: "enc:secret-value",
  token: "jwt.token.value",
  ticket: "ticket-value",
  manualKey: "JBSWY3DPEHPK3PXP",
  recoveryCodes: ["abcde-fghij"],
  code_hash: "hash-value",
  resetToken: "reset-value",
  webauthn_challenge: "challenge-value",
};
const PRIVATE_VALUES = [PERSON.email, PERSON.phone, PERSON.address, PERSON.pendingEmail, PERSON.ip, PERSON.application.alternativePhone];
const SECRET_VALUES = ["abcdefghijklmnopqrstuv", "secret-value", "jwt.token.value", "ticket-value", "JBSWY3DPEHPK3PXP", "abcde-fghij", "hash-value", "reset-value", "challenge-value"];

test("personal data is masked by default", () => {
  const out = JSON.stringify(masked({ customer: PERSON }, false));
  for (const v of PRIVATE_VALUES) assert.ok(!out.includes(v), `masked output must not contain ${v}`);
  assert.match(out, /ja\*\*\*@ex\*\*\*\.test/);
  assert.match(out, /\*+456/);
  assert.equal(maskIp("196.12.40.7"), "196.12.*.*");
  assert.ok(!maskAddress(PERSON.address).includes("house 42"));
  assert.ok(out.includes("Jane Uwase"), "names stay visible");
});

test("a reveal shows personal data, but secrets stay hidden even then", () => {
  const out = JSON.stringify(masked({ ...PERSON, ...SECRETS }, true));
  for (const v of PRIVATE_VALUES.slice(0, 5)) assert.ok(out.includes(v), `revealed output should contain ${v}`);
  for (const v of SECRET_VALUES) assert.ok(!out.includes(v), `a secret must never be shown: ${v}`);
});

test("counts and yes/no flags about secrets are shown (they are not secrets)", () => {
  const out = masked({ recoveryCodesLeft: 4, securityKeys: 1, hasPassword: true, recoveryCodesAcknowledged: false, recoveryCodes: ["x"] }, false);
  assert.equal(out.recoveryCodesLeft, 4);
  assert.equal(out.hasPassword, true);
  assert.equal(out.recoveryCodesAcknowledged, false);
  assert.equal(out.recoveryCodes, "[redacted]");
});

test("revealScope names categories and records, never values", () => {
  const scope = revealScope({ items: [PERSON, { id: 8, name: "No contact", email: null }] });
  assert.deepEqual(scope.categories, ["address", "email", "ip", "phone"]);
  assert.deepEqual(scope.records.sort(), ["3", "7"]);
  const text = JSON.stringify(scope);
  for (const v of PRIVATE_VALUES) assert.ok(!text.includes(v));
});

test("the reveal permission is owner-only and can never be granted", () => {
  assert.equal(REVEAL_PERMISSION, "personal_data.reveal");
  assert.ok(OWNER_ONLY.includes(REVEAL_PERMISSION));
  assert.throws(() => resolvePermissions({ list: [REVEAL_PERMISSION] }), /owner only/);
});

// ── authorizeTerminalReveal: the owner code check and the audit record ──
function fakeDb() {
  const rows = [];
  return { rows, auditLog: { create: async ({ data }) => (rows.push(data), data) } };
}
const OWNER = { id: 1, email: "owner@example.test" };
const scope = { categories: ["email", "phone"], records: ["7"], recordCount: 1 };

test("a wrong owner code: refused, nothing recorded", async () => {
  const db = fakeDb();
  const ownerTerminalActor = async () => {
    throw Object.assign(new Error("That code isn't right."), { statusCode: 401 });
  };
  await assert.rejects(authorizeTerminalReveal({ operator: "Jane Owner", ownerCode: "000000", command: "customer:show", scope }, { ownerTerminalActor, db }), /isn't right/);
  assert.equal(db.rows.length, 0);
});

test("without owner verification (an administrator or anyone else at the terminal): refused", async () => {
  const db = fakeDb();
  const ownerTerminalActor = async ({ operator }) => terminalActor(operator); // not owner-verified
  await assert.rejects(authorizeTerminalReveal({ operator: "Some Admin", ownerCode: "123456", command: "customer:list", scope }, { ownerTerminalActor, db }), /owner/i);
  assert.equal(db.rows.length, 0);
});

test("the owner's code: one audit record with categories and records, no values", async () => {
  const db = fakeDb();
  const ownerTerminalActor = async ({ operator }) => terminalActor(operator, { owner: OWNER });
  await authorizeTerminalReveal({ operator: "Jane Owner", ownerCode: "123456", command: "customer:show", scope }, { ownerTerminalActor, db });
  assert.equal(db.rows.length, 1);
  const row = db.rows[0];
  assert.equal(row.action, REVEAL_ACTION);
  assert.equal(row.actor_id, OWNER.id);
  assert.equal(row.actor_role, "PLATFORM_OWNER");
  assert.match(row.actor_label, /terminal: Jane Owner/);
  assert.deepEqual(row.details.categories, ["email", "phone"]);
  assert.deepEqual(row.details.records, ["7"]);
  assert.equal(row.details.permission, REVEAL_PERMISSION);
  const text = JSON.stringify(row);
  assert.ok(!text.includes("123456"), "the owner code is never recorded");
  for (const v of PRIVATE_VALUES) assert.ok(!text.includes(v));
});

test("a failed audit write blocks the reveal", async () => {
  const db = { auditLog: { create: async () => { throw new Error("database refused"); } } };
  const ownerTerminalActor = async ({ operator }) => terminalActor(operator, { owner: OWNER });
  await assert.rejects(authorizeTerminalReveal({ operator: "Jane Owner", ownerCode: "123456", command: "customer:show", scope }, { ownerTerminalActor, db }));
});

// ── The CLI runner: --show-private ──
function harness({ isTTY = true, answers = ["Jane Owner"], hidden = ["123456"], reveal = async () => {} } = {}) {
  const io = { out: "", err: "", asked: [], isTTY, columns: undefined };
  io.print = (s) => (io.out += `${s}\n`);
  io.error = (s) => (io.err += `${s}\n`);
  io.progress = (s) => (io.err += `${s}\n`);
  io.ask = async (q) => (io.asked.push(q), answers.shift() ?? "");
  io.askHidden = async (q) => (io.asked.push(q), hidden.shift() ?? "");
  const calls = [];
  const deps = {
    svc: { customers: { get: async () => ({ customer: { ...PERSON, password_hash: SECRETS.password_hash } }) } },
    hostLabel: () => "unit-test",
    preflight: async () => {},
    verifyReadOnly: async () => true,
    assertOwnerReady: async () => {},
    ownerTerminalActor: async () => {
      throw new Error("not used");
    },
    authorizeReveal: async (request) => {
      calls.push(request);
      return reveal(request);
    },
  };
  return { io, deps, calls };
}

test("read command, no flag: masked, no prompt, no audit", async () => {
  const h = harness();
  assert.equal(await run(["customer:show", "--id", "7", "--json"], h.io, h.deps), 0);
  for (const v of PRIVATE_VALUES.slice(0, 5)) assert.ok(!h.io.out.includes(v));
  assert.equal(h.calls.length, 0);
  assert.equal(h.io.asked.length, 0);
});

for (const flag of ["--show-private", "--show-email"]) {
  test(`${flag} with the owner's code: revealed after the audit, secrets still hidden`, async () => {
    const h = harness();
    assert.equal(await run(["customer:show", "--id", "7", "--json", flag], h.io, h.deps), 0, h.io.err);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].command, "customer:show");
    assert.equal(h.calls[0].operator, "Jane Owner");
    assert.ok(h.calls[0].scope.categories.includes("email"));
    const request = JSON.stringify(h.calls[0].scope);
    for (const v of PRIVATE_VALUES) assert.ok(!request.includes(v), "the audit request carries no values");
    assert.ok(h.io.out.includes(PERSON.email) && h.io.out.includes(PERSON.phone));
    assert.ok(!h.io.out.includes("abcdefghijklmnopqrstuv"), "the password hash is never printed");
  });
}

test("--show-private with a wrong code: exit 1, nothing unmasked printed", async () => {
  const h = harness({ reveal: async () => { throw Object.assign(new Error("That code isn't right."), { statusCode: 401 }); } });
  assert.equal(await run(["customer:show", "--id", "7", "--show-private"], h.io, h.deps), 1);
  for (const v of PRIVATE_VALUES) assert.ok(!h.io.out.includes(v));
  assert.match(h.io.err, /isn't right/);
});

test("--show-private without a terminal: refused before any prompt", async () => {
  const h = harness({ isTTY: false });
  assert.equal(await run(["customer:show", "--id", "7", "--show-private"], h.io, h.deps), 1);
  assert.equal(h.calls.length, 0);
  assert.equal(h.io.asked.length, 0);
  for (const v of PRIVATE_VALUES) assert.ok(!h.io.out.includes(v));
});

test("--show-private on a write command: refused, nothing run", async () => {
  const h = harness();
  assert.equal(await run(["customer:suspend", "--id", "7", "--show-private"], h.io, h.deps), 1);
  assert.match(h.io.err, /read commands only/);
  assert.equal(h.io.asked.length, 0);
});

test("the reveal never offers a way around the owner code (no name, no reveal)", async () => {
  const h = harness({ answers: [""] });
  assert.equal(await run(["customer:show", "--id", "7", "--show-private"], h.io, h.deps), 1);
  assert.equal(h.calls.length, 0);
});

// ── Layout ──
test("tables have borders; too-wide tables become cards; --layout forces either", () => {
  const rows = [{ id: 1, name: "A", note: "x".repeat(30) }];
  const cols = [["ID", (r) => r.id], ["Name", (r) => r.name], ["Note", (r) => r.note]];
  assert.match(table(rows, cols), /┌─+┬/);
  assert.match(cards(rows, cols, () => "Rec"), /┌─ Rec/);
  assert.match(grid(rows, cols, { width: 20, opts: {} }), /Shown as cards/);
  assert.match(grid(rows, cols, { width: 20, opts: { layout: "table" } }), /┬/);
  assert.match(grid(rows, cols, { width: 500, opts: {} }), /┬/);
  assert.throws(() => grid(rows, cols, { opts: { layout: "nope" } }), /--layout/);
});

test("the new commands are registered and read-only", () => {
  for (const name of ["admin:journey", "recruitment:pipeline", "owner:list"]) {
    assert.ok(COMMANDS[name], `${name} registered`);
    assert.equal(COMMANDS[name].kind, "read");
  }
});

test("ID numbers show only their last three characters", async () => {
  const { maskValue } = await import("../../src/platform/privacy.js");
  assert.equal(maskValue("idNumber", "1 1990 8 0012345 0 12"), "***012");
  assert.equal(maskValue("idNumber", "AB"), "***");
});
