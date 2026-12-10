import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunScope } from "./runScope.js";

function fakePrisma(seed) {
  const state = Object.fromEntries(
    Object.entries(seed).map(([key, rows]) => [key, rows.map((row) => ({ ...row }))]),
  );
  const calls = [];
  return {
    state,
    calls,
    user: {
      async deleteMany({ where }) {
        calls.push({ model: "user", where });
        const before = state.users.length;
        state.users = state.users.filter((user) => !where.OR.some((tracked) => user.id === tracked.id && user.email === tracked.email));
        return { count: before - state.users.length };
      },
    },
    application: {
      async deleteMany({ where }) {
        calls.push({ model: "application", where });
        const ids = new Set(where.id.in);
        const before = state.applications.length;
        state.applications = state.applications.filter((application) => !ids.has(application.id));
        return { count: before - state.applications.length };
      },
    },
    vacancy: {
      async deleteMany({ where }) {
        calls.push({ model: "vacancy", where });
        const ids = new Set(where.id.in);
        const before = state.vacancies.length;
        state.vacancies = state.vacancies.filter((vacancy) => !ids.has(vacancy.id));
        return { count: before - state.vacancies.length };
      },
    },
  };
}

test("run cleanup removes only explicitly tracked current-run records", async () => {
  const scope = createRunScope("run-current");
  const db = fakePrisma({
    users: [
      { id: 1, email: "customer@example.test", role: "CUSTOMER" },
      { id: 2, email: "vendor@example.test", role: "VENDOR" },
      { id: 3, email: "admin@example.test", role: "PLATFORM_ADMIN" },
      { id: 4, email: "owner@example.test", role: "PLATFORM_OWNER" },
      { id: 5, email: "platformtest+run-previous@example.test", role: "CUSTOMER" },
      { id: 6, email: "platformtest+run-current-user@example.test", role: "CUSTOMER" },
    ],
    applications: [{ id: 20, vacancy_id: 30 }, { id: 21, vacancy_id: 31 }],
    vacancies: [{ id: 30 }, { id: 31 }],
  });
  const cleanupOrder = [];

  scope.trackUser({ id: 6, email: "platformtest+run-current-user@example.test" });
  scope.trackCleanup(async (prisma) => {
    cleanupOrder.push("vacancy");
    await prisma.vacancy.deleteMany({ where: { id: { in: [30] } } });
  });
  scope.trackCleanup(async (prisma) => {
    cleanupOrder.push("application");
    await prisma.application.deleteMany({ where: { id: { in: [20] } } });
  });

  await scope.cleanup(db);

  assert.deepEqual(cleanupOrder, ["application", "vacancy"]);
  assert.deepEqual(db.calls, [
    { model: "application", where: { id: { in: [20] } } },
    { model: "vacancy", where: { id: { in: [30] } } },
    { model: "user", where: { OR: [{ id: 6, email: "platformtest+run-current-user@example.test" }] } },
  ]);
  assert.deepEqual(db.state.users.map((user) => user.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(
    db.state.users.filter((user) => ["PLATFORM_ADMIN", "PLATFORM_OWNER"].includes(user.role)).map((user) => user.role),
    ["PLATFORM_ADMIN", "PLATFORM_OWNER"],
  );
  assert.deepEqual(
    db.state.users.filter((user) => ["CUSTOMER", "VENDOR"].includes(user.role)).map((user) => user.id),
    [1, 2, 5],
  );
  assert.deepEqual(db.state.applications.map((application) => application.id), [21]);
  assert.deepEqual(db.state.vacancies.map((vacancy) => vacancy.id), [31]);
});

test("a later run never sweeps leftovers from a failed or interrupted prior run", async () => {
  const priorRun = createRunScope("run-prior");
  const nextRun = createRunScope("run-next");
  const db = fakePrisma({
    users: [
      { id: 10, email: "platformtest+run-prior-user@example.test", role: "CUSTOMER" },
      { id: 11, email: "platformtest+run-next-user@example.test", role: "CUSTOMER" },
    ],
    applications: [],
    vacancies: [],
  });

  priorRun.trackUser({ id: 10, email: "platformtest+run-prior-user@example.test" });
  nextRun.trackUser({ id: 11, email: "platformtest+run-next-user@example.test" });
  await nextRun.cleanup(db);

  assert.deepEqual(db.state.users.map((user) => user.id), [10]);
  assert.deepEqual(db.calls, [{ model: "user", where: { OR: [{ id: 11, email: "platformtest+run-next-user@example.test" }] } }]);
});

test("each test process gets a distinct run identifier", () => {
  const first = createRunScope();
  const second = createRunScope();
  assert.notEqual(first.runId, second.runId);
  assert.throws(() => first.trackUser({ id: 1, email: "inherited@example.test" }), TypeError);
});
