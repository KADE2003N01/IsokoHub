// The operations commands (storage, backup, monitoring, investigations, offline, diagnostics), the
// 12-area interactive menu, the catalogue search and per-command help. Services are fakes; the
// CLI pipeline (confirmation, reason, Owner code, terminal requirement) is the real one.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { COMMANDS, MENU, menuOf, run, guidance, commandHelp, searchCommands, catalogue } from "../../scripts/ops/cli.js";
import { terminalActor } from "../../src/platform/actors.js";

function harness({ answers = [], hidden = [], tty = true, svc = {} }) {
  const printed = [], errors = [];
  const io = {
    isTTY: tty, columns: 200,
    print: (v) => printed.push(v), progress: () => {}, error: (v) => errors.push(v),
    ask: async () => answers.shift() ?? "q", askHidden: async () => hidden.shift() ?? "",
  };
  const deps = {
    svc, hostLabel: () => "127.0.0.1 / isokohub_local", environment: "OFFLINE",
    preflight: async () => {}, verifyReadOnly: async () => true, assertOwnerReady: async () => {},
    ownerTerminalActor: async ({ operator, ownerCode }) => {
      if (ownerCode !== "123456") throw Object.assign(new Error("That authenticator code isn't right. Nothing was changed."), { statusCode: 403 });
      return terminalActor(operator, { owner: { id: 1, name: "Owner" }, host: "test" });
    },
  };
  return { io, deps, printed, errors };
}

test("the 12 agreed areas, in order, and every command belongs to one", () => {
  assert.deepEqual(MENU.map((m) => m.title), [
    "Platform Overview", "Offline Operations", "Synchronization", "Marketplace Management", "Platform Administration", "Support & Recruitment",
    "Monitoring & Investigations", "Storage & File Management", "Backup & Recovery", "Security & Access Control", "Audit & Reports", "System Configuration & Diagnostics",
  ]);
  for (const c of Object.values(COMMANDS)) assert.ok(menuOf(c.name), `${c.name} has an area`);
  for (const m of MENU) assert.ok(Object.values(COMMANDS).some((c) => m.match(c.name)), `${m.title} is not empty`);
});

test("operations commands are registered with npm scripts, previews for every change, and Owner code for changes", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  const ops = Object.values(COMMANDS).filter((c) => /^(storage|backup|monitor|investigation|enforcement|appeal|offline|system):/.test(c.name));
  assert.ok(ops.length >= 44);
  for (const c of ops) {
    assert.equal(pkg.scripts[c.name], `node scripts/ops/index.js ${c.name}`, `${c.name} has an npm script`);
    if (c.kind !== "read") { assert.equal(c.kind, "grant", `${c.name} needs the Owner code`); assert.equal(typeof c.preview, "function"); assert.equal(c.reason, true); }
  }
});

test("per-command help covers environment, permission, inputs, example, changes, result, risk", () => {
  const text = commandHelp("backup:restore");
  for (const label of ["What it does", "Why", "Environment", "Permission", "Inputs", "Example", "What changes", "Result", "Risk", "Next"]) assert.match(text, new RegExp(label), label);
  assert.match(text, /LOCAL only/);
  assert.match(text, /--confirm-database/);
  assert.match(text, /authenticator code/);
  const read = guidance(COMMANDS["storage:usage"]);
  assert.equal(read.changes, "Nothing.");
  assert.equal(read.risk, "None.");
  for (const c of Object.values(COMMANDS)) { const g = guidance(c); assert.ok(g.what && g.environment && g.permission && g.example.startsWith("npm run ops -- ")); }
});

test("help <command>, <command> --help, list and search", async () => {
  let h = harness({});
  assert.equal(await run(["help", "storage:cleanup"], h.io, h.deps), 0);
  assert.match(h.printed.join("\n"), /quarantine/);
  h = harness({});
  assert.equal(await run(["monitor:rule:stage", "--help"], h.io, h.deps), 0);
  assert.match(h.printed.join("\n"), /Promotion is never automatic/);
  h = harness({});
  assert.equal(await run(["list"], h.io, h.deps), 0);
  assert.match(h.printed.join("\n"), /12\. System Configuration & Diagnostics/);
  h = harness({});
  assert.equal(await run(["search", "restore", "backup"], h.io, h.deps), 0);
  assert.match(h.printed.join("\n"), /backup:restore/);
  assert.doesNotMatch(h.printed.join("\n"), /customer:reinstate/);
  assert.ok(searchCommands("quarantine").every((c) => c.name.startsWith("storage:")));
  assert.equal(searchCommands("").length, 0);
  assert.match(catalogue(searchCommands("appeal")), /Monitoring & Investigations/);
});

