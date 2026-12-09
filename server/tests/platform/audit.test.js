// Audit log: append-only in the database (trigger), actor_label survives account deletion,
// platform-account events on the shop side are recorded, and 500 errors are logged safely.
import { test, after } from "node:test";
import { Api, prisma, check, prepareDatabase, makeUser, makeAdmin, PW, cleanup } from "./harness.js";

const api = new Api();
after(() => cleanup(api));

test("audit log is append-only and keeps attribution", async (t) => {
  await prepareDatabase();
  await api.start();
  const actor = await makeAdmin("au-actor");
  const row = await prisma.auditLog.create({
    data: { actor_id: actor.id, actor_label: actor.email, actor_role: "PLATFORM_ADMIN", action: "test.append_only", target_type: "User", target_id: String(actor.id), reason: "audit test", details: { n: 1 } },
  });
  const refused = (p) => p.then(() => "allowed", (e) => (String(e?.message).includes("append-only") ? "refused" : `error: ${e?.code || e?.message}`));

  await check(t, (await refused(prisma.auditLog.delete({ where: { id: row.id } }))) === "refused", "DELETE of an audit row → refused by the database");
  await check(t, (await refused(prisma.auditLog.deleteMany({ where: { action: "test.append_only" } }))) === "refused", "bulk DELETE → refused");
  await check(t, (await refused(prisma.$executeRaw`DELETE FROM "AuditLog" WHERE id = ${row.id}`)) === "refused", "raw SQL DELETE → refused");
  await check(t, (await refused(prisma.$executeRawUnsafe(`TRUNCATE "AuditLog"`))) === "refused", "TRUNCATE → refused");
  await check(t, (await prisma.auditLog.count({ where: { id: row.id } })) === 1, "the row is still there");
  for (const [label, data] of [["action", { action: "test.rewritten" }], ["reason", { reason: "changed" }], ["details", { details: { n: 2 } }], ["actor_label", { actor_label: "someone else" }], ["created_at", { created_at: new Date(0) }], ["actor_id to another account", { actor_id: (await makeUser("au-other")).id }]]) {
    await check(t, (await refused(prisma.auditLog.update({ where: { id: row.id }, data }))) === "refused", `UPDATE of ${label} → refused`);
  }
  await check(t, (await refused(prisma.auditLog.update({ where: { id: row.id }, data: { actor_id: null, reason: "sneaky" } }))) === "refused", "clearing actor_id together with another change → refused");
  {
    const same = await prisma.auditLog.findUnique({ where: { id: row.id } });
    await check(t, same.action === "test.append_only" && same.reason === "audit test" && same.actor_id === actor.id, "the row is unchanged");
  }

  // Deleting the account only clears actor_id (ON DELETE SET NULL); the label stays.
  await prisma.user.delete({ where: { id: actor.id } });
  {
    const kept = await prisma.auditLog.findUnique({ where: { id: row.id } });
    await check(t, kept && kept.actor_id === null && kept.actor_label === actor.email && kept.action === "test.append_only", "after the actor's account is deleted: row kept, actor_id empty, actor_label kept", kept);
  }
  {
    const [trigger] = await prisma.$queryRaw`SELECT tgname, tgenabled FROM pg_trigger WHERE tgname = 'AuditLog_append_only'`;
    await check(t, trigger?.tgenabled === "O", "trigger AuditLog_append_only exists and is enabled", trigger);
  }
});

test("platform-account events on the shop side are audited", async (t) => {
  const owner = await makeUser("au-owner", { role: "PLATFORM_OWNER" });
  let r = await api.call("POST", "/auth/login", { body: { email: owner.email, password: PW } });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_ACCOUNT", "shop login with the owner's right password → refused", r.data);
  const count = (action) => prisma.auditLog.count({ where: { action, target_id: String(owner.id) } });
  await check(t, (await count("platform.shop_login.refused")) === 1, "…and audited as platform.shop_login.refused");
  r = await api.call("POST", "/auth/login", { body: { email: owner.email, password: "Wrong-Password-1" } });
  await check(t, (await count("platform.shop_login.refused")) === 1, "a wrong password there is not (it reveals nothing)");

  const { signInWithGoogle } = await import("../../src/services/authService.js");
  const g = await signInWithGoogle({ googleId: `au-g-${Date.now()}`, email: owner.email, emailVerified: true, name: "x" }, "CUSTOMER").then(() => "signed in", (e) => e.code);
  await check(t, g === "GOOGLE_NOT_ALLOWED" && (await count("platform.google_login.refused")) === 1, "Google sign-in refused and audited", g);

  const mark = api.output.length;
  await api.call("POST", "/auth/forgot-password", { body: { email: owner.email } });
  let code;
  for (let i = 0; i < 50 && !code; i++) {
    code = /password reset code is: (\d{6})/.exec(api.output.slice(mark))?.[1];
    if (!code) await new Promise((res) => setTimeout(res, 100));
  }
  for (let i = 0; i < 20 && (await count("platform.password.reset_requested")) === 0; i++) await new Promise((res) => setTimeout(res, 100));
  await check(t, (await count("platform.password.reset_requested")) === 1, "a reset request for a platform account is audited");
  r = await api.call("POST", "/auth/reset-password/verify", { body: { email: owner.email, code } });
  r = await api.call("POST", "/auth/reset-password", { body: { resetToken: r.data?.resetToken, password: "Another-Owner-Pass-3" } });
  const a = await prisma.auditLog.findFirst({ where: { action: "platform.password.reset", target_id: String(owner.id) } });
  await check(t, r.status === 200 && a?.actor_label === owner.email && a.details.two_factor_unchanged === true && a.ip, "the reset itself is audited (with label and IP)", a);
  const rows = await prisma.auditLog.findMany({ where: { target_id: String(owner.id) } });
  await check(t, !JSON.stringify(rows).includes("Another-Owner-Pass-3") && !JSON.stringify(rows).includes(code), "no password or reset code in those rows");
});

test("500 errors are logged without query values or connection strings", async (t) => {
  const { errorHandler } = await import("../../src/middleware/errorHandler.js");
  const lines = [];
  const original = console.error;
  console.error = (...a) => lines.push(a.join(" "));
  try {
    const err = new Error(
      'Invalid `prisma.user.create()` invocation:\n\n  data: { email: "private.person@example.com", password_hash: "$2b$12$abcdefghijklmnopqrstuv", token: "eyJhbGciOi.secret" }\nUnique constraint failed',
    );
    err.code = "P2002";
    err.name = "PrismaClientKnownRequestError";
    const err2 = new Error("connect failed postgresql://user:pa55word@db.example.com/main for user private.person@example.com");
    let status;
    const res = { status(s) { status = s; return this; }, json() { return this; } };
    errorHandler(err, { method: "POST", originalUrl: "/api/v1/x?token=abc" }, res, () => {});
    errorHandler(err2, { method: "GET", originalUrl: "/api/v1/y" }, res, () => {});
    const text = lines.join("\n");
    await check(t, status === 500 && /PrismaClientKnownRequestError \[P2002\]/.test(text), "logs the error name and code");
    await check(t, !/private\.person|\$2b\$|eyJhbGciOi|pa55word|token=abc/.test(text), "no email, hash, token, password or query string in the log", text);
  } finally {
    console.error = original;
  }
});
