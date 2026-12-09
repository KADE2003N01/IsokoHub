// G6: Careers, the Candidate Portal and Owner recruitment. Candidates are ordinary customer
// accounts (R1); they see only their own applications and documents; the recruitment
// assistant can assist but never decide; decisions are the owner's; an accepted offer moves
// to the appointment workflow (PENDING_ONBOARDING) without touching the candidate's account.
import { test, after } from "node:test";
import {
  Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, ordinaryToken, randomIp, cleanup, mail,
} from "./harness.js";

const api = new Api();
const vacancyIds = [];
after(async () => {
  await prisma.user.deleteMany({ where: { email: { startsWith: "platformtest+" } } });
  await prisma.application.deleteMany({ where: { vacancy_id: { in: vacancyIds } } });
  await prisma.vacancy.deleteMany({ where: { id: { in: vacancyIds } } });
  await cleanup(api);
});

test("careers, candidate portal and owner recruitment", async (t) => {
  await prepareDatabase();
  await api.start();
  const owner = await makeUser("rc-owner", { role: "PLATFORM_OWNER" });
  const O = await signIn(api, owner, await enrolDirectly(owner));
  const assistant = await makeAdmin("rc-assist", { permissions: [] });
  await prisma.adminResponsibility.create({ data: { admin_id: assistant.id, responsibility_key: "recruitment_assistant" } });
  const RA = await signIn(api, assistant, await enrolDirectly(assistant));
  const outsider = await makeAdmin("rc-outsider", { permissions: ["customers.view"] });
  const X = await signIn(api, outsider, await enrolDirectly(outsider));
  const alice = await makeUser("rc-alice");
  const bob = await makeUser("rc-bob");
  const unverified = await makeUser("rc-unverified", { email_verified_at: null });
  const AT = ordinaryToken(alice);
  const BT = ordinaryToken(bob);
  const call = (m, p, token, body) => api.call(m, p, { token, body });

  // ── Vacancies (owner) ──
  const vac = { title: "Customer Support Agent", summary: "Help IsokoHub customers with orders.", description: "You will answer customer questions, follow up orders and escalate disputes to the right team.", employmentType: "CONTRACTOR", location: "Kigali", responsibilityKeys: ["customer_support"] };
  let r = await call("POST", "/platform/recruitment/vacancies", RA, vac);
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", "the assistant can't create vacancies", r.data);
  r = await call("POST", "/platform/recruitment/vacancies", O, vac);
  await check(t, r.status === 201 && r.data.vacancy.status === "DRAFT", "owner creates a DRAFT vacancy", r.data);
  const vid = r.data.vacancy.id;
  vacancyIds.push(vid);
  r = await call("GET", `/careers/vacancies/${vid}`);
  await check(t, r.status === 404, "a draft isn't public", r.status);
  r = await call("POST", `/platform/recruitment/vacancies/${vid}/publish`, O);
  await check(t, r.status === 200, "published", r.data);
  r = await call("GET", "/careers/vacancies");
  await check(t, r.status === 200 && JSON.stringify(r.data).includes(`"id":${vid}`) && !JSON.stringify(r.data).match(/created_by|responsibility_keys/), "listed publicly without internal fields", r.data);
  r = await call("POST", "/platform/recruitment/vacancies", O, { ...vac, title: "Invite-only role", visibility: "INVITE_ONLY" });
  const hidden = r.data.vacancy.id;
  vacancyIds.push(hidden);
  await call("POST", `/platform/recruitment/vacancies/${hidden}/publish`, O);
  r = await call("GET", `/careers/vacancies/${hidden}`);
  await check(t, r.status === 404 && !JSON.stringify((await call("GET", "/careers/vacancies")).data).includes(`"id":${hidden}`), "an invite-only vacancy is not public", r.status);

  // ── Applying ──
  r = await call("POST", `/careers/vacancies/${vid}/apply`, null, { coverLetter: "x".repeat(40) });
  await check(t, r.status === 401, "applying needs a signed-in account", r.status);
  r = await call("POST", `/careers/vacancies/${vid}/apply`, ordinaryToken(unverified), { coverLetter: "I would love to help IsokoHub customers every day." });
  await check(t, r.status === 403 && r.data?.code === "EMAIL_NOT_VERIFIED", "an unverified email can't apply", r.data);
  r = await call("POST", `/careers/vacancies/${vid}/apply`, AT, { coverLetter: "too short" });
  await check(t, r.status === 400, "a too-short cover letter → 400", r.status);
  r = await call("POST", `/careers/vacancies/${vid}/apply`, AT, { coverLetter: "I would love to help IsokoHub customers every day." });
  await check(t, r.status === 201 && r.data.application.status === "SUBMITTED", "alice applies (a customer account)", r.data);
  const appId = r.data.application.id;
  r = await call("POST", `/careers/vacancies/${vid}/apply`, AT, { coverLetter: "I would love to help IsokoHub customers every day." });
  await check(t, r.status === 409, "applying twice → 409", r.status);
  r = await call("POST", `/careers/vacancies/${vid}/apply`, BT, { coverLetter: "I have three years of customer service experience." });
  const bobApp = r.data.application.id;
  {
    const a = await prisma.user.findUnique({ where: { id: alice.id } });
    await check(t, a.role === "CUSTOMER" && a.token_version === alice.token_version, "applying doesn't change the account");
  }

  // ── Candidate isolation ──
  r = await call("GET", `/careers/me/applications/${appId}`, BT);
  await check(t, r.status === 404, "bob can't see alice's application", r.status);
  r = await call("GET", "/careers/me/applications", BT);
  await check(t, r.status === 200 && r.data.applications.length === 1 && r.data.applications[0].id === bobApp, "bob lists only his own", r.data);
  r = await call("GET", "/platform/recruitment/applications", AT);
  await check(t, r.status === 401, "a candidate can't reach the recruitment API", r.status);
  r = await call("GET", "/platform/recruitment/applications", X);
  await check(t, r.status === 403, "an admin without recruitment permissions can't either", r.status);

  // ── Assistant: assist, never decide ──
  r = await call("GET", `/platform/recruitment/applications/${appId}`, RA);
  await check(t, r.status === 200 && r.data.application.cover_letter, "the assistant views the application", r.status);
  r = await call("POST", `/platform/recruitment/applications/${appId}/shortlist`, RA);
  await check(t, r.status === 200 && r.data.application.status === "SHORTLISTED", "assistant shortlists", r.data?.application?.status);
  r = await call("POST", `/platform/recruitment/applications/${appId}/requests`, RA, { message: "Please send a copy of your national ID." });
  await check(t, r.status === 200 && r.data.application.status === "INFO_REQUESTED", "assistant requests information", r.data?.application?.status);
  const reqId = r.data.application.requests.at(-1).id;
  r = await call("POST", `/platform/recruitment/applications/${appId}/notes`, RA, { note: "INTERNAL: strong candidate, check references" });
  await check(t, r.status === 200, "assistant adds an internal note", r.status);
  for (const [path, body] of [["approve", { reason: "Good fit overall" }], ["reject", { reason: "Not a fit" }], ["offers", { title: "Agent", terms: "x".repeat(30), employmentType: "CONTRACTOR" }], ["onboarding", {}]]) {
    r = await call("POST", `/platform/recruitment/applications/${appId}/${path}`, RA, body);
    await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", `the assistant can't ${path} (owner decision)`, r.data);
  }

  // ── Candidate answers with a private document ──
  r = await call("GET", `/careers/me/applications/${appId}`, AT);
  await check(t, r.status === 200 && !JSON.stringify(r.data).includes("INTERNAL: strong candidate"), "internal notes never reach the candidate", r.status);
  await check(t, r.data.application.requests.some((q) => q.id === reqId), "the candidate sees the request");
  const upload = async (token, file, name, type) => {
    const fd = new FormData();
    fd.append("response", "Here is my ID");
    fd.append("documents", new Blob([file], { type }), name);
    const res = await fetch(`${api.base}/careers/me/applications/${appId}/requests/${reqId}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "x-forwarded-for": randomIp() }, body: fd });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  r = await upload(AT, "not allowed", "script.html", "text/html");
  await check(t, r.status === 400, "a non-PDF/JPG/PNG upload → refused", r.data);
  r = await upload(BT, "%PDF-1.4 test", "id.pdf", "application/pdf");
  await check(t, r.status === 404, "bob can't answer alice's request", r.status);
  r = await upload(AT, "%PDF-1.4 test document", "id.pdf", "application/pdf");
  await check(t, r.status === 200 && r.data.application.documents.length === 1, "alice answers with a PDF", r.data);
  const docId = r.data.application.documents[0].id;
  const raw = async (path, token) => {
    const res = await fetch(api.base + path, { headers: { ...(token && { authorization: `Bearer ${token}` }), "x-forwarded-for": randomIp() } });
    return { status: res.status, text: await res.text(), cache: res.headers.get("cache-control") };
  };
  r = await raw(`/careers/me/applications/${appId}/documents/${docId}`, AT);
  await check(t, r.status === 200 && r.text.includes("%PDF-1.4 test document") && r.cache === "no-store", "alice downloads her document (no-store)", r.status);
  r = await raw(`/careers/me/applications/${appId}/documents/${docId}`, BT);
  await check(t, r.status === 404, "bob can't download it", r.status);
  r = await raw(`/platform/recruitment/applications/${appId}/documents/${docId}`, RA);
  await check(t, r.status === 200 && r.text.includes("%PDF"), "the recruitment assistant can", r.status);
  r = await raw(`/platform/recruitment/applications/${appId}/documents/${docId}`, X);
  await check(t, r.status === 403, "an admin without recruitment.view can't", r.status);
  r = await raw(`/uploads/../storage/private/x`, null);
  await check(t, r.status === 404 || r.status === 400, "private documents aren't under the public uploads path", r.status);
  {
    const d = await prisma.applicationDocument.findUnique({ where: { id: docId } });
    r = await raw(`/uploads/${d.stored_name}`, null);
    await check(t, r.status === 404, "…and not reachable by their stored name either", r.status);
  }

  // ── Owner decisions → offer → acceptance → appointment ──
  r = await call("POST", `/platform/recruitment/applications/${appId}/interviews`, RA, { kind: "INTERVIEW", scheduledAt: new Date(Date.now() + 864e5).toISOString(), location: "Video call" });
  await check(t, r.status === 200 && r.data.application.interviews.length === 1, "assistant schedules an interview", r.status);
  r = await call("POST", `/platform/recruitment/applications/${bobApp}/reject`, O, { reason: "Not enough experience for this role" });
  await check(t, r.status === 200 && r.data.application.status === "REJECTED", "owner rejects bob", r.data?.application?.status);
  r = await call("GET", `/careers/me/applications/${bobApp}`, BT);
  await check(t, r.status === 200 && r.data.application.status === "REJECTED" && !JSON.stringify(r.data).includes("Not enough experience"), "bob sees a neutral message, not the internal reason", r.data?.application?.events);
  r = await call("POST", `/platform/recruitment/applications/${appId}/offers`, O, { title: "Support Agent", terms: "Part-time contract, 20 hours a week, remote.", employmentType: "CONTRACTOR" });
  await check(t, r.status === 409, "no offer before approval", r.status);
  r = await call("POST", `/platform/recruitment/applications/${appId}/approve`, O, { reason: "Interview went well" });
  await check(t, r.status === 200 && r.data.application.status === "APPROVED", "owner approves", r.data?.application?.status);
  r = await call("POST", `/platform/recruitment/applications/${appId}/offers`, O, { title: "Support Agent", terms: "Part-time contract, 20 hours a week, remote.", employmentType: "CONTRACTOR", responsibilityKeys: ["customer_support"] });
  await check(t, r.status === 200 && r.data.application.status === "OFFERED", "owner issues an offer", r.data?.application?.status);
  r = await call("GET", `/careers/me/applications/${appId}`, AT);
  const offerId = r.data.application.offers[0]?.id;
  r = await call("POST", `/careers/me/applications/${appId}/offers/${offerId}`, BT, { decision: "accept" });
  await check(t, r.status === 404, "bob can't accept alice's offer", r.status);
  r = await call("POST", `/careers/me/applications/${appId}/offers/${offerId}`, AT, { decision: "accept" });
  await check(t, r.status === 200 && r.data.application.status === "ACCEPTED", "alice accepts", r.data?.application?.status);
  r = await call("POST", `/platform/recruitment/applications/${appId}/onboarding`, O, { platformEmail: mail("rc-alice-staff"), reason: "Offer accepted" });
  await check(t, r.status === 201 && r.data.admin.status === "PENDING_ONBOARDING", "owner starts onboarding → PENDING_ONBOARDING admin", r.data);
  {
    const pa = await prisma.platformAdmin.findUnique({ where: { user_id: r.data.admin.id }, include: { responsibilities: true } });
    const app = await prisma.application.findUnique({ where: { id: appId } });
    const a = await prisma.user.findUnique({ where: { id: alice.id } });
    await check(t, pa.appointment_source === "RECRUITMENT" && pa.application_id === appId && pa.linked_user_id === alice.id && pa.responsibilities.map((x) => x.responsibility_key).join() === "customer_support" && app.status === "ONBOARDING" && a.role === "CUSTOMER", "linked to the application and to alice's unchanged customer account", { pa, status: app.status });
  }
  r = await call("POST", `/platform/recruitment/applications/${appId}/onboarding`, O, { platformEmail: mail("rc-alice-staff-2"), reason: "Again" });
  await check(t, r.status === 409, "onboarding can't start twice", r.status);
  {
    const rows = await prisma.auditLog.findMany({ where: { target_type: "Application", target_id: String(appId) } });
    const actions = new Set(rows.map((x) => x.action));
    await check(t, ["recruitment.application_submitted", "recruitment.shortlisted", "recruitment.approved", "recruitment.offer_issued"].every((a) => actions.has(a)), "every step is audited", [...actions]);
  }
});
