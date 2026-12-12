// Appointment without an IsokoHub work email of the administrator's own (migration j):
//  * an empty work email still starts onboarding; the link goes to the person's own account
//    email and they sign in with their Account ID;
//  * a work email already used by another account (a shared team mailbox) is kept as a contact
//    address only; never the sign-in email, never where the invitation goes;
//  * the applicant's own email is refused as a work email;
//  * CANDIDATE accounts can be appointed through recruitment, but not directly.
import { test, after } from "node:test";
import {
  Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, remember, cleanup, mail, trackCleanup, ordinaryToken,
} from "./harness.js";

const api = new Api();
const NEW_PW = "Onboarding-Pass-2026";
const vacancyIds = [];
const emailLessAdminIds = []; // platform accounts without an email: not trackable by run email
trackCleanup(async (db) => {
  if (emailLessAdminIds.length) {
    // Only this run's email-less platform administrators (role and missing email both checked).
    await db.user.deleteMany({ where: { id: { in: emailLessAdminIds }, email: null, role: "PLATFORM_ADMIN" } });
  }
  if (vacancyIds.length) {
    await db.application.deleteMany({ where: { vacancy_id: { in: vacancyIds } } });
    await db.vacancy.deleteMany({ where: { id: { in: vacancyIds } } });
  }
});
after(() => cleanup(api));

const tokenFrom = (out, email) => {
  const at = out.lastIndexOf(`To: ${email}`);
  const m = at >= 0 && out.slice(at).match(/onboarding\?token=([A-Za-z0-9_\-%]+)/);
  return m ? decodeURIComponent(m[1]) : null;
};

/** An application already at ACCEPTED with an accepted offer (the steps before are tested elsewhere). */
async function acceptedApplication(user, title) {
  const vacancy = await prisma.vacancy.create({ data: { title, summary: "Test vacancy summary", description: "Test vacancy description for appointment tests.", employment_type: "CONTRACTOR", status: "CLOSED" } });
  vacancyIds.push(vacancy.id);
  const profile = await prisma.candidateProfile.upsert({ where: { user_id: user.id }, update: {}, create: { user_id: user.id } });
  const app = await prisma.application.create({ data: { vacancy_id: vacancy.id, candidate_id: profile.id, status: "ACCEPTED", application_data: { legalName: user.name } } });
  await prisma.offer.create({ data: { application_id: app.id, title, employment_type: "CONTRACTOR", terms: "Test terms", status: "ACCEPTED", responsibility_keys: ["customer_support"] } });
  return app;
}

