// G6: Careers, the Candidate Portal and Owner recruitment. Candidates are ordinary customer
// accounts (R1); they see only their own applications and documents; the recruitment
// assistant can assist but never decide; decisions are the owner's; an accepted offer moves
// to the appointment workflow (PENDING_ONBOARDING) without touching the candidate's account.
import { test, after } from "node:test";
import { GENUINE_STATEMENT } from "./fixtures/statement.js";
import fs from "node:fs/promises";
import {
  Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, ordinaryToken, randomIp, cleanup, mail, trackCleanup, trackUser,
} from "./harness.js";
import { privatePath } from "../../src/middleware/privateUpload.js";

const api = new Api();
const vacancyIds = [];
trackCleanup(async (db) => {
  if (!vacancyIds.length) return;
  const docs = await db.applicationDocument.findMany({ where: { application: { vacancy_id: { in: vacancyIds } } }, select: { stored_name: true } });
  for (const doc of docs) {
    try {
      await fs.unlink(privatePath(doc.stored_name));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  await db.application.deleteMany({ where: { vacancy_id: { in: vacancyIds } } });
  await db.vacancy.deleteMany({ where: { id: { in: vacancyIds } } });
});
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

test("careers, candidate portal and owner recruitment", async (t) => {
  await prepareDatabase();
  await api.start();
  const owner = await makeUser("rc-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  let O = await signIn(api, owner, ownerKey);
  const assistant = await makeAdmin("rc-assist", { permissions: [] });
  await prisma.adminResponsibility.create({ data: { admin_id: assistant.id, responsibility_key: "recruitment_assistant" } });
  const assistantKey = await enrolDirectly(assistant);
  let RA = await signIn(api, assistant, assistantKey);
  const outsider = await makeAdmin("rc-outsider", { permissions: ["customers.view"] });
  const X = await signIn(api, outsider, await enrolDirectly(outsider));
  const alice = await makeUser("rc-alice");
  const bob = await makeUser("rc-bob");
  const unverified = await makeUser("rc-unverified", { email_verified_at: null });
  const AT = ordinaryToken(alice);
  const BT = ordinaryToken(bob);
  const call = (m, p, token, body) => api.call(m, p, { token, body });
  let r;
  const applicationData = {
    legalName: "Alice Applicant",
    idNumber: "1 1995 8 0012345 0 12",
    contactChannels: ["EMAIL"],
    phone: "0788123456",
    alternativePhone: "+250 788 111 222",
    country: "Rwanda",
    city: "Kigali",
    employmentStatus: "EMPLOYED",
    profileLinks: ["https://example.test/alice"],
    educationLevel: "Bachelor's degree",
    institution: "University of Rwanda",
    fieldOfStudy: "Business",
    graduationYear: 2022,
    experienceYears: 2,
    experienceSummary: "Two years supporting customers and resolving service issues.",
    skills: ["Customer support", "Writing"],
    softSkills: ["Communication", "Teamwork"],
    availableFrom: "2030-01-01",
    availableImmediately: false,
    declaration: true,
  };
  // Application statements must be 300–500 genuine words (anti-padding rules); a short opening + a real statement.
  const letter = (opening) => `${opening} ${GENUINE_STATEMENT}`;
  let requiredRequirementId;
  const applyForm = async (token, coverLetter, {
    withCv = true,
    withSupporting = true,
    duplicateSupporting = false,
    cvContent = "%PDF-1.4 valid CV",
    details = applicationData,
    optionalDocuments = [],
  } = {}) => {
    const fd = new FormData();
    fd.append("coverLetter", coverLetter);
    fd.append("applicationData", JSON.stringify(details));
    if (withCv) fd.append("cv", new Blob([cvContent], { type: "application/pdf" }), "cv.pdf");
    fd.append("id_document", new Blob(["%PDF-1.4 id"], { type: "application/pdf" }), "id.pdf");
    if (withSupporting) {
      fd.append(`requirement_${requiredRequirementId}`, new Blob(["%PDF-1.4 references"], { type: "application/pdf" }), "references.pdf");
    }
    if (duplicateSupporting) {
      fd.append(`requirement_${requiredRequirementId}`, new Blob(["%PDF-1.4 duplicate"], { type: "application/pdf" }), "duplicate-references.pdf");
    }
    for (const [category, content] of optionalDocuments) {
      fd.append(`optional_${category}`, new Blob([content], { type: "application/pdf" }), `${category.toLowerCase()}.pdf`);
    }
    const res = await fetch(`${api.base}/careers/vacancies/${vid}/apply`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-forwarded-for": randomIp() },
      body: fd,
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  };

  const candidateEmail = mail("candidate-registration");
  r = await call("POST", "/auth/register/candidate", null, { name: "Restricted Candidate", email: candidateEmail, password: "Candidate-Test-Pass-1", role: "PLATFORM_OWNER" });
  const registeredCandidate = await prisma.user.findUnique({ where: { email: candidateEmail } });
  if (registeredCandidate) trackUser(registeredCandidate);
  await check(t, r.status === 201 && registeredCandidate?.role === "CANDIDATE", "candidate registration forces the restricted role", { response: r.data, role: registeredCandidate?.role });
  await prisma.user.update({ where: { id: registeredCandidate.id }, data: { email_verified_at: new Date() } });
  const CT = ordinaryToken({ ...registeredCandidate, email_verified_at: new Date() });

  // ── Vacancies (owner) ──
  const vac = { title: "Customer Support Agent", summary: "Help IsokoHub customers with orders.", description: "You will answer customer questions, follow up orders and escalate disputes to the right team.", responsibilities: "Answer customer queries and escalate disputes.", preferredQualifications: "Experience with service tools.", experienceRequirements: "At least one year in customer service.", skills: ["Customer support", "Writing"], requiredDocuments: ["References"], allowImmediateAvailability: false, employmentType: "CONTRACTOR", location: "Kigali", responsibilityKeys: ["customer_support"] };
  r = await call("POST", "/platform/recruitment/vacancies", O, vac);
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED" && r.data.kind === "recruitment.vacancies", "creating a vacancy needs the recruitment.vacancies unlock first", r.data);
  RA = await unlock(api, RA, assistant, assistantKey, "recruitment.vacancies");
  O = await unlock(api, O, owner, ownerKey, "recruitment.vacancies");
  r = await call("POST", "/platform/recruitment/vacancies", RA, vac);
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", "the assistant can't create vacancies, even unlocked", r.data);
  r = await call("POST", "/platform/recruitment/vacancies", O, vac);
  await check(t, r.status === 201 && r.data.vacancy.status === "DRAFT", "owner creates a DRAFT vacancy", r.data);
  const vid = r.data.vacancy.id;
  vacancyIds.push(vid);
  r = await call("GET", `/careers/vacancies/${vid}`);
  await check(t, r.status === 404, "a draft isn't public", r.status);
  r = await call("POST", `/platform/recruitment/vacancies/${vid}/publish`, O);
  await check(t, r.status === 200, "published", r.data);
  const publicVacancy = await call("GET", `/careers/vacancies/${vid}`);
  requiredRequirementId = publicVacancy.data.vacancy.document_requirements[0]?.id;
  await check(t, Number.isInteger(requiredRequirementId), "required vacancy documents have stable identifiers", publicVacancy.data.vacancy.document_requirements);
  r = await call("GET", "/careers/vacancies");
  await check(t, r.status === 200 && JSON.stringify(r.data).includes(`"id":${vid}`) && JSON.stringify(r.data).includes("required_documents") && !JSON.stringify(r.data).match(/created_by|responsibility_keys/), "listed with public application requirements but no internal fields", r.data);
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
  r = await applyForm(AT, letter("I would love to help IsokoHub customers every day."), { withCv: false });
  await check(t, r.status === 400 && /CV/i.test(r.data?.error), "an application without a CV is rejected", r.data);
  r = await applyForm(AT, letter("I would love to help IsokoHub customers every day."), { withSupporting: false });
  await check(t, r.status === 400 && /required document/i.test(r.data?.error), "vacancy-specific supporting documents are enforced", r.data);
  r = await applyForm(AT, letter("I would love to help IsokoHub customers every day."), { duplicateSupporting: true });
  await check(t, r.status === 400 && /exactly one/i.test(r.data?.error), "a requirement can't be satisfied by duplicate uploads", r.data);
  r = await applyForm(AT, letter("I would love to help IsokoHub customers every day."), { details: { ...applicationData, employmentStatus: "NOT_A_STATUS" } });
  await check(t, r.status === 400, "invalid employment status is rejected server-side", r.data);
  r = await applyForm(AT, letter("I would love to help IsokoHub customers every day."), { cvContent: "not really a PDF" });
  await check(t, r.status === 400, "a file whose content doesn't match its declared type is rejected", r.data);
  r = await applyForm(AT, "http://localhost:5173/careers/2#apply".repeat(150));
  await check(t, r.status === 400 && /links don't count/.test(r.data?.error), "a statement padded with a repeated link is refused", r.data);
  r = await applyForm(AT, `${GENUINE_STATEMENT} I am a hard working and honest person. I am a hard working and honest person. I am a hard working and honest person.`);
  await check(t, r.status === 400 && /same sentence/.test(r.data?.error), "a statement padded with a repeated sentence is refused", r.data);
  r = await applyForm(AT, letter("I would love to help IsokoHub customers every day."), { optionalDocuments: [["PORTFOLIO", "%PDF-1.4 portfolio"]] });
  await check(t, r.status === 201 && r.data.application.status === "SUBMITTED" && r.data.application.application_data.education.institution === "University of Rwanda" && r.data.application.application_data.accountIdentity.email === alice.email && r.data.application.application_data.legalName === "Alice Applicant" && r.data.application.application_data.country === "Rwanda" && r.data.application.documents.some((d) => d.kind === "CV") && r.data.application.documents.some((d) => d.requirement_label === "References") && r.data.application.documents.some((d) => d.category === "PORTFOLIO"), "alice submits structured identity and application data with matched and optional private documents", r.data);
  const appId = r.data.application.id;
  r = await applyForm(AT, letter("I would love to help IsokoHub customers every day."));
  await check(t, r.status === 409, "applying twice → 409", r.status);
  r = await applyForm(BT, letter("I have three years of customer service experience."));
  const bobApp = r.data.application.id;
  r = await applyForm(CT, letter("I have the right skills and experience to help customers."));
  const candidateApp = r.data.application.id;
  {
    const a = await prisma.user.findUnique({ where: { id: alice.id } });
    await check(t, a.role === "CUSTOMER" && a.token_version === alice.token_version, "applying doesn't change the account");
  }
  r = await call("GET", "/orders", CT);
  await check(t, r.status === 403, "candidate accounts can't use customer/order APIs", r.status);
  r = await call("GET", "/business/mine", CT);
  await check(t, r.status === 403, "candidate accounts can't use business-staff APIs", r.status);
  r = await call("GET", "/vendor/profile", CT);
  await check(t, r.status === 403, "candidate accounts can't use vendor APIs", r.status);
  r = await call("GET", "/careers/me/applications", CT);
  await check(t, r.status === 200 && r.data.applications.length === 1 && r.data.applications[0].id === candidateApp, "candidate account can use its own portal", r.data);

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
  r = await call("POST", `/platform/recruitment/applications/${appId}/notes`, RA, { note: "INTERNAL: this must be Owner-only" });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", "a recruiter cannot create Owner-private assessment notes", r.data);
  r = await call("POST", `/platform/recruitment/applications/${appId}/notes`, O, { note: "INTERNAL: strong candidate, check references" });
  await check(t, r.status === 200 && r.data.application.notes.some((note) => note.body === "INTERNAL: strong candidate, check references"), "the Owner adds a private assessment note", r.data);
  r = await call("GET", `/platform/recruitment/applications/${appId}`, RA);
  await check(t, r.status === 200 && !Object.prototype.hasOwnProperty.call(r.data.application, "notes") && !JSON.stringify(r.data).includes("INTERNAL: strong candidate"), "an Admin with recruitment.view never receives Owner-private notes", r.data);
  r = await call("GET", `/platform/recruitment/applications/${appId}`, O);
  await check(t, r.status === 200 && r.data.application.notes.some((note) => note.body === "INTERNAL: strong candidate, check references") && r.data.application.application_data.profileLinks.includes("https://example.test/alice") && r.data.application.application_data.accountIdentity.displayName === alice.name, "the Owner sees private notes and the separate account/profile-link snapshots", r.data);
  RA = await unlock(api, RA, assistant, assistantKey, "recruitment.applications");
  for (const [path, body] of [["approve", { reason: "Good fit overall" }], ["reject", { reason: "Not a fit" }], ["offers", { title: "Agent", terms: "x".repeat(30), employmentType: "CONTRACTOR" }], ["onboarding", {}]]) {
    r = await call("POST", `/platform/recruitment/applications/${appId}/${path}`, RA, body);
    await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", `the assistant can't ${path} (owner decision), even unlocked`, r.data);
  }

  // ── Candidate answers with a private document ──
  r = await call("GET", `/careers/me/applications/${appId}`, AT);
  await check(t, r.status === 200 && !JSON.stringify(r.data).includes("INTERNAL: strong candidate"), "Owner-private notes never reach the candidate", r.status);
  await check(t, r.data.application.requests.some((q) => q.id === reqId), "the candidate sees the request");
  await check(t, r.data.application.events.every((e) => "to_status" in e && !("actor_id" in e)), "timeline entries carry their status but not who acted", r.data.application.events);

  // ── Candidate Portal: dashboard counts and notifications are the person's own ──
  r = await call("GET", "/careers/me/applications", AT);
  const aliceRow = r.data.applications.find((x) => x.id === appId);
  await check(t, r.status === 200 && r.data.applications.every((x) => x.id !== bobApp && x.id !== candidateApp) && aliceRow?.attention?.openRequests === 1 && aliceRow.attention.offers === 0, "alice's list has only her applications, with one request to answer", r.data);
  r = await call("GET", "/careers/me/notifications", AT);
  const aliceNotes = r.data?.notifications || [];
  await check(t, r.status === 200 && aliceNotes.length > 0 && aliceNotes.every((n) => n.applicationId === appId) && Number.isInteger(r.data.unread) && !JSON.stringify(r.data).includes("INTERNAL"), "alice's notifications cover only her application and no internal notes", r.data);
  const aliceUnread = r.data.unread;
  r = await call("GET", "/careers/me/notifications", BT);
  await check(t, r.status === 200 && r.data.notifications.every((n) => n.applicationId === bobApp), "bob's notifications never include alice's application", r.data);
  r = await call("POST", "/careers/me/notifications/read", BT);
  await check(t, r.status === 200, "bob marks all his notifications as read", r.data);
  r = await call("GET", "/careers/me/notifications", AT);
  await check(t, r.data.unread === aliceUnread && aliceUnread > 0, "…which leaves alice's unread count unchanged", { before: aliceUnread, after: r.data.unread });
  r = await call("GET", "/careers/me/notifications");
  await check(t, r.status === 401, "notifications need a signed-in account", r.status);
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
  await check(t, r.status === 200 && r.data.application.documents.length === 5, "alice answers with a PDF (CV, ID, references, portfolio + answer)", r.data);
  {
    const list = await call("GET", "/careers/me/applications", AT);
    await check(t, list.data.applications.find((x) => x.id === appId)?.attention.openRequests === 0, "answering clears the open request from the dashboard", list.data);
  }
  const responseDocument = r.data.application.documents.find((d) => d.request_id === reqId);
  const docId = responseDocument.id;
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
  r = await call("GET", "/careers/me/applications", AT);
  await check(t, r.data.applications.find((x) => x.id === appId)?.attention.scheduled === 1, "the scheduled interview shows on alice's dashboard", r.data);
  O = await unlock(api, O, owner, ownerKey, "recruitment.applications");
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
  r = await call("GET", "/careers/me/applications", AT);
  await check(t, r.data.applications.find((x) => x.id === appId)?.attention.offers === 1, "the offer waiting for an answer shows on alice's dashboard", r.data);
  r = await call("POST", "/careers/me/notifications/read", AT);
  r = await call("GET", "/careers/me/notifications", AT);
  await check(t, r.data.unread === 0 && r.data.notifications.every((n) => n.read), "alice marks all as read", r.data?.unread);
  r = await call("GET", `/careers/me/applications/${appId}`, AT);
  const offerId = r.data.application.offers[0]?.id;
  r = await call("POST", `/careers/me/applications/${appId}/offers/${offerId}`, BT, { decision: "accept" });
  await check(t, r.status === 404, "bob can't accept alice's offer", r.status);
  r = await call("POST", `/careers/me/applications/${appId}/offers/${offerId}`, AT, { decision: "accept" });
  await check(t, r.status === 200 && r.data.application.status === "ACCEPTED", "alice accepts", r.data?.application?.status);
  r = await call("POST", `/platform/recruitment/applications/${appId}/onboarding`, O, { platformEmail: mail("rc-alice-staff"), reason: "Offer accepted" });
  if (r.data?.admin?.id) trackUser({ id: r.data.admin.id, email: mail("rc-alice-staff") });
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
    // Terminal reports (read-only): the 17-step journey and the pipeline, from recorded data only.
    const reports = await import("../../src/platform/reports/directory.js");
    const { terminalActor } = await import("../../src/platform/actors.js");
    const reader = terminalActor("read-only");
    const j = await reports.journey(reader, { applicationId: String(appId) });
    const s = (n) => j.steps[n - 1];
    const app = await prisma.application.findUnique({ where: { id: appId } });
    await check(t, j.steps.length === 17 && j.steps.every((x, i) => x.step === i + 1), "the journey has 17 numbered steps", j.steps.map((x) => x.step));
    await check(t, s(1).status === "DONE" && s(2).status === "DONE" && s(3).status === "DONE" && s(4).status === "DONE", "email, submission, shortlisting and the answered request are DONE", j.steps.slice(0, 4));
    await check(t, s(5).status === "WAITING" && /no outcome field/.test(s(5).note || "") === false && s(6).status === "NOT STARTED", "a scheduled (not completed) interview is WAITING, never assumed done; no assessment → NOT STARTED", [s(5), s(6)]);
    await check(t, s(7).status === (app.identity_verified_at ? "DONE" : "NOT STARTED") && s(8).status === (app.references_checked_at ? "DONE" : "NOT STARTED"), "identity and references follow the recorded dates only", [s(7), s(8)]);
    await check(t, s(9).status === "DONE" && /Interview went well/.test(s(9).note) && s(9).by, "owner approval: DONE with reason and actor", s(9));
    await check(t, s(10).status === "DONE" && s(10).note === "Support Agent" && s(11).status === "DONE" && s(12).status === "DONE", "offer issued, accepted, platform account created", [s(10), s(11), s(12)]);
    await check(t, s(13).status === "FAILED" && /console mode/.test(s(13).note), "console-mode invitation is not reported as sent", s(13));
    await check(t, s(14).status === "WAITING" && s(14).waitingOn === "New administrator" && ["NOT STARTED"].includes(s(15).status) && s(17).status === "NOT STARTED", "onboarding waits for the new administrator", j.steps.slice(13));
    await check(t, /New administrator must complete step 14/.test(j.nextAction) && /Still open: step 5/.test(j.nextAction), "next action points at the new administrator and mentions the open interview", j.nextAction);
    const jb = await reports.journey(reader, { applicationId: String(bobApp) });
    await check(t, jb.steps[8].status === "FAILED" && /Not enough experience/.test(jb.steps[8].note) && jb.steps[9].status === "NOT STARTED", "a rejection is FAILED with its internal reason; nothing after it is inferred", jb.steps.slice(8, 12));
    const all = await reports.pipeline(reader, { vacancyId: String(vid) });
    const row = all.items.find((x) => x.applicationId === appId);
    await check(t, row && row.decision.status === "DONE" && row.onboarding.started && row.adminStatus === "PENDING_ONBOARDING" && all.items.some((x) => x.applicationId === bobApp), "pipeline lists every candidate of the vacancy with stage results", all.items.map((x) => [x.applicationId, x.applicationStatus]));
    const closed = await reports.pipeline(reader, { vacancyId: String(vid), stage: "closed" });
    await check(t, closed.items.length >= 1 && closed.items.every((x) => ["REJECTED", "WITHDRAWN", "DECLINED"].includes(x.applicationStatus)) && closed.items.some((x) => x.applicationId === bobApp), "the stage filter keeps only closed applications", closed.items.map((x) => x.applicationStatus));
    const onboarding = await reports.pipeline(reader, { vacancyId: String(vid), stage: "onboarding", from: "2000-01-01", to: new Date().toISOString().slice(0, 10) });
    await check(t, onboarding.items.length === 1 && onboarding.items[0].applicationId === appId, "stage + date-range filters", onboarding.items.map((x) => x.applicationId));
    const none = await reports.pipeline(reader, { vacancyId: String(vid), from: "2999-01-01" });
    await check(t, none.total === 0, "a future date range → nothing", none.total);
  }
  {
    const rows = await prisma.auditLog.findMany({ where: { target_type: "Application", target_id: String(appId) } });
    const actions = new Set(rows.map((x) => x.action));
    await check(t, ["recruitment.application_submitted", "recruitment.shortlisted", "recruitment.approved", "recruitment.offer_issued"].every((a) => actions.has(a)), "every step is audited", [...actions]);
  }
  {
    const events = await prisma.applicationEvent.findMany({ where: { application_id: appId }, orderBy: { id: "asc" } });
    const kinds = events.map((event) => event.kind);
    await check(t, ["submitted", "under_review", "shortlisted", "information_requested", "information_sent", "interview", "approved", "offer", "offer_accepted", "onboarding"].every((kind) => kinds.includes(kind)), "the candidate timeline records each key recruitment transition", kinds);
    await check(t, events.every((event) => event.actor_id && event.created_at), "timeline events record an actor and timestamp", events);
    await check(t, events.filter((event) => event.to_status).every((event) => event.from_status || event.to_status === "SUBMITTED"), "status events preserve their transition states", events);
    await check(t, !JSON.stringify(events).includes("INTERNAL: strong candidate"), "private notes are separate from candidate-visible events", events);
  }
  {
    const bobProfile = await prisma.candidateProfile.findUnique({ where: { user_id: bob.id } });
    const legacy = await prisma.application.create({ data: { vacancy_id: hidden, candidate_id: bobProfile.id, status: "SUBMITTED" } });
    const legacyView = await call("GET", `/platform/recruitment/applications/${legacy.id}`, O);
    await check(t, legacyView.status === 200 && legacyView.data.application.application_data === null, "legacy applications without snapshots remain valid and are not backfilled", legacyView.data);
  }
  r = await call("POST", `/careers/me/applications/${candidateApp}/withdraw`, CT);
  await check(t, r.status === 200 && r.data.application.events.some((event) => event.kind === "withdrawn" && event.to_status === "WITHDRAWN"), "candidate withdrawal is recorded in the visible timeline", r.data);
});
