// The synchronization commands go through the same CLI safety pipeline as every other command:
// read commands use the read-only reader; changes need a terminal, typed confirmation, a name,
// a reason and the Owner's authenticator code. Services are fakes; the pipeline is real.
import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, run, helpText } from "../../scripts/ops/cli.js";
import { terminalActor } from "../../src/platform/actors.js";

function harness({ answers = [], hidden = [], tty = true, svc }) {
  const printed = [], errors = [], calls = [];
  const io = {
    isTTY: tty, columns: 200,
    print: (v) => printed.push(v), progress: () => {}, error: (v) => errors.push(v),
    ask: async () => answers.shift() ?? "", askHidden: async () => hidden.shift() ?? "",
  };
  const deps = {
    svc, hostLabel: () => "test-host",
    preflight: async () => {}, verifyReadOnly: async () => true, assertOwnerReady: async () => {},
    ownerTerminalActor: async ({ operator, ownerCode }) => {
      calls.push({ ownerCode });
      if (ownerCode !== "123456") throw Object.assign(new Error("That authenticator code isn't right. Nothing was changed."), { statusCode: 403 });
      return terminalActor(operator, { owner: { id: 1, name: "Owner" }, host: "test-host" });
    },
  };
  return { io, deps, printed, errors, calls };
}

test("every sync command is registered in the one registry, with help and an area", () => {
  const sync = Object.values(COMMANDS).filter((c) => c.name.startsWith("sync:"));
  assert.ok(sync.length >= 20);
  for (const c of sync) {
    assert.equal(c.area, "Synchronization");
    assert.ok(c.summary.length > 10, c.name);
    if (c.kind !== "read") assert.equal(typeof c.preview, "function", `${c.name} previews its target`);
  }
  assert.match(helpText("sync"), /sync:package:apply .*\[Owner code\]/);
});

test("sync:key:generate needs confirmation, a reason and the Owner code; prints the public key and fingerprint", async () => {
  let received;
  const svc = { sync: { keys: { generate: async (actor, args) => { received = { actor, args }; return { key: { purpose: "SIGNING", environment: "OFFLINE", fingerprint: "ab".repeat(32), publicKey: "PUBKEY_b64url", status: "ACTIVE" }, retired: null, next: "Give it to the other Owner." }; } } } };
  const h = harness({ svc, answers: ["KEY GENERATE", "Jane Owner", "First key for this machine"], hidden: ["123456"] });
  const code = await run(["sync:key:generate", "--purpose", "signing"], h.io, h.deps);
  assert.equal(code, 0, h.errors.join("\n"));
  assert.equal(received.args.purpose, "SIGNING");
  assert.equal(received.args.reason, "First key for this machine");
  assert.equal(received.actor.ownerVerified, true);
  const out = h.printed.join("\n");
  assert.match(out, /PUBKEY_b64url/, "the public key is shown so the other side can install it");
  assert.match(out, new RegExp("ab".repeat(32)));
});

test("a wrong Owner code stops a sync change before the service runs", async () => {
  let ran = false;
  const svc = { sync: { submission: { assemblePreview: async () => ({ pendingEntries: 2, byType: {} }), assemble: async () => { ran = true; } } } };
  const h = harness({ svc, answers: ["SUBMIT ASSEMBLE", "Jane Owner", "Weekly submission"], hidden: ["000000"] });
  const code = await run(["sync:submit:assemble"], h.io, h.deps);
  assert.equal(code, 1);
  assert.equal(ran, false);
  assert.match(h.errors.join("\n"), /isn't right/);
});

test("sync changes refuse to run without an interactive terminal", async () => {
  let ran = false;
  const svc = { sync: { submission: { receive: async () => { ran = true; } } } };
  const h = harness({ svc, tty: false });
  const code = await run(["sync:package:receive", "--path", "X"], h.io, h.deps);
  assert.equal(code, 1);
  assert.equal(ran, false);
  assert.match(h.errors.join("\n"), /interactive terminal/);
});

test("sync read commands use the read-only reader and render tables", async () => {
  let actorSeen;
  const svc = { sync: { status: { outbox: async (actor) => { actorSeen = actor; return { page: 1, pages: 1, total: 1, items: [{ id: 3, entityType: "MenuItem", operation: "INSERT", status: "PENDING", actor: "user 12345678", capturedAt: "2026-12-14T10:00:00Z", manifestId: null, outcome: null }] }; } } } };
  const h = harness({ svc });
  const code = await run(["sync:outbox"], h.io, h.deps);
  assert.equal(code, 0, h.errors.join("\n"));
  assert.equal(actorSeen.ownerVerified, false);
  assert.match(h.printed.join("\n"), /MenuItem/);
});

test("a database guard refusal is explained, not reported as an unexpected error", async () => {
  const svc = { sync: { importer: { importPreview: async () => ({ packageType: "FULL", manifestId: "M", alreadyImported: false, counts: {}, deletions: 0 }), importPackage: async () => { throw Object.assign(new Error("Raw query failed. Message: ERROR: ISOKOHUB_MIRROR_READ_ONLY: Vendor is a Production record"), { code: "P2010" }); } } } };
  const h = harness({ svc, answers: ["IMPORT", "Jane Owner", "Import the weekly package"], hidden: ["123456"] });
  const code = await run(["sync:import", "--path", "X"], h.io, h.deps);
  assert.equal(code, 1);
  assert.match(h.errors.join("\n"), /read-only in the offline workspace/);
});
