// Careers (public) and the Candidate Portal (an ordinary shop session: CUSTOMER or VENDOR).
//
// A candidate is a marketplace account with a CandidateProfile. Authorisation here is OWNERSHIP:
// every query is filtered by the signed-in user's own profile. Candidates never see internal
// notes, verification details, who decided, the internal rejection reason, or anyone else's
// application. Applying grants no platform access of any kind.
import crypto from "node:crypto";
import fs from "node:fs";
import prisma from "../utils/prisma.js";
import * as audit from "../platform/audit.js";
import { AppError } from "../utils/errors.js";
import { cleanText, parseId, NOT_FOUND, CONFLICT } from "../platform/actors.js";
import { privatePath } from "../middleware/privateUpload.js";

const tokenHash = (t) => crypto.createHash("sha256").update(String(t || "")).digest("hex");
const CANDIDATE_ROLES = ["CUSTOMER", "VENDOR"];

const PUBLIC_VACANCY = { id: true, title: true, summary: true, description: true, requirements: true, employment_type: true, location: true, deadline: true, published_at: true, visibility: true };
const openNow = () => ({ status: "PUBLISHED", OR: [{ deadline: null }, { deadline: { gt: new Date() } }] });

export async function publicVacancies() {
  return { vacancies: await prisma.vacancy.findMany({ where: { ...openNow(), visibility: "PUBLIC" }, orderBy: { published_at: "desc" }, select: PUBLIC_VACANCY }) };
}

async function validInvitation(vacancyId, token) {
  if (!token) return null;
  const inv = await prisma.vacancyInvitation.findUnique({ where: { token_hash: tokenHash(token) } });
  if (!inv || inv.vacancy_id !== vacancyId || inv.revoked_at || inv.expires_at <= new Date()) return null;
  return inv;
}

export async function publicVacancy(rawId, inviteToken) {
  const id = parseId(rawId, "Vacancy");
  const v = await prisma.vacancy.findFirst({ where: { id, ...openNow() }, select: PUBLIC_VACANCY });
  if (!v) throw NOT_FOUND("Vacancy");
  if (v.visibility === "INVITE_ONLY" && !(await validInvitation(id, inviteToken))) throw NOT_FOUND("Vacancy");
  return { vacancy: v };
}

function assertCandidateUser(user) {
  if (!CANDIDATE_ROLES.includes(user.role)) throw new AppError("Use a customer or vendor account to apply.", 403, "FORBIDDEN");
}

async function myProfile(user, { create = false } = {}) {
  assertCandidateUser(user);
  let p = await prisma.candidateProfile.findUnique({ where: { user_id: user.id } });
  if (!p && create) p = await prisma.candidateProfile.create({ data: { user_id: user.id } });
  return p;
}

export async function getProfile(user) {
  assertCandidateUser(user);
  const u = await prisma.user.findUnique({ where: { id: user.id }, select: { name: true, email: true, email_verified_at: true } });
  return { profile: await myProfile(user), account: { name: u.name, email: u.email, emailVerified: !!u.email_verified_at } };
}

export async function saveProfile(user, input = {}) {
  assertCandidateUser(user);
  const data = {
    headline: cleanText(input.headline, { field: "Headline", max: 140, optional: true }),
    phone: cleanText(input.phone, { field: "Phone", max: 30, optional: true }),
    location: cleanText(input.location, { field: "Location", max: 120, optional: true }),
    summary: cleanText(input.summary, { field: "Summary", max: 3000, optional: true }),
    links: Array.isArray(input.links) ? input.links.map((l) => String(l).trim()).filter((l) => /^https?:\/\/\S+$/i.test(l)).slice(0, 5) : [],
  };
  const profile = await prisma.candidateProfile.upsert({ where: { user_id: user.id }, create: { user_id: user.id, ...data }, update: data });
  return { profile };
}

