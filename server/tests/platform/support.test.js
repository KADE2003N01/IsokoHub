// G7: support cases. Customers and vendors open cases and see only their own; staff with
// support permissions reply, add internal notes (never shown to the requester), assign,
// escalate, resolve, close and reopen; every staff action is audited.
import { test, after } from "node:test";
import { Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, ordinaryToken, cleanup, trackCleanup } from "./harness.js";

const api = new Api();
after(() => cleanup(api));
// The Admin Portal's step-up dialog: a two-factor code unlocks ONE kind of action on top of
// `token` (platform/auth/unlocks.js); kinds already unlocked are kept. On changeAs routes the
// unlock is checked BEFORE the service's permission check, so a refusal is only proven with
// the kind unlocked.
async function unlock(api, token, user, key, kind) {
  const u = await api.call("POST", "/platform/auth/step-up", { token, body: { code: await fresh(user.id, key), kind } });
  if (u.status !== 200 || !u.data?.token) throw new Error(`step-up for ${kind} failed: ${JSON.stringify(u.data)}`);
  return u.data.token;
}

test("support cases", async (t) => {
  await prepareDatabase();
  await api.start();
  const owner = await makeUser("sp-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  let O = await signIn(api, owner, ownerKey);
  const agent = await makeAdmin("sp-agent", { permissions: [] });
  await prisma.adminResponsibility.create({ data: { admin_id: agent.id, responsibility_key: "customer_support" } });
  const agentKey = await enrolDirectly(agent);
  let A = await signIn(api, agent, agentKey);
  const viewer = await makeAdmin("sp-viewer", { permissions: [] });
  await prisma.adminResponsibility.create({ data: { admin_id: viewer.id, responsibility_key: "order_operations" } }); // support.view only
  const V = await signIn(api, viewer, await enrolDirectly(viewer));
  const outsider = await makeAdmin("sp-outsider", { permissions: ["payments.view"] });
  const X = await signIn(api, outsider, await enrolDirectly(outsider));
  const cust = await makeUser("sp-cust");
  const other = await makeUser("sp-other");
  const CT = ordinaryToken(cust);
  const call = (m, p, token, body) => api.call(m, p, { token, body });

  let r = await call("POST", "/support/cases", CT, { category: "nonsense", subject: "Help", message: "Something went wrong" });
  await check(t, r.status === 400, "unknown category → 400", r.status);
  r = await call("POST", "/support/cases", null, { category: "question", subject: "Help me", message: "Something went wrong with my account" });
  await check(t, r.status === 401, "opening a case needs a signed-in account", r.status);
  r = await call("POST", "/support/cases", CT, { category: "order_problem", subject: "Cold food", message: "My order arrived cold and late today." });
  await check(t, r.status === 201 && /^CS-[0-9A-F]{8}$/.test(r.data.case?.reference || ""), "the customer opens a case with a reference", r.data);
  const id = r.data.case.id;
  trackCleanup((db) => db.supportCase.deleteMany({ where: { id } }));
  r = await call("GET", `/support/cases/${id}`, ordinaryToken(other));
  await check(t, r.status === 404, "another customer can't see it", r.status);
  r = await call("GET", "/support/cases", ordinaryToken(other));
  await check(t, r.status === 200 && r.data.cases.length === 0, "…or list it", r.data);

  r = await call("GET", "/platform/support/cases", X);
  await check(t, r.status === 403, "an admin without support permissions can't list cases", r.status);
  r = await call("GET", `/platform/support/cases/${id}`, V);
  await check(t, r.status === 200, "support.view can read a case", r.status);
  r = await call("POST", `/platform/support/cases/${id}/messages`, V, { message: "Looking into it" });
  await check(t, r.status === 403, "…but can't reply without support.manage", r.status);
  r = await call("POST", `/platform/support/cases/${id}/messages`, A, { message: "Sorry about that. We're checking with the shop." });
  await check(t, r.status === 200, "the agent replies", r.status);
  r = await call("POST", `/platform/support/cases/${id}/notes`, A, { note: "INTERNAL-NOTE: shop had a power cut" });
  await check(t, r.status === 200, "the agent adds an internal note", r.status);
  r = await call("POST", `/platform/support/cases/${id}/assign`, A, { adminId: cust.id });
  await check(t, r.status === 400, "cases can only be assigned to platform staff", r.status);
  r = await call("POST", `/platform/support/cases/${id}/assign`, A, { adminId: agent.id });
  await check(t, r.status === 200, "assigned to the agent", r.status);
  r = await call("POST", `/platform/support/cases/${id}/escalate`, A, { reason: "INTERNAL-REASON repeated issue with this shop" });
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED" && r.data.kind === "support.cases", "escalating needs the support.cases unlock first", r.data);
  A = await unlock(api, A, agent, agentKey, "support.cases");
  r = await call("POST", `/platform/support/cases/${id}/escalate`, A, {});
  await check(t, r.status === 400, "escalation needs a reason", r.status);
  r = await call("POST", `/platform/support/cases/${id}/escalate`, A, { reason: "INTERNAL-REASON repeated issue with this shop" });
  await check(t, r.status === 200, "escalated", r.status);

  r = await call("GET", `/support/cases/${id}`, CT);
  const seen = JSON.stringify(r.data);
  await check(t, r.status === 200 && seen.includes("checking with the shop") && r.data.case.status === "ESCALATED", "the customer sees the reply and the status", r.data?.case?.status);
  await check(t, !seen.includes("INTERNAL-NOTE") && !seen.includes("INTERNAL-REASON") && !seen.includes(agent.email) && !seen.includes(agent.name), "…but no internal note, internal reason or staff identity", seen.slice(0, 300));
  r = await call("GET", `/platform/support/cases/${id}`, A);
  await check(t, JSON.stringify(r.data).includes("INTERNAL-NOTE"), "staff see the internal note", r.status);

  r = await call("POST", `/platform/support/cases/${id}/close`, A, {});
  await check(t, r.status === 409, "can't close before resolving", r.status);
  r = await call("POST", `/platform/support/cases/${id}/resolve`, A, { resolution: "Refunded by the shop" });
  await check(t, r.status === 200, "resolved", r.status);
  r = await call("POST", `/support/cases/${id}/messages`, CT, { message: "Actually it happened again" });
  await check(t, r.status === 200 && r.data.case.status === "OPEN", "a customer reply reopens a resolved case", r.data?.case?.status);
  await call("POST", `/platform/support/cases/${id}/resolve`, A, { resolution: "Second refund issued" });
  r = await call("POST", `/platform/support/cases/${id}/close`, A, {});
  await check(t, r.status === 200, "closed", r.status);
  r = await call("POST", `/support/cases/${id}/messages`, CT, { message: "One more thing" });
  await check(t, r.status === 409, "a closed case takes no more messages", r.status);
  O = await unlock(api, O, owner, ownerKey, "support.cases");
  r = await call("POST", `/platform/support/cases/${id}/reopen`, O, { reason: "Customer called again" });
  await check(t, r.status === 200, "the owner reopens it", r.status);
  {
    const actions = new Set((await prisma.auditLog.findMany({ where: { target_type: "SupportCase", target_id: String(id) } })).map((a) => a.action));
    await check(t, ["support.replied", "support.assigned", "support.escalated", "support.resolved", "support.closed", "support.reopened"].every((a) => actions.has(a)), "staff actions are audited", [...actions]);
  }
});
