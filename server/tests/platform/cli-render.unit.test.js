// Human-readable output everywhere: the shared renderer (scripts/ops/render.js), the specialized
// layouts, write-result summaries, one-time secrets and masking. Services are fakes; the CLI
// pipeline (read-only check, confirmation, reason, Owner code) is the real one. No database.
import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, run } from "../../scripts/ops/cli.js";
import { detail, grid, layoutTable, record, scrubSecrets, table, wrapText } from "../../scripts/ops/render.js";
import { terminalActor } from "../../src/platform/actors.js";

const T = "2026-12-01T10:20:00.000Z";

function harness({ svc = {}, answers = [], hidden = [], columns = 200, tty = true } = {}) {
  const printed = [], errors = [], called = [];
  const io = {
    isTTY: tty, columns,
    print: (v) => printed.push(v), progress: () => {}, error: (v) => errors.push(v),
    ask: async () => answers.shift() ?? "", askHidden: async () => hidden.shift() ?? "",
  };
  const deps = {
    svc, hostLabel: () => "127.0.0.1 / isokohub_local_test", environment: "TESTING",
    preflight: async () => {}, verifyReadOnly: async () => true, assertOwnerReady: async () => {},
    ownerTerminalActor: async ({ operator, ownerCode }) => {
      if (ownerCode !== "123456") throw Object.assign(new Error("That authenticator code isn't right. Nothing was changed."), { statusCode: 403 });
      return terminalActor(operator, { owner: { id: 1, name: "Owner" }, host: "test" });
    },
  };
  return { io, deps, printed, errors, called };
}
const exec = async (argv, opts) => {
  const h = harness(opts);
  const code = await run(argv, h.io, h.deps);
  return { code, out: h.printed.at(-1) ?? "", all: h.printed.join("\n"), err: h.errors.join("\n") };
};
const looksLikeJson = (s) => /^\s*[{[]\s*$/m.test(s) || /^\s*"[A-Za-z_]+":/m.test(s);

// ── Fixtures (shapes as the services return them) ──
const OWNER = {
  owner: { id: 1, name: "HeadMaster", email: "head.master@isokohub.example", emailVerified: true, suspended: false, hasPassword: true, twoFactorEnabled: true, twoFactorEnabledAt: T, recoveryCodesLeft: 9, securityKeys: 2, enrollmentPinPending: false, codesLocked: false, createdAt: T },
  sessions: { lengthHours: 8, recent: [{ action: "platform.login.success", at: T, ip: "196.12.40.7", method: "totp" }, { action: "platform.logout", at: T, ip: "196.12.40.7", method: null }] },
};
const SYNC = { syncRole: "OFFLINE", outbox: { PENDING: 2, ACCEPTED: 5 }, packages: {}, openImportErrors: {}, checkpoints: [], lastRuns: [], activeKeys: [{ ownership: "SELF", environment: "OFFLINE", purpose: "SIGNING", fingerprint: "ab12-cd34", createdAt: T }], needsAttention: ["Install the Production signing key: sync:key:install."] };
const FIXTURES = {
  "owner:status": [{ owner: { status: async () => OWNER } }, ["PLATFORM OWNER", "HeadMaster", "Recovery codes remaining", "SECURITY SESSIONS", "Sign-in successful", "Authenticator code (TOTP)"]],
  "owner:sessions": [{ owner: { status: async () => OWNER } }, ["SECURITY SESSIONS", "Signed out"]],
  "owner:security-status": [{ owner: { securityStatus: async () => ({ database: { ok: true, problems: [] }, keysConfigured: false, owner: { exists: true, twoFactorEnabled: true }, admins: { ACTIVE: 1 }, activeAdminsWithout2fa: 0, accountsLockedNow: 0, last7Days: { windowDays: 7, failedLogins: 4 } }) } }, ["PLATFORM SECURITY", "NOT configured", "Failed logins", "NEEDS ATTENTION", "Platform keys are not configured"]],
  "sync:status": [{ sync: { status: { overview: async () => SYNC } } }, ["SYNCHRONIZATION STATUS", "Read-only (verified)", "2 pending", "ACCEPTED 5", "Active (fingerprint ab12-cd34)", "Not installed", "None yet.", "NEEDS ATTENTION", "sync:key:install"]],
  "sync:key:list": [{ sync: { keys: { list: async () => ({ syncRole: "OFFLINE", keys: [{ id: 1, ownership: "SELF", purpose: "SIGNING", environment: "OFFLINE", fingerprint: "ab12", publicKey: "PUBLICKEYDATA", status: "ACTIVE", createdAt: T }] }) } } }, ["Fingerprint", "ab12"]],
  "sync:packages": [{ sync: { status: { packages: async () => ({ items: [], page: 1, pages: 1, total: 0 }) } } }, ["No records found."]],
  "sync:package:show": [{ sync: { status: { packageDetail: async () => ({ package: { manifestId: "PKG-1", type: "SUBMISSION", status: "APPLIED", entityCount: 1 }, receipt: { entries: [{ outbox_entry_id: 1, outcome: "ACCEPTED" }] }, entries: [{ id: 1, entityType: "Vendor", operation: "CREATE", status: "ACCEPTED", outcome: null }] }) } } }, ["PACKAGE", "PKG-1", "ENTRIES", "Vendor", "RECEIPT", "ACCEPTED"]],
  "offline:status": [{ ops: { offline: { status: async () => ({ environment: "OFFLINE", database: "isokohub_local", syncRole: "OFFLINE", session: null, production: { mirroredBusinesses: 3, lastImport: null }, local: { draftBusinesses: 1, outbox: {}, lastSubmission: null }, latestVerifiedBackup: null, migrations: { status: "UP_TO_DATE", applied: 33, expected: 33, pending: 0 }, attention: ["No Production data has been imported yet."] }) } } }, ["OFFLINE WORKSPACE", "None open", "Never", "UP_TO_DATE: 33 of 33 applied, 0 pending", "NEEDS ATTENTION"]],
  "monitor:overview": [{ ops: { monitoring: { overview: async () => ({ rulesByStage: {}, openAlerts: 0, investigations: {}, pendingEnforcement: 0, openAppeals: 0, lastEvaluatedAt: null }) } } }, ["MONITORING OVERVIEW", "No rules yet", "Never"]],
  "monitor:rules": [{ ops: { monitoring: { rules: async () => ({ initialized: true, rules: [{ key: "reviews.burst", stage: "SHADOW", severity: "LOW", params: { count: 3, days: 30 }, signals: 0, alerts: 0, lastEvaluatedAt: null }] }) } } }, ["reviews.burst", "Count: 3; Days: 30"]],
  "investigation:list": [{ ops: { monitoring: { listInvestigations: async () => ({ items: [{ reference: "INV-2026-0001", title: "Burst", subject: "Vendor 4", status: "OPEN", outcome: null, evidence: 2, assignedTo: null, openedAt: T }], page: 1, pages: 1, total: 1 }) } } }, ["INV-2026-0001", "Page 1/1"]],
  "investigation:show": [{ ops: { monitoring: { getInvestigation: async () => ({ investigation: { id: 1, reference: "INV-2026-0001", title: "Burst", subject: { type: "Vendor", id: "4" }, status: "OPEN", openedAt: T, openedBy: "terminal: Owner" }, alerts: [], evidence: [{ id: 5, kind: "SNAPSHOT", description: "Subject", sha256: "ff", intact: true, capturedAt: T, capturedBy: "terminal: Owner", content: { shop: "X", password_hash: "$2b$12$abc" } }], enforcement: [], history: [] }) } } }, ["INVESTIGATION INV-2026-0001", "Vendor #4", "Intact (hash matches)", "2 field(s)", "--evidence <id>"]],
  "storage:usage": [{ ops: { storage: { usage: async () => ({ environment: "OFFLINE", storageRoot: "C:/storage", totalBytes: 2097152, disk: null, areas: [{ area: "PUBLIC_UPLOADS", files: 2, bytes: 2097152, quota: null, percentOfQuota: null, state: "OK", growth: { last7Days: 0 } }] }) } } }, ["STORAGE", "2.0 MB", "Not available", "PUBLIC_UPLOADS"]],
  "storage:files": [{ ops: { storage: { files: async () => ({ area: "PUBLIC_UPLOADS", counts: {}, items: [], page: 1, pages: 1, total: 0 }) } } }, ["No records found."]],
  "backup:list": [{ ops: { backup: { list: async () => ({ environment: "OFFLINE", available: true, latestVerified: null, items: [], page: 1, pages: 1, total: 0 }) } } }, ["latest verified: none", "No records found."]],
  "system:diagnostics": [{ ops: { diagnostics: { report: async () => ({ environment: "OFFLINE", database: { type: "PostgreSQL", name: "isokohub_local", host: "127.0.0.1", port: 5432, serverVersion: "18", readOnlyConnection: true, latencyMs: 2 }, configurationSource: ".env.offline", offlineIgnoredSettings: [], migrations: { code: 33, applied: 33, pending: [], changed: [], unknown: [] }, process: { node: "v24", platform: "win32", rssMB: 80, heapUsedMB: 20 }, storageRoot: "C:/s", runningServers: [], syncKeys: [], checks: [{ check: "Database reachable", ok: true, detail: "2 ms" }, { check: "Backups", ok: false, detail: "No verified backup" }] }) } } }, ["SYSTEM", "HEALTH CHECKS", "PROBLEM", "NEEDS ATTENTION", "Backups: No verified backup"]],
  "platform:overview": [{ insights: { overview: async () => ({ generatedAt: T, customers: { total: 3 }, payments: { currency: "RWF", recordedOrderValue: { orders: 1, value: 5000, note: "Recorded, not confirmed." } } }) } }, ["PLATFORM OVERVIEW", "CUSTOMERS", "5,000 RWF", "Recorded, not confirmed."]],
  "settings:show": [{ settings: { list: async () => ({ settings: [{ key: "platform.notice", group: "Platform", label: "Platform-wide notice", value: "", default: "", editable: true, changed_at: null, description: "Short message." }] }) } }, ["PLATFORM SETTINGS", "Platform-wide notice", "(empty)"]],
  "admin:show": [{ admins: { get: async () => ({ admin: { id: 7, userRef: "12345678", name: "Aline", email: "aline@isokohub.example", signinEmail: "aline.signin@isokohub.example", workEmail: "aline@work.example", status: "ACTIVE", accountSuspended: false, emailVerified: true, joinedAt: T, responsibilities: [{ key: "customer_support", name: "Customer support", permissions: ["customers.view"], assignedAt: T }], grants: [], permissions: ["customers.view"], appointment: { source: "DIRECT", appointedAt: T, appointedBy: { id: 1, name: "Owner" }, linkedAccount: null }, onboarding: { invitationAccepted: true, twoFactorEnrolled: true, recoveryCodesAcknowledged: true, readyForActivation: false, activatedAt: T, activatedBy: { name: "Owner" } }, invitation: null, employment: null, security: { twoFactorEnabled: true, twoFactorEnabledAt: T, recoveryCodesLeft: 10, securityKeys: 0, enrollmentPinPending: false, codesLocked: false }, lastSignInAt: null } }) } }, ["ADMINISTRATOR #7", "Aline", "EMPLOYMENT", "No employment record.", "RESPONSIBILITIES", "Customer support", "Effective (1)"]],
  "customer:show": [{ customers: { get: async () => ({ customer: { id: 3, name: "Jane", email: "jane@example.com", phone: "+250788123456", status: "active", security: { hasPassword: true, twoFactor: false, emailChangePending: false }, ordersByStatus: { COMPLETED: 2 }, completedOrderValue: 12000, recentOrders: [{ code: "ORD-1", status: "COMPLETED", total_amount: 6000, payment_method: "MOMO", payment_status: "PAID", created_at: T, vendor: { shop_name: "Shop A" } }], supportCaseList: null } }) } }, ["CUSTOMER", "Jane", "SECURITY", "COMPLETED 2", "12,000 RWF", "ORD-1", "Not shown: needs the support.view permission."]],
  "vendor:show": [{ vendors: { get: async () => ({ business: { id: 4, shopName: "Shop A", approvalStatus: "APPROVED", hours: { opens: "08:00", closes: "18:00", prepMinutes: 15 }, images: {}, representatives: [{ userId: 9, name: "Owner A", email: "owner.a@example.com", role: "Owner" }], staff: [], ordersByStatus: {}, recentOrders: [], reviews: { visible: 1, hidden: 0 }, listings: { counts: { live: 1 }, items: [{ id: 1, name: "Tea", kind: "PRODUCT", price: 500, is_available: true }] }, recentReviews: null, supportCases: [] } }) } }, ["BUSINESS", "Shop A", "OWNER AND REPRESENTATIVES", "Owner A", "No staff.", "Tea", "500 RWF", "No support cases."]],
  "support:show": [{ support: { get: async () => ({ case: { id: 2, reference: "SUP-0002", subject: "Refund", status: "OPEN", opened_by: { name: "Jane", email: "jane@example.com" }, messages: [{ id: 1, body: "Please help", created_at: T, author_role: "CUSTOMER" }], notes: [], history: [] } }) } }, ["CASE", "SUP-0002", "MESSAGES", "Please help"]],
};

test("the representative commands print human-readable sections by default, never JSON", async () => {
  for (const [name, [svc, expected]] of Object.entries(FIXTURES)) {
    const extra = /:show$|:permissions$/.test(name) && name !== "settings:show" ? ["--id", "3", "--ref", "INV-2026-0001", "--manifest", "PKG-1"] : name === "storage:files" ? ["--area", "PUBLIC_UPLOADS"] : [];
    const r = await exec([name, ...extra], { svc });
    assert.equal(r.code, 0, `${name}: ${r.err}`);
    assert.ok(!looksLikeJson(r.out), `${name} printed JSON:\n${r.out}`);
    for (const text of expected) assert.ok(r.out.includes(text), `${name} should show "${text}":\n${r.out}`);
  }
});

test("--layout table, --layout cards and --json all work for the same commands", async () => {
  for (const [name, [svc]] of Object.entries(FIXTURES)) {
    const extra = /:show$|:permissions$/.test(name) && name !== "settings:show" ? ["--id", "3", "--ref", "INV-2026-0001", "--manifest", "PKG-1"] : name === "storage:files" ? ["--area", "PUBLIC_UPLOADS"] : [];
    for (const layout of ["table", "cards"]) {
      const r = await exec([name, ...extra, "--layout", layout], { svc });
      assert.equal(r.code, 0, `${name} --layout ${layout}: ${r.err}`);
      assert.ok(!looksLikeJson(r.out), `${name} --layout ${layout} printed JSON`);
    }
    const j = await exec([name, ...extra, "--json"], { svc });
    assert.equal(j.code, 0, `${name} --json: ${j.err}`);
    assert.doesNotThrow(() => JSON.parse(j.out), `${name} --json must be valid JSON`);
  }
});

test("no command relies on a JSON fallback: every result goes through a layout or the shared renderer", async () => {
  // A command without its own layout (support:show) still prints sections.
  const r = await exec(["support:show", "--id", "2"], { svc: FIXTURES["support:show"][0] });
  assert.match(r.out, /^CASE/m);
  assert.ok(!looksLikeJson(r.out));
});

test("personal data is masked and secrets are never printed, in tables, cards and JSON", async () => {
  for (const name of ["owner:status", "admin:show", "customer:show", "vendor:show", "investigation:show", "sync:key:list"]) {
    const [svc] = FIXTURES[name];
    const extra = name === "sync:key:list" ? [] : ["--id", "3", "--ref", "INV-2026-0001"];
    for (const flags of [[], ["--layout", "cards"], ["--json"]]) {
      const r = await exec([name, ...extra, ...flags], { svc });
      assert.equal(r.code, 0, r.err);
      for (const secret of ["head.master@isokohub.example", "aline@isokohub.example", "aline.signin@isokohub.example", "aline@work.example", "jane@example.com", "+250788123456", "owner.a@example.com", "196.12.40.7", "$2b$12$abc"]) {
        assert.ok(!r.out.includes(secret), `${name} ${flags.join(" ")} leaked ${secret}`);
      }
    }
  }
  // A peer public key is not a secret (it is printed to be installed on the other side), but the
  // key list table shows fingerprints only.
  const keys = await exec(["sync:key:list"], { svc: FIXTURES["sync:key:list"][0] });
  assert.ok(!keys.out.includes("PUBLICKEYDATA"));
  // The full evidence content is shown on request: still masked and redacted.
  const ev = await exec(["investigation:show", "--ref", "INV-2026-0001", "--evidence", "5"], { svc: FIXTURES["investigation:show"][0] });
  assert.match(ev.out, /EVIDENCE #5 CONTENT/);
  assert.match(ev.out, /\[redacted\]/);
  assert.ok(!ev.out.includes("$2b$12$abc"));
});

test("the renderer redacts nested secrets even if masking missed them", () => {
  const data = { result: { items: [{ id: 1, token: "abc", nested: { totp_secret: "S", privateKey: "K", ok: true } }], recoveryCodes: ["one", "two"], recoveryCodesLeft: 2, email: "x@y.example" } };
  const out = detail(data, {});
  for (const secret of ["abc", "one", "two", "\"S\"", " K "]) assert.ok(!out.includes(secret), `leaked ${secret}`);
  assert.match(out, /Recovery codes left\s+│ 2/);
  assert.ok(!out.includes("x@y.example"));
  assert.equal(scrubSecrets({ a: [{ password: "p" }] }).a[0].password, "[redacted]");
});

test("tables fit the terminal width, shortened values are announced and cards show them in full", () => {
  const rows = [{ id: 1, name: "A very long business name that keeps going and going well past forty characters", city: "Kigali" }];
  const cols = [["ID", (r) => r.id], ["Name", (r) => r.name], ["City", (r) => r.city]];
  const fitted = grid(rows, cols, { width: 50, opts: { layout: "table" } });
  for (const line of fitted.split("\n").filter((l) => l.includes("│"))) assert.ok([...line].length <= 50, `too wide: ${line}`);
  assert.match(fitted, /…/);
  assert.match(fitted, /--layout cards/);
  const asCards = grid(rows, cols, { width: 50, opts: { layout: "cards" } });
  assert.ok(asCards.replace(/\s+│\s+/g, " ").includes("well past forty"), "cards keep the full value");
  assert.match(grid(rows, cols, { width: 30, opts: {} }), /Shown as cards/);
  assert.equal(table([], cols), "  No records found.");
  assert.equal(grid([], cols, { opts: {} }, { empty: "  No backups yet." }), "  No backups yet.");
});

test("record views wrap long values instead of cutting them", () => {
  const long = "word ".repeat(60).trim();
  const out = record([["Description", long]], { width: 60 });
  assert.equal(out.match(/word/g).length, 60);
  for (const line of out.split("\n")) assert.ok([...line].length <= 60);
  assert.deepEqual(wrapText("abcdefghij", 4), ["abcd", "efgh", "ij"]);
  assert.equal(layoutTable([{ a: "x" }], [["A", (r) => r.a]]).truncated, false);
});

test("an invalid --layout is refused before anything runs", async () => {
  let ran = false;
  const r = await exec(["sync:status", "--layout", "wide"], { svc: { sync: { status: { overview: async () => { ran = true; return SYNC; } } } } });
  assert.equal(r.code, 1);
  assert.match(r.err, /--layout must be/);
  assert.equal(ran, false);
});

test("a finished change says what happened, where, to which record and by whom, without secrets or JSON", async () => {
  let got = null;
  const svc = { ops: { monitoring: { handleAlert: async (actor, input) => { got = input; return { alert: { id: 12, status: "ACKNOWLEDGED", handledAt: T, sessionToken: "TOKEN-SHOULD-NOT-SHOW" } }; } } } };
  const r = await exec(["monitor:alert:handle", "--id", "12", "--action", "acknowledge", "--reason", "Checked the signal"], { svc, answers: ["ALERT HANDLE", "Test Operator"], hidden: ["123456"] });
  assert.equal(r.code, 0, r.err);
  assert.equal(got.id, "12");
  assert.match(r.all, /✓ Done\./);
  for (const text of ["RESULT", "Completed and saved", "monitor:alert:handle", "TESTING", "isokohub_local_test", "Record ID", "12", "acknowledge", "Test Operator", "ACKNOWLEDGED"]) assert.ok(r.out.includes(text), `missing ${text}:\n${r.out}`);
  assert.ok(!r.out.includes("TOKEN-SHOULD-NOT-SHOW"));
  assert.ok(!looksLikeJson(r.out));
  // A cancelled change still says nothing changed, and the service is never called.
  got = null;
  const cancelled = await exec(["monitor:alert:handle", "--id", "12", "--action", "acknowledge"], { svc, answers: [""] });
  assert.equal(cancelled.code, 1);
  assert.match(cancelled.err, /Nothing was changed/);
  assert.equal(got, null);
});

test("the write summary masks an email given as a target and never echoes a sync public key", async () => {
  const svc = { sync: { keys: { installPeer: async () => ({ key: { purpose: "SIGNING", environment: "PRODUCTION", fingerprint: "ab12", publicKey: "PEERPUBLIC", status: "ACTIVE" }, retired: null }) } } };
  const r = await exec(["sync:key:install", "--environment", "PRODUCTION", "--purpose", "SIGNING", "--key", "PEERPUBLIC", "--fingerprint", "ab12", "--reason", "Install peer"], { svc, answers: ["KEY INSTALL", "Test Operator"], hidden: ["123456"] });
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("PEERPUBLIC"), r.out);
  assert.match(r.out, /Now trusted.*fingerprint ab12/);
  assert.match(r.out, /PRODUCTION/);
});

test("one-time secrets keep their own display: recovery codes and the 2FA-reset PIN", async () => {
  const codes = ["AAAA-1111", "BBBB-2222"];
  const rc = await exec(["owner:recovery-codes:regenerate", "--reason", "Lost the printout"], { svc: { owner: { regenerateRecoveryCodes: async () => ({ recoveryCodes: codes, invalidated: 3 }) } }, answers: ["RECOVERY-CODES REGENERATE", "Test Operator"], hidden: ["123456"] });
  assert.equal(rc.code, 0, rc.err);
  assert.equal(rc.out, COMMANDS["owner:recovery-codes:regenerate"].show({ recoveryCodes: codes, invalidated: 3 }));
  assert.ok(!rc.out.includes("RESULT"));
  const noJson = await exec(["owner:recovery-codes:regenerate", "--json"], {});
  assert.equal(noJson.code, 1);

  const admin = { admin: { id: 7, name: "Aline", email: "aline@isokohub.example", status: "ACTIVE", responsibilities: [] } };
  const pin = await exec(["admin:reset-2fa", "--id", "7", "--reason", "Lost phone"], { svc: { admins: { get: async () => admin, resetTwoFactor: async () => ({ enrollmentPin: "48213907", pinValidMinutes: 30 }) } }, answers: ["RESET-2FA", "Test Operator"], hidden: ["123456"] });
  assert.equal(pin.code, 0, pin.err);
  assert.equal(pin.out, COMMANDS["admin:reset-2fa"].show({ enrollmentPin: "48213907", pinValidMinutes: 30 }));
  const pinJson = await exec(["admin:reset-2fa", "--id", "7", "--reason", "Lost phone", "--json"], { svc: { admins: { get: async () => admin, resetTwoFactor: async () => ({ enrollmentPin: "48213907", pinValidMinutes: 30 }) } }, answers: ["RESET-2FA", "Test Operator"], hidden: ["123456"] });
  assert.equal(JSON.parse(pinJson.out).enrollmentPin, "[redacted]");
});

test("email addresses inside other text (audit actor labels) are masked by default and counted for a reveal", async () => {
  const { masked } = await import("../../scripts/ops/cli.js");
  const { revealScope } = await import("../../src/platform/privacy.js");
  const page = { items: [{ id: 226, at: T, action: "platform.login.success", actorLabel: "admin@isokohub.example", targetType: "User", targetId: "70", reason: "approved by jane.doe@example.org" }], page: 1, pages: 1, total: 1 };
  const hidden = JSON.stringify(masked(page, false));
  assert.ok(!hidden.includes("admin@isokohub.example") && !hidden.includes("jane.doe@example.org"), hidden);
  assert.match(JSON.stringify(masked(page, true)), /admin@isokohub\.example/);
  assert.deepEqual(revealScope(page).categories, ["email"]);
  const r = await exec(["platform:audit:list"], { svc: { audit: { list: async () => page } } });
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("admin@isokohub.example"));
  assert.match(r.out, /platform\.login\.success/);
});

test("a timestamp named after a secret is a date, not a secret, and a redacted date never crashes a table", async () => {
  const { masked } = await import("../../scripts/ops/cli.js");
  assert.equal(masked({ recoveryCodesAcknowledgedAt: T }, false).recoveryCodesAcknowledgedAt, T);
  assert.equal(masked({ recoveryCodes: ["A"] }, false).recoveryCodes, "[redacted]");
  assert.equal(masked({ tokenExpiresAt: "not a date" }, false).tokenExpiresAt, "[redacted]");
  const admin = { id: 7, name: "A", email: "a@example.com", status: "ACTIVE", appointment: { source: "DIRECT" }, onboarding: {}, onboardingDates: { recoveryCodesAcknowledgedAt: "[redacted]" }, responsibilities: [], permissions: [], securityState: {} };
  assert.doesNotThrow(() => COMMANDS["admin:list"].show({ admins: [admin], page: 1, pages: 1, total: 1 }, { opts: {} }));
});

test("backup:restore:preview and staff:show render readable sections", async () => {
  const preview = { backup: { id: 3, file: "b.dump", status: "VERIFIED", createdAt: T }, source: null, target: { environment: "OFFLINE", database: "isokohub_local", host: "127.0.0.1", port: 5432, currentMigrations: 33, currentSizeBytes: 1048576 }, postgresCompatibility: null, migrationCompatibility: { explain: "Same migrations." }, impact: "Every table is replaced.", recovery: "A safety backup is taken first.", canRestore: false, blockers: ["A server is running on isokohub_local."] };
  const r = await exec(["backup:restore:preview", "--id", "3"], { svc: { ops: { backup: { restorePreview: async () => preview } } } });
  assert.equal(r.code, 0, r.err);
  for (const text of ["RESTORE PREVIEW (NOTHING HAS CHANGED)", "#3 b.dump", "Not available (no metadata file)", "NO", "BLOCKERS", "A server is running"]) assert.ok(r.out.includes(text), `missing ${text}\n${r.out}`);
  const s = await exec(["staff:show", "--business-id", "4", "--id", "9"], { svc: { staff: { get: async () => ({ member: { id: 9, name: "Cashier One", email: "cashier@example.com", status: "ACTIVE", permissions: ["orders.view", "orders.update"] } }) } } });
  assert.equal(s.code, 0, s.err);
  assert.match(s.out, /^MEMBER/m);
  assert.match(s.out, /orders\.view, orders\.update/);
  assert.ok(!s.out.includes("cashier@example.com"));
  assert.ok(!looksLikeJson(s.out));
});