export async function apply(user, rawVacancyId, input = {}, req = null) {
  assertCandidateUser(user);
  const id = parseId(rawVacancyId, "Vacancy");
  const u = await prisma.user.findUnique({ where: { id: user.id }, select: { email: true, email_verified_at: true } });
  if (!u.email_verified_at) throw new AppError("Confirm your email address before applying.", 403, "EMAIL_NOT_VERIFIED");
  const v = await prisma.vacancy.findFirst({ where: { id, ...openNow() } });
  if (!v) throw NOT_FOUND("Vacancy");
  const inv = await validInvitation(id, input.inviteToken);
  if (inv && inv.email !== u.email) throw new AppError("This invitation was sent to a different email address.", 403, "INVITATION_OTHER_EMAIL");
  if (v.visibility === "INVITE_ONLY" && !inv) throw NOT_FOUND("Vacancy");
  const coverLetter = cleanText(input.coverLetter, { field: "Cover letter", min: 30, max: 6000 });
  const profile = await myProfile(user, { create: true });
  try {
    const a = await prisma.$transaction(async (tx) => {
      const a = await tx.application.create({ data: { vacancy_id: id, candidate_id: profile.id, cover_letter: coverLetter, invited: !!inv, events: { create: { kind: "submitted", message: "Application received." } } } });
      if (inv && !inv.accepted_at) await tx.vacancyInvitation.update({ where: { id: inv.id }, data: { accepted_at: new Date() } });
      await audit.record({ actor: { id: user.id, role: user.role, label: null }, action: "recruitment.application_submitted", target: { type: "Application", id: a.id }, details: { vacancy_id: id, invited: !!inv }, req }, tx);
      return a;
    });
    return myApplication(user, String(a.id));
  } catch (e) {
    if (e?.code === "P2002") throw CONFLICT("You've already applied for this vacancy.");
    throw e;
  }
}

export async function myApplications(user) {
  const profile = await myProfile(user);
  if (!profile) return { applications: [] };
  const rows = await prisma.application.findMany({ where: { candidate_id: profile.id }, orderBy: { id: "desc" }, select: { id: true, status: true, submitted_at: true, updated_at: true, vacancy: { select: { id: true, title: true, employment_type: true } }, _count: { select: { events: { where: { read_at: null } } } } } });
  return { applications: rows.map((r) => ({ id: r.id, status: r.status, submittedAt: r.submitted_at, updatedAt: r.updated_at, vacancy: r.vacancy, unread: r._count.events })) };
}

/** One of MY applications, with only candidate-safe fields. */
export async function myApplication(user, rawId) {
  const profile = await myProfile(user);
  const id = parseId(rawId, "Application");
  const a = profile && (await prisma.application.findFirst({
    where: { id, candidate_id: profile.id },
    select: {
      id: true, status: true, cover_letter: true, submitted_at: true, updated_at: true,
      vacancy: { select: { id: true, title: true, summary: true, employment_type: true, location: true } },
      requests: { orderBy: { id: "asc" }, select: { id: true, message: true, due_at: true, response_text: true, responded_at: true, created_at: true, documents: { select: { id: true, original_name: true, size: true, uploaded_at: true } } } },
      documents: { orderBy: { id: "asc" }, select: { id: true, original_name: true, size: true, uploaded_at: true, request_id: true } },
      interviews: { orderBy: { scheduled_at: "asc" }, select: { id: true, kind: true, scheduled_at: true, duration_minutes: true, location: true, instructions: true, status: true, submission: true, submitted_at: true } },
      offers: { where: { status: { in: ["ISSUED", "ACCEPTED", "DECLINED", "WITHDRAWN"] } }, orderBy: { id: "desc" }, select: { id: true, title: true, employment_type: true, start_date: true, terms: true, status: true, expires_at: true, issued_at: true, responded_at: true } },
      events: { orderBy: { id: "asc" }, select: { id: true, kind: true, message: true, created_at: true, read_at: true } },
    },
  }));
  if (!a) throw NOT_FOUND("Application");
  return { application: a };
}

async function lockMine(tx, user, id, from) {
  const [a] = await tx.$queryRaw`SELECT a.id, a.status::text AS status FROM "Application" a JOIN "CandidateProfile" c ON c.id = a.candidate_id WHERE a.id = ${id} AND c.user_id = ${user.id} FOR UPDATE OF a`;
  if (!a) throw NOT_FOUND("Application");
  if (from && !from.includes(a.status)) throw CONFLICT("That isn't possible at this stage of your application.");
  return a;
}

export async function respondToRequest(user, rawId, rawRequestId, input = {}, files = [], req = null) {
  const id = parseId(rawId, "Application");
  const rid = parseId(rawRequestId, "Request");
  const text = cleanText(input.response, { field: "Response", min: 2, max: 5000, optional: files.length > 0 });
  try {
    await prisma.$transaction(async (tx) => {
      await lockMine(tx, user, id, ["INFO_REQUESTED", "SHORTLISTED", "INTERVIEW", "ASSESSMENT", "SUBMITTED"]);
      const { count } = await tx.applicationRequest.updateMany({ where: { id: rid, application_id: id, responded_at: null }, data: { response_text: text, responded_at: new Date() } });
      if (count !== 1) throw CONFLICT("This request was already answered.");
      for (const f of files) await tx.applicationDocument.create({ data: { application_id: id, request_id: rid, original_name: String(f.originalname).slice(0, 200), stored_name: f.filename, mime: f.mimetype, size: f.size } });
      await tx.applicationEvent.create({ data: { application_id: id, kind: "information_sent", message: "You sent the requested information.", read_at: new Date() } });
      await audit.record({ actor: { id: user.id, role: user.role, label: null }, action: "recruitment.information_submitted", target: { type: "Application", id }, details: { request_id: rid, documents: files.length }, req }, tx);
    });
  } catch (e) {
    for (const f of files) fs.unlink(f.path, () => {});
    throw e;
  }
  return myApplication(user, String(id));
}