test("the interactive menu navigates areas, shows help, and runs a read through the normal pipeline", async () => {
  let called = 0;
  const svc = { ops: { storage: { usage: async () => { called++; return { environment: "OFFLINE", storageRoot: "x", totalBytes: 0, disk: null, areas: [] }; } } } };
  const storage = MENU.findIndex((m) => m.key === "storage") + 1;
  const index = Object.values(COMMANDS).filter((c) => MENU[storage - 1].match(c.name)).findIndex((c) => c.name === "storage:usage") + 1;
  const h = harness({ svc, answers: [String(storage), `h ${index}`, String(index), "y", "b", "s backup", "q"] });
  assert.equal(await run([], h.io, h.deps), 0);
  const out = h.printed.join("\n");
  assert.match(out, /IsokoHub Operations .*OFFLINE/);
  assert.match(out, /Storage & File Management: Usage/);
  assert.match(out, /What it does/);
  assert.match(out, /Connection: read-only/);
  assert.equal(called, 1);
  assert.match(out, /backup:create/);
});

test("the menu cannot bypass safety: a change started from it still needs confirmation, reason and Owner code", async () => {
  let ran = false;
  const svc = { ops: { monitoring: { evaluate: async () => { ran = true; return { rules: [] }; } } } };
  const area = MENU.findIndex((m) => m.key === "monitoring") + 1;
  const index = Object.values(COMMANDS).filter((c) => MENU[area - 1].match(c.name)).findIndex((c) => c.name === "monitor:evaluate") + 1;
  // Wrong confirmation word: cancelled, nothing changed.
  let h = harness({ svc, answers: [String(area), String(index), "y", "EVALUATE?", "q"] });
  await run([], h.io, h.deps);
  assert.equal(ran, false);
  assert.match(h.errors.join("\n"), /Cancelled\. Nothing was changed\./);
  // Correct word but wrong Owner code: refused before the service runs.
  h = harness({ svc, answers: [String(area), String(index), "y", "EVALUATE", "Jane Owner", "Weekly check", "q"], hidden: ["000000"] });
  await run([], h.io, h.deps);
  assert.equal(ran, false);
  // Everything right: runs once, and success is printed after the service returned.
  h = harness({ svc, answers: [String(area), String(index), "y", "EVALUATE", "Jane Owner", "Weekly check", "q"], hidden: ["123456"] });
  await run([], h.io, h.deps);
  assert.equal(ran, true);
  assert.match(h.printed.join("\n"), /✓ Done\./);
});

test("unattended (no terminal): no menu, and changes are refused before any prompt", async () => {
  let h = harness({ tty: false });
  assert.equal(await run([], h.io, h.deps), 1, "help text, not the menu");
  assert.match(h.printed.join("\n"), /IsokoHub terminal management/);
  let ran = false;
  h = harness({ tty: false, svc: { ops: { backup: { restorePreview: async () => ({}), restore: async () => { ran = true; } } } } });
  assert.equal(await run(["backup:restore", "--id", "3", "--confirm-database", "x", "--reason", "scripted restore"], h.io, h.deps), 1);
  assert.equal(ran, false);
  assert.match(h.errors.join("\n"), /interactive terminal.*Nothing was changed/);
});

test("storage:cleanup sends exactly the token its preview showed", async () => {
  let got;
  const svc = { ops: { storage: { cleanupPreview: async () => ({ token: "tok123", candidates: [{ file: "a.png", status: "ORPHANED", why: "x" }], effect: "1 file" }), cleanup: async (actor, args) => { got = args; return { batch: "b", moved: 1 }; } } } };
  const h = harness({ svc, answers: ["CLEANUP", "Jane Owner", "Free space"], hidden: ["123456"] });
  assert.equal(await run(["storage:cleanup", "--area", "public_uploads"], h.io, h.deps), 0, h.errors.join("\n"));
  assert.deepEqual({ area: got.area, token: got.token }, { area: "PUBLIC_UPLOADS", token: "tok123" });
});

test("in the real terminal the menu starts each command as its own process (own connection mode)", async () => {
  const started = [];
  const backup = MENU.findIndex((m) => m.key === "backup") + 1;
  const index = Object.values(COMMANDS).filter((c) => MENU[backup - 1].match(c.name)).findIndex((c) => c.name === "backup:restore:preview") + 1;
  const h = harness({ answers: [String(backup), String(index), "7", "y", "q"] });
  h.deps.runCommand = (argv) => { started.push(argv); return 0; };
  await run([], h.io, h.deps);
  assert.deepEqual(started, [["backup:restore:preview", "--id", "7"]]);
});
