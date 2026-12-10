// G5: appointment of an administrator (direct), onboarding (invitation → password → 2FA →
// recovery codes acknowledged → owner activation), responsibilities and their removal, and
// revocation during onboarding. No session is ever issued before activation.
import { test, after } from "node:test";
import {
  Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, remember, cleanup, mail, trackUser,
} from "./harness.js";

const api = new Api();
after(() => cleanup(api));
const NEW_PW = "Onboarding-Pass-2026";
const tokenFrom = (out, email) => {
  // The dev email console prints the onboarding link for this address (nothing is sent).
  const at = out.lastIndexOf(`To: ${email}`);
  const m = at >= 0 && out.slice(at).match(/onboarding\?token=([A-Za-z0-9_\-%]+)/);
  return m ? decodeURIComponent(m[1]) : null;
};

test("direct appointment → onboarding → activation", async (t) => {
  await prepareDatabase();
  await api.start();
  const owner = await makeUser("ap-owner", { role: "PLATFORM_OWNER" });
  const ownerSession = await signIn(api, owner, await enrolDirectly(owner));
  const other = await makeAdmin("ap-other", { permissions: ["customers.view"] });
  const otherSession = await signIn(api, other, await enrolDirectly(other));
  const person = await makeUser("ap-person");
  const platformEmail = mail("ap-staff");
  const body = { source: "DIRECT", from: String(person.id), platformEmail, responsibilities: ["customer_support"], permissions: ["orders.view"], employmentType: "CONTRACTOR", title: "Support agent", reason: "Hiring a support agent" };

  let r = await api.call("POST", "/platform/admins/appointments", { token: otherSession, body });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", "an admin can't appoint", r.data);
  r = await api.call("POST", "/platform/admins/appointments", { token: ownerSession, body: { ...body, responsibilities: [], permissions: [] } });
  await check(t, r.status === 400, "no responsibility and no permission → refused (never every permission by default)", r.data);
  r = await api.call("POST", "/platform/admins/appointments", { token: ownerSession, body: { ...body, permissions: ["admins.manage"] } });
  await check(t, r.status === 400, "owner-only powers can't be granted", r.data);
  r = await api.call("POST", "/platform/admins/appointments", { token: ownerSession, body: { ...body, platformEmail: person.email } });
  await check(t, r.status === 409, "the platform email must differ from every existing account", r.data);
  r = await api.call("POST", "/platform/admins/appointments", { token: ownerSession, body: { ...body, platformEmail: "not-an-email" } });
  await check(t, r.status === 400, "an invalid platform email is refused", r.data);
  r = await api.call("POST", "/platform/admins/appointments", { token: ownerSession, body: { ...body, from: other.email, platformEmail: mail("ap-existing-admin") } });
  await check(t, r.status === 400, "an existing platform administrator cannot be appointed as a marketplace user", r.data);
  r = await api.call("POST", "/platform/admins/appointments", { token: ownerSession, body });
  await check(t, r.status === 201 && r.data.admin?.status === "PENDING_ONBOARDING" && r.data.admin?.grants.includes("orders.view") && r.data.invitation?.emailStatus === "NOT_SENT" && !JSON.stringify(r.data).includes("token="), "owner appoints with individual grants; console mode is marked not sent, and the link is never in the API response", r.data);
  const staffId = r.data.admin.id;
  const A = `/platform/admins/${staffId}`;
  {
    const staff = await prisma.user.findUnique({ where: { id: staffId }, include: { platform_admin: true, staff_records: true } });
    if (staff) trackUser(staff);
    const p = await prisma.user.findUnique({ where: { id: person.id } });
    await check(t, staff.email === platformEmail && staff.password_hash === null && staff.platform_admin.linked_user_id === person.id && staff.staff_records[0]?.employment_type === "CONTRACTOR", "a separate platform account, linked, with a staff record", { email: staff.email, link: staff.platform_admin.linked_user_id, rec: staff.staff_records });
    await check(t, p.role === "CUSTOMER" && p.token_version === person.token_version, "the marketplace account is untouched");
  }
  r = await api.call("POST", "/platform/admins/appointments", { token: ownerSession, body: { ...body, platformEmail: mail("ap-staff-2") } });
  await check(t, r.status === 409, "one live appointment per marketplace account", r.data);

  // Before onboarding: no way in.
  const firstToken = tokenFrom(api.output, platformEmail);
  r = await api.call("POST", `${A}/invitation/resend`, { token: ownerSession, body: { reason: "Test invitation resend" } });
  const token = tokenFrom(api.output, platformEmail);
  await check(t, r.status === 200 && r.data.invitation?.emailStatus === "NOT_SENT" && token && token !== firstToken, "resending creates a fresh link and truthfully reports that dev console mode did not send email", r.data);
  r = await api.call("POST", "/platform/onboarding/inspect", { body: { token: firstToken } });
  await check(t, r.status === 400, "resending invalidates the previous link", r.data);
  remember(token);
  r = await api.call("POST", `${A}/activate`, { token: ownerSession, body: { reason: "Too early" } });
  await check(t, r.status === 409 && /invitation not accepted/.test(r.data?.error), "activation before onboarding → refused, listing what's missing", r.data);
  await check(t, !!token, "the onboarding link went to the platform email (dev console)");
  r = await api.call("POST", "/platform/onboarding/inspect", { body: { token: "nope" } });
  await check(t, r.status === 400 && r.data?.code === "INVITATION_INVALID", "a wrong link → refused", r.data);
  r = await api.call("POST", "/platform/onboarding/inspect", { body: { token } });
  await check(t, r.status === 200 && r.data.email === platformEmail && r.data.responsibilities.includes("Customer Support"), "the link shows who and which responsibilities", r.data);
  r = await api.call("POST", "/platform/onboarding/accept", { body: { token, password: "short" } });
  await check(t, r.status === 400, "a weak password → refused", r.status);
  r = await api.call("POST", "/platform/onboarding/accept", { body: { token, password: NEW_PW } });
  await check(t, r.status === 200, "password set through the link", r.data);
  r = await api.call("POST", "/platform/onboarding/accept", { body: { token, password: NEW_PW } });
  await check(t, r.status === 400, "the link works once", r.status);
  r = await api.call("POST", `${A}/invitation/resend`, { token: ownerSession, body: { reason: "Already accepted" } });
  await check(t, r.status === 409, "an accepted invitation cannot be resent", r.data);

  // Sign-in during onboarding: 2FA setup, recovery codes, acknowledgement, never a session.
  r = await api.call("POST", "/platform/auth/login", { body: { email: platformEmail, password: NEW_PW } });
  await check(t, r.status === 200 && r.data.step === "setup" && !r.data.token, "first sign-in → two-factor setup", r.data);
  const ticket = r.data.ticket;
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket } });
  const key = r.data?.manualKey;
  remember(key, r.data?.otpauthUrl);
  r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket, code: await fresh(staffId, key) } });
  remember(r.data?.recoveryCodes);
  await check(t, r.status === 200 && r.data.step === "acknowledge" && r.data.recoveryCodes?.length === 10 && !r.data.token, "2FA confirmed → recovery codes shown, still no session", { ...r.data });
  const ackTicket = r.data.ticket;
  r = await api.call("POST", "/platform/auth/onboarding/acknowledge", { body: { ticket: ackTicket } });
  await check(t, r.status === 400 && r.data?.code === "CONFIRMATION_REQUIRED", "acknowledgement needs explicit confirmation", r.data);
  r = await api.call("POST", "/platform/auth/onboarding/acknowledge", { body: { ticket: ackTicket, confirmed: true } });
  await check(t, r.status === 200 && r.data.awaitingActivation === true && !r.data.token, "codes acknowledged → awaiting the owner", r.data);
  r = await api.call("POST", "/platform/auth/login", { body: { email: platformEmail, password: NEW_PW } });
  const v = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: r.data?.ticket, code: await fresh(staffId, key) } });
  await check(t, v.status === 403 && v.data?.code === "PLATFORM_AWAITING_ACTIVATION" && !v.data.token, "a correct code before activation → PLATFORM_AWAITING_ACTIVATION, no session", v.data);
  r = await api.call("GET", "/platform/admins/invitations", { token: ownerSession });
  await check(t, r.status === 200 && JSON.stringify(r.data).includes(String(staffId)) && r.data.invitations?.some((i) => i.adminId === staffId && i.status === "ACCEPTED" && i.emailStatus === "NOT_SENT"), "owner sees the pending onboarding list plus accepted invitation and email statuses", r.data);

  // Activation.
  r = await api.call("POST", `${A}/activate`, { token: ownerSession, body: { reason: "Onboarding verified" } });
  await check(t, r.status === 200 && r.data.admin.status === "ACTIVE", "owner activates → ACTIVE", r.data?.admin?.status);
  const staffSession = await signIn(api, { id: staffId, email: platformEmail }, key, NEW_PW);
  r = await api.call("GET", "/platform/auth/me", { token: staffSession });
  await check(t, r.status === 200 && r.data.permissions.includes("support.manage") && r.data.permissions.includes("orders.view") && !r.data.permissions.includes("customers.suspend"), "the new admin signs in with responsibility and individually assigned permissions only", r.data?.permissions);
  r = await api.call("POST", `${A}/activate`, { token: ownerSession, body: { reason: "Twice" } });
  await check(t, r.status === 409, "activating twice → 409", r.status);
  {
    // Terminal reports (read-only) for a direct appointment.
    const reports = await import("../../src/platform/reports/directory.js");
    const { terminalActor } = await import("../../src/platform/actors.js");
    const reader = terminalActor("read-only");
    const j = await reports.journey(reader, { adminId: String(staffId) });
    await check(t, j.steps.slice(0, 11).every((x) => x.status === "N/A") && j.application === null, "direct appointment: recruitment steps are N/A, not invented", j.steps.slice(0, 11).map((x) => x.status));
    await check(t, j.steps[11].status === "DONE" && j.steps[13].status === "DONE" && j.steps[14].status === "DONE" && j.steps[15].status === "DONE" && j.steps[16].status === "DONE" && j.steps[16].by, "account, invitation, 2FA, recovery codes and activation are DONE with actor", j.steps.slice(11));
    await check(t, j.steps[12].status === "FAILED" && /console mode/.test(j.steps[12].note), "Brevo acceptance is separate from the applicant accepting the invitation", j.steps[12]);
    await check(t, /^Complete/.test(j.nextAction), "next action: complete", j.nextAction);

    const page = await reports.enrichAdmins(reader, { admins: [(await (await import("../../src/platform/admins/adminService.js")).get(reader, String(staffId))).admin] });
    const a = page.admins[0];
    await check(t, a.securityState.twoFactorEnabled && a.securityState.recoveryCodesLeft === 10 && a.lastSignIn && a.onboardingDates.invitationAcceptedAt && a.onboardingDates.recoveryCodesAcknowledgedAt && a.effectivePermissionCount === a.permissions.length, "admin list: security counts, last sign-in and onboarding dates", { ...a.securityState, lastSignIn: a.lastSignIn });
    const text = JSON.stringify(page);
    await check(t, !/totp_secret|code_hash|password_hash|\$2[aby]\$/.test(text), "the admin report carries no secret or hash", null);
    const people = await reports.platformPeople(reader);
    await check(t, people.people.some((p) => p.id === owner.id && p.role === "OWNER" && /ALL/.test(p.permissions)) && people.people.some((p) => p.id === staffId && p.role === "ADMIN" && p.status === "ACTIVE"), "owner:list marks the owner and the administrators", people.people.map((p) => [p.id, p.role, p.status]));
  }

  // Responsibilities: add (owner), remove keeps permissions another source still grants.
  await prisma.platformAdmin.update({ where: { user_id: staffId }, data: { permissions: ["orders.view"] } });
  r = await api.call("POST", `${A}/responsibilities`, { token: ownerSession, body: { key: "finance", reason: "Covering finance" } });
  await check(t, r.status === 200 && (await api.call("GET", "/platform/auth/me", { token: staffSession })).data.permissions.includes("payments.view"), "a responsibility added → its permissions apply on the next request", r.data);
  r = await api.call("DELETE", `${A}/responsibilities/finance`, { token: ownerSession, body: { reason: "Cover ended" } });
  const perms = (await api.call("GET", "/platform/auth/me", { token: staffSession })).data.permissions;
  await check(t, r.status === 200 && !perms.includes("payments.view") && perms.includes("orders.view"), "removing it takes payments.view away; orders.view stays (individual grant and customer_support)", perms);
  {
    const a = await prisma.auditLog.findFirst({ where: { action: "admin.responsibility_removed", target_id: String(staffId) }, orderBy: { id: "desc" } });
    await check(t, a && (a.details.permissions_removed || []).includes("payments.view") && !a.details.permissions_removed.includes("orders.view"), "the audit lists exactly the permissions actually lost", a?.details);
  }
  r = await api.call("POST", `${A}/responsibilities`, { token: ownerSession, body: { key: "no_such_thing", reason: "Typo test" } });
  await check(t, r.status === 400, "unknown responsibility → 400", r.status);

  // Revocation during onboarding; revoked can't come back; a new appointment is then possible.
  const person2 = await makeUser("ap-person-2");
  r = await api.call("POST", "/platform/admins/appointments", { token: ownerSession, body: { ...body, from: person2.email, platformEmail: mail("ap-staff-3") } });
  const pendingId = r.data?.admin?.id;
  if (pendingId) trackUser({ id: pendingId, email: mail("ap-staff-3") });
  const token2 = tokenFrom(api.output, mail("ap-staff-3"));
  r = await api.call("POST", `/platform/admins/${pendingId}/revoke`, { token: ownerSession, body: { reason: "Offer withdrawn" } });
  await check(t, r.status === 200 && r.data.admin.status === "REVOKED", "an onboarding appointment can be revoked", r.data?.admin?.status);
  r = await api.call("POST", "/platform/onboarding/accept", { body: { token: token2, password: NEW_PW } });
  await check(t, r.status === 400, "…and its onboarding link stops working", r.status);
  r = await api.call("POST", `/platform/admins/${pendingId}/restore`, { token: ownerSession, body: { reason: "Changed my mind" } });
  await check(t, r.status === 409, "revoked can't be reinstated", r.status);
  r = await api.call("POST", "/platform/admins/appointments", { token: ownerSession, body: { ...body, from: person2.email, platformEmail: mail("ap-staff-4") } });
  if (r.data?.admin?.id) trackUser({ id: r.data.admin.id, email: mail("ap-staff-4") });
  await check(t, r.status === 201, "after a revocation the person can be appointed again (new account)", r.status);

  const person3 = await makeUser("ap-person-expired");
  const expiredEmail = mail("ap-staff-expired");
  r = await api.call("POST", "/platform/admins/appointments", { token: ownerSession, body: { ...body, from: person3.email, platformEmail: expiredEmail } });
  const expiredAdminId = r.data?.admin?.id;
  if (expiredAdminId) trackUser({ id: expiredAdminId, email: expiredEmail });
  const expiredToken = tokenFrom(api.output, expiredEmail);
  await prisma.platformInvitation.updateMany({ where: { admin_user_id: expiredAdminId }, data: { expires_at: new Date(Date.now() - 1000) } });
  r = await api.call("POST", "/platform/onboarding/inspect", { body: { token: expiredToken } });
  await check(t, r.status === 400, "an expired invitation link is refused", r.data);
  r = await api.call("GET", "/platform/admins/invitations", { token: ownerSession });
  await check(t, r.status === 200 && r.data.invitations?.some((i) => i.adminId === expiredAdminId && i.status === "EXPIRED"), "the Owner sees expired invitation status", r.data);
});