export async function submitAssessment(user, rawId, rawInterviewId, input = {}, req = null) {
  const id = parseId(rawId, "Application");
  const iid = parseId(rawInterviewId, "Assessment");
  const text = cleanText(input.submission, { field: "Your answer", min: 2, max: 20000 });
  await prisma.$transaction(async (tx) => {
    await lockMine(tx, user, id, ["ASSESSMENT", "INTERVIEW", "INFO_REQUESTED", "SHORTLISTED"]);
    const { count } = await tx.interview.updateMany({ where: { id: iid, application_id: id, kind: "ASSESSMENT", status: "SCHEDULED", submitted_at: null }, data: { submission: text, submitted_at: new Date() } });
    if (count !== 1) throw CONFLICT("This assessment can't be submitted (already submitted, cancelled or not an assessment).");
    await audit.record({ actor: { id: user.id, role: user.role, label: null }, action: "recruitment.assessment_submitted", target: { type: "Application", id }, details: { interview_id: iid }, req }, tx);
  });
  return myApplication(user, String(id));
}

export async function withdraw(user, rawId, req = null) {
  const id = parseId(rawId, "Application");
  await prisma.$transaction(async (tx) => {
    const a = await lockMine(tx, user, id, ["SUBMITTED", "SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT", "APPROVED", "OFFERED"]);
    await tx.application.update({ where: { id }, data: { status: "WITHDRAWN" } });
    await tx.offer.updateMany({ where: { application_id: id, status: "ISSUED" }, data: { status: "WITHDRAWN", responded_at: new Date() } });
    await tx.applicationEvent.create({ data: { application_id: id, kind: "withdrawn", message: "You withdrew your application.", read_at: new Date() } });
    await audit.record({ actor: { id: user.id, role: user.role, label: null }, action: "recruitment.application_withdrawn", target: { type: "Application", id }, details: { from: a.status }, req }, tx);
  });
  return myApplication(user, String(id));
}

/** Accept or decline MY open offer. Accepting doesn't grant access: the owner starts onboarding. */
export async function respondToOffer(user, rawId, rawOfferId, input = {}, req = null) {
  const id = parseId(rawId, "Application");
  const oid = parseId(rawOfferId, "Offer");
  const accept = input.decision === "accept";
  if (!accept && input.decision !== "decline") throw new AppError('Choose "accept" or "decline".', 400, "VALIDATION");
  await prisma.$transaction(async (tx) => {
    await lockMine(tx, user, id, ["OFFERED"]);
    const { count } = await tx.offer.updateMany({ where: { id: oid, application_id: id, status: "ISSUED", OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }] }, data: { status: accept ? "ACCEPTED" : "DECLINED", responded_at: new Date() } });
    if (count !== 1) throw CONFLICT("This offer is no longer open (answered, withdrawn or expired).");
    await tx.application.update({ where: { id }, data: { status: accept ? "ACCEPTED" : "DECLINED" } });
    await tx.applicationEvent.create({ data: { application_id: id, kind: accept ? "offer_accepted" : "offer_declined", message: accept ? "You accepted the offer. IsokoHub will contact you about onboarding." : "You declined the offer.", read_at: new Date() } });
    await audit.record({ actor: { id: user.id, role: user.role, label: null }, action: accept ? "recruitment.offer_accepted" : "recruitment.offer_declined", target: { type: "Application", id }, details: { offer_id: oid }, req }, tx);
  });
  return myApplication(user, String(id));
}

export async function markRead(user, rawId) {
  const profile = await myProfile(user);
  const id = parseId(rawId, "Application");
  if (!profile) throw NOT_FOUND("Application");
  await prisma.applicationEvent.updateMany({ where: { application_id: id, read_at: null, application: { candidate_id: profile.id } }, data: { read_at: new Date() } });
  return { ok: true };
}

export async function myDocument(user, rawId, rawDocId) {
  const profile = await myProfile(user);
  if (!profile) throw NOT_FOUND("Document");
  const d = await prisma.applicationDocument.findFirst({ where: { id: parseId(rawDocId, "Document"), application_id: parseId(rawId, "Application"), application: { candidate_id: profile.id } } });
  if (!d) throw NOT_FOUND("Document");
  const file = privatePath(d.stored_name);
  if (!fs.existsSync(file)) throw NOT_FOUND("Document");
  return { file, name: d.original_name, mime: d.mime };
}
