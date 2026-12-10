import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { COMMANDS, run } from "../../scripts/ops/cli.js";

const packageJson = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));

test("every registered CLI command is available through npm run", () => {
  for (const name of Object.keys(COMMANDS)) {
    assert.ok(packageJson.scripts[name], `missing npm script for ${name}`);
  }
});

test("every :list command has a human-readable renderer", () => {
  for (const [name, command] of Object.entries(COMMANDS).filter(([name]) => name.endsWith(":list"))) {
    assert.equal(typeof command.show, "function", `${name} should render a table by default`);
  }
});

test("management list commands render tables and keep JSON available", async () => {
  const samples = {
    invitations: {
      admins: [],
      invitations: [{
        id: 11,
        email: "person@example.test",
        adminName: "Test Administrator",
        adminStatus: "PENDING_ONBOARDING",
        status: "PENDING",
        emailStatus: "FAILED",
        expiresAt: "2026-01-05T03:04:00.000Z",
        providerMessageId: null,
        emailErrorCode: "BREVO_HTTP_401",
      }],
    },
    support: {
      items: [{ id: 1, reference: "SUP-0001", subject: "Cannot sign in", category: "ACCOUNT", status: "OPEN", priority: "HIGH", assigned_to: { name: "A. Admin" }, updated_at: "2026-01-02T03:04:00.000Z" }],
      page: 1, pages: 1, total: 1, categories: {},
    },
    reviews: {
      items: [{ id: 2, vendor: { shop_name: "Test Shop" }, user: { name: "Test Customer" }, rating: 5, hidden_at: null, photos: [], created_at: "2026-01-02T03:04:00.000Z" }],
      page: 1, pages: 1, total: 1,
    },
    categories: { categories: [{ id: 3, name: "Food", is_active: true, sort_order: 1, items: 4 }] },
    staff: { staff: [{ id: 4, name: "Test Staff", email: "staff@example.test", title: "Cashier", status: "ACTIVE", permissions: ["orders.view"], invitedAt: "2026-01-02T03:04:00.000Z" }] },
    vacancies: { vacancies: [{ id: 5, title: "Coordinator", status: "PUBLISHED", employment_type: "FULL_TIME", location: "Kigali", deadline: null, _count: { applications: 2 } }] },
    interviews: {
      items: [{ id: 6, application: { id: 7, candidate: { user: { name: "Candidate" } }, vacancy: { title: "Coordinator" } }, kind: "VIDEO", scheduled_at: "2026-01-02T03:04:00.000Z", status: "SCHEDULED" }],
      page: 1, pages: 1, total: 1,
    },
    offers: {
      items: [{ id: 8, application: { id: 7, candidate: { user: { name: "Candidate" } } }, title: "Coordinator", employment_type: "FULL_TIME", status: "ISSUED", issued_at: "2026-01-02T03:04:00.000Z" }],
      page: 1, pages: 1, total: 1,
    },
  };
  const services = {
    admins: { invitations: async () => samples.invitations },
    support: { list: async () => samples.support },
    marketplace: {
      reviews: async () => samples.reviews,
      categories: async () => samples.categories,
    },
    staff: { list: async () => samples.staff },
    recruitment: {
      vacancies: async () => samples.vacancies,
      interviews: async () => samples.interviews,
      offers: async () => samples.offers,
    },
  };
  const deps = {
    svc: services,
    hostLabel: () => "test-database",
    preflight: async () => {},
    verifyReadOnly: async () => true,
  };
  const execute = async (command, extra = []) => {
    const printed = [];
    const errors = [];
    const io = { isTTY: true, print: (value) => printed.push(value), error: (value) => errors.push(value) };
    const code = await run([command, ...extra], io, deps);
    assert.equal(code, 0, errors.join("\n"));
    return printed.at(-1);
  };

  for (const [command, header, label] of [
    ["support:list", "Ref", "SUP-0001"],
    ["support:search", "Ref", "SUP-0001"],
    ["support:cases", "Ref", "SUP-0001"],
    ["review:list", "ID", "Test Shop"],
    ["category:list", "ID", "Food"],
    ["staff:list", "ID", "Test Staff"],
    ["recruitment:vacancies", "ID", "Coordinator"],
    ["recruitment:interviews", "ID", "Candidate"],
    ["recruitment:offers", "ID", "Coordinator"],
  ]) {
    const output = await execute(command, command === "staff:list" ? ["--business-id", "1"] : []);
    assert.ok(output.includes(header), `${command} should display the table header`);
    assert.ok(output.includes(label), `${command} should display its row values`);
    assert.doesNotMatch(output, /^\s*\{/);
  }

  const json = await execute("support:list", ["--json"]);
  assert.equal(JSON.parse(json).items[0].reference, "SUP-0001");

  const invitationOutput = await execute("admin:invitations");
  assert.ok(invitationOutput.includes("Email status") && invitationOutput.includes("FAILED"));
  assert.ok(invitationOutput.includes("BREVO_HTTP_401"));
  assert.ok(invitationOutput.includes("Test Administrator"));
  assert.doesNotMatch(invitationOutput, /person@example\.test/);
});