test("appointment without a work email, shared work email, CANDIDATE via recruitment only", async (t) => {
  await prepareDatabase();
  await api.start();
  const owner = await makeUser("ne-owner", { role: "PLATFORM_OWNER" });
  const O = await signIn(api, owner, await enrolDirectly(owner));
  const call = (m, p, body) => api.call(m, p, { token: O, body });
  const team = await makeAdmin("ne-team-mailbox", { permissions: ["customers.view"] }); // already uses the shared address
  const cand = await makeUser("ne-candidate", { role: "CANDIDATE", name: "Nadia Candidate" });
  const cust = await makeUser("ne-customer", { name: "Eric Customer" });

  // CANDIDATE: never directly.
  let r = await call("POST", "/platform/admins/appointments", { source: "DIRECT", from: String(cand.id), platformEmail: mail("ne-direct"), responsibilities: ["customer_support"], employmentType: "CONTRACTOR", reason: "Direct attempt" });
  await check(t, r.status === 400 && /through recruitment/.test(r.data?.error), "a CANDIDATE account can't be appointed directly", r.data);
  await check(t, (await prisma.user.count({ where: { email: mail("ne-direct") } })) === 0, "…and nothing was created");

  // CANDIDATE via recruitment, no work email at all.
  const candApp = await acceptedApplication(cand, "Support Agent (no email)");
  r = await call("POST", `/platform/recruitment/applications/${candApp.id}/onboarding`, { platformEmail: cand.email, reason: "Own email as work email" });
  await check(t, r.status === 409 && /different address/.test(r.data?.error), "the applicant's own email is refused as the work email", r.data);
  r = await call("POST", `/platform/recruitment/applications/${candApp.id}/onboarding`, { platformEmail: "  ", reason: "Offer accepted, no work email yet" });
  if (r.data?.admin?.id) emailLessAdminIds.push(r.data.admin.id);
  const staffId = r.data?.admin?.id;
  await check(t, r.status === 201 && r.data.admin.status === "PENDING_ONBOARDING" && r.data.signIn?.with === "accountId" && /^[1-9]\d{7}$/.test(r.data.signIn.accountId) && r.data.invitation?.recipient === cand.email, "empty work email → onboarding starts; link to the applicant's own email; sign-in by Account ID", r.data);
  const staff = await prisma.user.findUnique({ where: { id: staffId }, include: { platform_admin: true, staff_records: true } });
  const inv = await prisma.platformInvitation.findFirst({ where: { admin_user_id: staffId }, orderBy: { id: "desc" } });
  const candAfter = await prisma.user.findUnique({ where: { id: cand.id } });
  const appAfter = await prisma.application.findUnique({ where: { id: candApp.id } });
  await check(t, staff.email === null && staff.role === "PLATFORM_ADMIN" && staff.staff_records[0]?.work_email === null && staff.platform_admin.linked_user_id === cand.id && inv.email === cand.email && candAfter.role === "CANDIDATE" && candAfter.email === cand.email && appAfter.status === "ONBOARDING", "separate email-less platform account, linked to the unchanged CANDIDATE account; application ONBOARDING", { email: staff.email, inv: inv.email, role: candAfter.role, status: appAfter.status });

  // The database refuses an email-less account for any other role.
  const refused = await prisma.$executeRawUnsafe(`UPDATE "User" SET email = NULL WHERE id = ${cust.id}`).then(() => "allowed", (e) => e.meta?.code || e.code || "refused");
  await check(t, refused !== "allowed" && (await prisma.user.findUnique({ where: { id: cust.id } })).email === cust.email, "a customer account can't lose its email (database CHECK)", refused);

  // Candidate Portal: only the appointed person can open their setup page.
  const CT = ordinaryToken(cand);
  r = await api.call("POST", `/careers/me/applications/${candApp.id}/admin-onboarding`, { token: ordinaryToken(cust) });
  await check(t, r.status === 404, "someone else can't open this appointee's Admin Portal setup", r.status);
  r = await api.call("GET", `/careers/me/applications/${candApp.id}`, { token: CT });
  await check(t, r.status === 200 && r.data.application.adminOnboarding?.accountId === staff.user_ref && r.data.application.adminOnboarding.signInWith === "accountId" && r.data.application.adminOnboarding.invitationAccepted === false, "the candidate sees their Admin Portal Account ID and progress", r.data?.application?.adminOnboarding);
  r = await api.call("POST", `/careers/me/applications/${candApp.id}/admin-onboarding`, { token: CT });
  const portalToken = r.data?.url && new URL(r.data.url, "http://x").searchParams.get("token");
  remember(portalToken);
  await check(t, r.status === 200 && r.data.url.startsWith("/admin/onboarding?token=") && !!portalToken, "the candidate opens their setup page from the Candidate Portal (same-origin link)", { status: r.status });
  const viaPortal = await prisma.platformInvitation.findFirst({ where: { admin_user_id: staffId }, orderBy: { id: "desc" } });
  await check(t, viaPortal.email_error_code === "CANDIDATE_PORTAL" && viaPortal.revoked_at === null, "the portal-opened invitation is recorded as such");

  // Onboarding through the portal link, then sign-in by Account ID.
  const emailed = tokenFrom(api.output, cand.email);
  r = await api.call("POST", "/platform/onboarding/inspect", { body: { token: emailed } });
  await check(t, r.status === 400, "opening setup in the portal replaced the emailed link", r.status);
  const token = portalToken;
  r = await api.call("POST", "/platform/onboarding/inspect", { body: { token } });
  await check(t, r.status === 200 && r.data.email === null && r.data.accountId === staff.user_ref && r.data.signInWith === "accountId", "the link shows the Account ID to sign in with", r.data);
  r = await api.call("POST", "/platform/onboarding/accept", { body: { token, password: NEW_PW } });
  await check(t, r.status === 200 && r.data.signInWith === "accountId" && r.data.accountId === staff.user_ref, "password set through the link", r.data);
  r = await api.call("POST", `/careers/me/applications/${candApp.id}/admin-onboarding`, { token: CT });
  await check(t, r.status === 409, "after the password is set, the portal points to sign-in instead of a new link", r.status);
  r = await api.call("POST", "/platform/auth/login", { body: { email: cand.email, password: NEW_PW } });
  await check(t, r.status === 401 || r.status === 400, "the applicant's own email doesn't sign in to the platform account", r.status);
  r = await api.call("POST", "/platform/auth/login", { body: { email: staff.user_ref, password: "Wrong-Password-1" } });
  await check(t, r.status === 401, "Account ID with a wrong password → refused", r.status);
  r = await api.call("POST", "/platform/auth/login", { body: { email: staff.user_ref, password: NEW_PW } });
  await check(t, r.status === 200 && r.data.step === "setup" && !r.data.token, "Account ID + password → two-factor setup (no session before activation)", r.data);
  const ticket = r.data?.ticket;
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket } });
  const key = r.data?.manualKey;
  remember(key, r.data?.otpauthUrl);
  r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket, code: await fresh(staffId, key) } });
  remember(r.data?.recoveryCodes);
  await check(t, r.status === 200 && r.data.step === "acknowledge" && !r.data.token, "2FA confirmed during onboarding, still no session", { step: r.data?.step });

  // Shared team mailbox: kept as contact only.
  const custApp = await acceptedApplication(cust, "Support Agent (shared mailbox)");
  r = await call("POST", `/platform/recruitment/applications/${custApp.id}/onboarding`, { platformEmail: team.email.toUpperCase(), reason: "Offer accepted, team mailbox" });
  if (r.data?.admin?.id) emailLessAdminIds.push(r.data.admin.id);
  const shared = r.data?.admin?.id && (await prisma.user.findUnique({ where: { id: r.data.admin.id }, include: { staff_records: true } }));
  await check(t, r.status === 201 && r.data.signIn?.with === "accountId" && r.data.invitation?.recipient === cust.email && shared?.email === null && shared?.staff_records[0]?.work_email === team.email, "a work email already in use is shared: contact only, invitation to the person's own email", r.data);
  r = await call("GET", `/platform/admins/${shared?.id}`);
  await check(t, r.status === 200 && r.data.admin.workEmail === team.email && r.data.admin.signInWith === "accountId" && r.data.admin.email === null, "the administrator view shows the shared work email and Account ID sign-in", r.data?.admin);
  const teamAfter = await prisma.user.findUnique({ where: { id: team.id } });
  await check(t, teamAfter.email === team.email && teamAfter.role === "PLATFORM_ADMIN", "the mailbox's existing account is untouched");

  // Resend for an email-less administrator goes to the linked account email again.
  r = await call("POST", `/platform/admins/${shared.id}/invitation/resend`, { reason: "Resend for shared" });
  const resent = await prisma.platformInvitation.findFirst({ where: { admin_user_id: shared.id }, orderBy: { id: "desc" } });
  await check(t, r.status === 200 && resent.email === cust.email, "resending goes to the person's own account email", { status: r.status, to: resent?.email });
});
