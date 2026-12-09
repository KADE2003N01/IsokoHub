// Recruitment: vacancies, applications, interviews/assessments, offers (staff side).
//
// Who decides:
//   recruitment.view    see vacancies and applications (admins who assist)
//   recruitment.assist  shortlist, request information, schedule interviews/assessments,
//                       record checks, add internal notes
//   OWNER ONLY          create/publish/close vacancies, invite candidates, reject, approve,
//                       issue/withdraw offers, record acceptance, start onboarding (appointment).
//
// Statuses are kept apart: recruitment (Application.status) is not employment (StaffRecord) is
// not platform access (PlatformAdmin.status) is not permissions. Applying grants nothing.
// Internal notes and verification details are never sent to candidates (candidate.js).
import crypto from "node:crypto";
import fs from "node:fs";
import prisma from "../../utils/prisma.js";
import * as audit from "../audit.js";
import * as email from "../../services/email/emailService.js";
import { AppError } from "../../utils/errors.js";
import { cleanEmail } from "../../utils/validation.js";
import { authorize, auditActor, auditDetails, parseId, parseReason, cleanText, paging, pageResult, NOT_FOUND, CONFLICT } from "../actors.js";
import { privatePath } from "../../middleware/privateUpload.js";
import * as admins from "../admins/adminService.js";
import { auditFor } from "../auditQuery.js";

export const EMPLOYMENT_TYPES = ["EMPLOYEE", "CONTRACTOR", "VOLUNTEER"];
const FINAL = ["APPOINTED", "REJECTED", "WITHDRAWN", "DECLINED"];
const APPLICATION_STATUSES = ["SUBMITTED", "SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT", "APPROVED", "OFFERED", "ACCEPTED", "ONBOARDING", "APPOINTED", "REJECTED", "WITHDRAWN", "DECLINED"];
const INVITE_DAYS = 14;
const tokenHash = (t) => crypto.createHash("sha256").update(String(t || "")).digest("hex");

const owner = (actor, kind = "grant") => authorize(actor, { ownerOnly: true, kind });
const view = (actor) => authorize(actor, { permission: "recruitment.view" });
const assist = (actor) => authorize(actor, { permission: "recruitment.assist", kind: "remove" });

// ── Vacancies ──

function vacancyData(input, { partial = false } = {}) {
  const d = {};
  const take = (k, f) => (!partial || input[k] !== undefined ? f() : undefined);
  d.title = take("title", () => cleanText(input.title, { field: "Title", min: 3, max: 120 }));
  d.summary = take("summary", () => cleanText(input.summary, { field: "Summary", min: 10, max: 300 }));
  d.description = take("description", () => cleanText(input.description, { field: "Description", min: 20, max: 8000 }));
  d.requirements = take("requirements", () => cleanText(input.requirements, { field: "Requirements", max: 4000, optional: true }));
  d.location = take("location", () => cleanText(input.location, { field: "Location", max: 120, optional: true }));
  d.employment_type = take("employmentType", () => {
    if (!EMPLOYMENT_TYPES.includes(input.employmentType)) throw new AppError("Choose EMPLOYEE, CONTRACTOR or VOLUNTEER.", 400, "VALIDATION");
    return input.employmentType;
  });
  d.visibility = take("visibility", () => (input.visibility === "INVITE_ONLY" ? "INVITE_ONLY" : "PUBLIC"));
  d.deadline = take("deadline", () => {
    if (!input.deadline) return null;
    const t = new Date(input.deadline);
    if (Number.isNaN(t.getTime())) throw new AppError("The deadline isn't a valid date.", 400, "VALIDATION");
    return t;
  });
  d.responsibility_keys = take("responsibilityKeys", () => (Array.isArray(input.responsibilityKeys) ? input.responsibilityKeys.map(String).slice(0, 10) : []));
  return Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined));
}

export async function vacancies(actor, query = {}) {
  view(actor);
  const where = ["DRAFT", "PUBLISHED", "CLOSED"].includes(query.status) ? { status: query.status } : {};
  const rows = await prisma.vacancy.findMany({ where, orderBy: { id: "desc" }, include: { _count: { select: { applications: true, invitations: true } } } });
  return { vacancies: rows };
}

export async function vacancy(actor, rawId) {
  view(actor);
  const v = await prisma.vacancy.findUnique({ where: { id: parseId(rawId, "Vacancy") }, include: { _count: { select: { applications: true } }, invitations: { orderBy: { id: "desc" }, select: { id: true, email: true, expires_at: true, accepted_at: true, revoked_at: true, created_at: true } } } });
  if (!v) throw NOT_FOUND("Vacancy");
  return { vacancy: v };
}

export async function createVacancy(actor, input = {}, req = null) {
  owner(actor);
  const reason = input.reason ? parseReason(input.reason) : null;
  const v = await prisma.$transaction(async (tx) => {
    const v = await tx.vacancy.create({ data: { ...vacancyData(input), created_by_id: auditActor(actor).id } });
    await audit.record({ actor: auditActor(actor), action: "recruitment.vacancy_created", target: { type: "Vacancy", id: v.id }, reason, details: auditDetails(actor, { title: v.title }), req }, tx);
    return v;
  });
  return { vacancy: v };
}

export async function updateVacancy(actor, rawId, input = {}, req = null) {
  owner(actor);
  const reason = input.reason ? parseReason(input.reason) : null;
  const id = parseId(rawId, "Vacancy");
  const v = await prisma.$transaction(async (tx) => {
    const before = await tx.vacancy.findUnique({ where: { id } });
    if (!before) throw NOT_FOUND("Vacancy");
    if (before.status === "CLOSED") throw CONFLICT("A closed vacancy can't be edited.");
    const v = await tx.vacancy.update({ where: { id }, data: vacancyData(input, { partial: true }) });
    await audit.record({ actor: auditActor(actor), action: "recruitment.vacancy_updated", target: { type: "Vacancy", id }, reason, details: auditDetails(actor, { title: v.title }), req }, tx);
    return v;
  });
  return { vacancy: v };
}

async function setVacancyStatus(actor, rawId, to, from, action, req, rawReason = null) {
  owner(actor);
  const id = parseId(rawId, "Vacancy");
  const reason = rawReason ? parseReason(rawReason) : null;
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.vacancy.updateMany({ where: { id, status: { in: from } }, data: { status: to, ...(to === "PUBLISHED" && { published_at: new Date() }), ...(to === "CLOSED" && { closed_at: new Date() }) } });
    if (count !== 1) throw CONFLICT(`Only a ${from.join(" or ").toLowerCase()} vacancy can be ${to === "PUBLISHED" ? "published" : "closed"}.`);
    await audit.record({ actor: auditActor(actor), action, target: { type: "Vacancy", id }, reason, details: auditDetails(actor), req }, tx);
  });
  return vacancy(actor, String(id));
}

export const publishVacancy = (actor, id, req, reason) => setVacancyStatus(actor, id, "PUBLISHED", ["DRAFT"], "recruitment.vacancy_published", req, reason);
export const closeVacancy = (actor, id, req, reason) => setVacancyStatus(actor, id, "CLOSED", ["DRAFT", "PUBLISHED"], "recruitment.vacancy_closed", req, reason);

/** Owner invites a specific person to apply (works for invite-only and public vacancies). */
export async function inviteCandidate(actor, rawId, input = {}, req = null, { revealToken = false } = {}) {
  owner(actor);
  const id = parseId(rawId, "Vacancy");
  const to = cleanEmail(input.email);
  const token = crypto.randomBytes(24).toString("base64url");
  const v = await prisma.$transaction(async (tx) => {
    const v = await tx.vacancy.findUnique({ where: { id } });
    if (!v) throw NOT_FOUND("Vacancy");
    if (v.status !== "PUBLISHED") throw CONFLICT("Publish the vacancy before inviting candidates.");
    await tx.vacancyInvitation.create({ data: { vacancy_id: id, email: to, token_hash: tokenHash(token), invited_by_id: auditActor(actor).id, expires_at: new Date(Date.now() + INVITE_DAYS * 864e5) } });
    await audit.record({ actor: auditActor(actor), action: "recruitment.candidate_invited", target: { type: "Vacancy", id }, details: auditDetails(actor, { email: to }), req }, tx);
    return v;
  });
  const delivery = await email.sendNotice({ email: to, name: "" }, {
    kind: "vacancy-invitation",
    subject: `You're invited to apply: ${v.title} at IsokoHub`,
    heading: `Invitation to apply: ${v.title}`,
    lines: [v.summary, `This invitation is personal and expires in ${INVITE_DAYS} days. Applying doesn't give any access to IsokoHub systems.`],
    link: email.appUrl(`/careers/${v.id}?invite=${encodeURIComponent(token)}`),
    linkLabel: "View the vacancy and apply",
  });
  const out = { message: `Invitation sent to ${to}.`, deliveredVia: delivery?.via ?? null };
  if (revealToken) Object.defineProperty(out, "token", { value: token, enumerable: false });
  return out;
}

// ── Applications ──

export async function applications(actor, query = {}) {
  view(actor);
  const p = paging(query);
  const where = {};
  if (query.vacancyId && /^\d+$/.test(query.vacancyId)) where.vacancy_id = Number(query.vacancyId);
  if (query.status === "active") where.status = { notIn: FINAL };
  else if (APPLICATION_STATUSES.includes(query.status)) where.status = query.status;
  const [items, total] = await Promise.all([
    prisma.application.findMany({ where, orderBy: { id: "desc" }, take: p.take, skip: p.skip, select: { id: true, status: true, invited: true, submitted_at: true, updated_at: true, vacancy: { select: { id: true, title: true, employment_type: true } }, candidate: { select: { id: true, headline: true, user: { select: { id: true, name: true, role: true } } } } } }),
    prisma.application.count({ where }),
  ]);
  return pageResult(items, total, p);
}

export async function application(actor, rawId) {
  view(actor);
  const a = await prisma.application.findUnique({
    where: { id: parseId(rawId, "Application") },
    include: {
      vacancy: true,
      candidate: { include: { user: { select: { id: true, name: true, email: true, role: true, email_verified_at: true, suspended_at: true, created_at: true } } } },
      requests: { orderBy: { id: "asc" }, include: { documents: { select: { id: true, original_name: true, mime: true, size: true, uploaded_at: true } } } },
      documents: { orderBy: { id: "asc" }, select: { id: true, original_name: true, mime: true, size: true, uploaded_at: true, request_id: true } },
      notes: { orderBy: { id: "asc" }, include: { author: { select: { id: true, name: true } } } },
      interviews: { orderBy: { scheduled_at: "asc" } },
      offers: { orderBy: { id: "desc" } },
      events: { orderBy: { id: "asc" } },
      platform_admin: { select: { user_id: true, status: true } },
    },
  });
  if (!a) throw NOT_FOUND("Application");
  return { application: a };
}

export async function applicationAudit(actor, rawId, query = {}) {
  view(actor);
  const id = parseId(rawId, "Application");
  if (!(await prisma.application.findUnique({ where: { id }, select: { id: true } }))) throw NOT_FOUND("Application");
  return auditFor(actor, { targetType: "Application", targetId: id, query });
}

export async function interviews(actor, query = {}) {
  view(actor);
  const p = paging(query);
  const where = {};
  if (query.status && ["SCHEDULED", "COMPLETED", "CANCELLED"].includes(query.status)) where.status = query.status;
  if (query.applicationId && /^\d+$/.test(String(query.applicationId))) where.application_id = Number(query.applicationId);
  const [items, total] = await Promise.all([
    prisma.interview.findMany({
      where, orderBy: [{ scheduled_at: "asc" }, { id: "asc" }], take: p.take, skip: p.skip,
      include: { application: { select: { id: true, status: true, candidate: { select: { user: { select: { id: true, name: true } } } }, vacancy: { select: { id: true, title: true } } } } },
    }),
    prisma.interview.count({ where }),
  ]);
  return pageResult(items, total, p);
}

export async function offers(actor, query = {}) {
  view(actor);
  const p = paging(query);
  const where = {};
  if (query.status && ["ISSUED", "ACCEPTED", "DECLINED", "WITHDRAWN", "EXPIRED"].includes(query.status)) where.status = query.status;
  if (query.applicationId && /^\d+$/.test(String(query.applicationId))) where.application_id = Number(query.applicationId);
  const [items, total] = await Promise.all([
    prisma.offer.findMany({
      where, orderBy: { id: "desc" }, take: p.take, skip: p.skip,
      include: { application: { select: { id: true, status: true, candidate: { select: { user: { select: { id: true, name: true } } } }, vacancy: { select: { id: true, title: true } } } } },
    }),
    prisma.offer.count({ where }),
  ]);
  return pageResult(items, total, p);
}

/** Locks the application; checks the status is one of `from`. */
async function lockApp(tx, id, from) {
  const [a] = await tx.$queryRaw`SELECT a.id, a.status::text AS status, a.vacancy_id, c.user_id FROM "Application" a JOIN "CandidateProfile" c ON c.id = a.candidate_id WHERE a.id = ${id} FOR UPDATE OF a`;
  if (!a) throw NOT_FOUND("Application");
  if (from && !from.includes(a.status)) throw CONFLICT(`This application is ${a.status.toLowerCase().replace("_", " ")}; that action doesn't apply.`);
  return a;
}

async function notifyCandidate(userId, subject, line) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, name: true } });
  if (!u) return;
  await email.sendNotice(u, { kind: "recruitment-update", subject, heading: subject, lines: [line, "Open your Candidate Portal for details."], link: email.appUrl("/careers/portal"), linkLabel: "Open the Candidate Portal" });
}

async function step(actor, rawId, { from, to, action, event, reason = null, data = {}, extra }, req) {
  const id = parseId(rawId, "Application");
  const a = await prisma.$transaction(async (tx) => {
    const a = await lockApp(tx, id, from);
    if (to) {
      const { count } = await tx.application.updateMany({ where: { id, status: a.status }, data: { status: to, ...data } });
      if (count !== 1) throw CONFLICT("This application changed meanwhile. Reload and try again.");
    }
    if (extra) await extra(tx, a);
    if (event) await tx.applicationEvent.create({ data: { application_id: id, kind: event.kind, message: event.message } });
    await audit.record({ actor: auditActor(actor), action, target: { type: "Application", id }, reason, details: auditDetails(actor, { from: a.status, to: to ?? a.status }), req }, tx);
    return a;
  });
  if (event) await notifyCandidate(a.user_id, event.subject || "Update on your IsokoHub application", event.message);
  return application(actor, String(id));
}

export function shortlist(actor, rawId, req = null, input = {}) {
  assist(actor);
  return step(actor, rawId, { from: ["SUBMITTED", "INFO_REQUESTED"], to: "SHORTLISTED", action: "recruitment.shortlisted", reason: input.reason ? parseReason(input.reason) : null, event: { kind: "shortlisted", message: "Your application was shortlisted." } }, req);
}

export function requestInformation(actor, rawId, input = {}, req = null) {
  assist(actor);
  const message = cleanText(input.message, { field: "Request", min: 10, max: 2000 });
  const dueAt = input.dueAt ? new Date(input.dueAt) : null;
  return step(
    actor,
    rawId,
    {
      from: ["SUBMITTED", "SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT"],
      to: "INFO_REQUESTED",
      action: "recruitment.information_requested",
      reason: input.reason ? parseReason(input.reason) : null,
      event: { kind: "information_requested", message: "IsokoHub asked you for more information.", subject: "More information needed for your IsokoHub application" },
      extra: (tx, a) => tx.applicationRequest.create({ data: { application_id: a.id, message, due_at: dueAt && !Number.isNaN(dueAt.getTime()) ? dueAt : null } }),
    },
    req,
  );
}

export function scheduleInterview(actor, rawId, input = {}, req = null) {
  assist(actor);
  const kind = input.kind === "ASSESSMENT" ? "ASSESSMENT" : "INTERVIEW";
  const at = new Date(input.scheduledAt);
  if (Number.isNaN(at.getTime()) || at < new Date()) throw new AppError("Choose a date and time in the future.", 400, "VALIDATION");
  const duration = Math.min(480, Math.max(10, Number.parseInt(input.durationMinutes, 10) || 30));
  const location = cleanText(input.location, { field: "Location or link", max: 300, optional: true });
  const instructions = cleanText(input.instructions, { field: "Instructions", max: 3000, optional: true });
  return step(
    actor,
    rawId,
    {
      from: ["SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT"],
      to: kind,
      action: kind === "ASSESSMENT" ? "recruitment.assessment_scheduled" : "recruitment.interview_scheduled",
      reason: input.reason ? parseReason(input.reason) : null,
      event: { kind: kind.toLowerCase(), message: `${kind === "ASSESSMENT" ? "An assessment" : "An interview"} was scheduled for ${at.toUTCString()}.` },
      extra: (tx, a) => tx.interview.create({ data: { application_id: a.id, kind, scheduled_at: at, duration_minutes: duration, location, instructions } }),
    },
    req,
  );
}

export async function updateInterview(actor, rawId, rawInterviewId, input = {}, req = null) {
  assist(actor);
  const status = ["COMPLETED", "CANCELLED"].includes(input.status) ? input.status : null;
  if (!status) throw new AppError("Mark it COMPLETED or CANCELLED.", 400, "VALIDATION");
  const iid = parseId(rawInterviewId, "Interview");
  return step(actor, rawId, {
    from: null,
    action: `recruitment.interview_${status.toLowerCase()}`,
    extra: async (tx, a) => {
      const { count } = await tx.interview.updateMany({ where: { id: iid, application_id: a.id, status: "SCHEDULED" }, data: { status } });
      if (count !== 1) throw CONFLICT("That interview isn't scheduled any more.");
    },
  }, req);
}

export function addNote(actor, rawId, input = {}, req = null) {
  assist(actor);
  const body = cleanText(input.note, { field: "Note", min: 2, max: 5000 });
  return step(actor, rawId, { from: null, action: "recruitment.note_added", reason: input.reason ? parseReason(input.reason) : null, extra: (tx, a) => tx.applicationNote.create({ data: { application_id: a.id, author_id: auditActor(actor).id, body } }) }, req);
}

export function recordVerification(actor, rawId, input = {}, req = null) {
  assist(actor);
  if (input.identity !== true && input.references !== true) throw new AppError("Say which check was completed: identity and/or references.", 400, "VALIDATION");
  return step(actor, rawId, {
    from: null,
    action: "recruitment.verification_recorded",
    reason: input.reason ? parseReason(input.reason) : null,
    extra: (tx, a) => tx.application.update({ where: { id: a.id }, data: { ...(input.identity === true && { identity_verified_at: new Date() }), ...(input.references === true && { references_checked_at: new Date() }) } }),
  }, req);
}

export function reject(actor, rawId, input = {}, req = null) {
  owner(actor, "remove");
  const reason = parseReason(input.reason);
  return step(actor, rawId, {
    from: ["SUBMITTED", "SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT", "APPROVED"],
    to: "REJECTED",
    reason,
    data: { decided_at: new Date() },
    action: "recruitment.rejected",
    // The candidate gets a neutral message; the internal reason stays in the audit log.
    event: { kind: "closed", message: "Thank you for applying. IsokoHub won't be moving forward with your application at this time." },
  }, req);
}

export function approve(actor, rawId, input = {}, req = null) {
  owner(actor);
  const reason = parseReason(input.reason);
  return step(actor, rawId, { from: ["SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT"], to: "APPROVED", reason, data: { decided_at: new Date() }, action: "recruitment.approved" }, req);
}

export async function issueOffer(actor, rawId, input = {}, req = null) {
  owner(actor);
  const title = cleanText(input.title, { field: "Role title", min: 3, max: 120 });
  const terms = cleanText(input.terms, { field: "Offer terms", min: 20, max: 8000 });
  if (!EMPLOYMENT_TYPES.includes(input.employmentType)) throw new AppError("Choose EMPLOYEE, CONTRACTOR or VOLUNTEER.", 400, "VALIDATION");
  const start = input.startDate ? new Date(input.startDate) : null;
  const expires = input.expiresAt ? new Date(input.expiresAt) : new Date(Date.now() + 14 * 864e5);
  const keys = Array.isArray(input.responsibilityKeys) ? input.responsibilityKeys.map(String).slice(0, 10) : [];
  return step(actor, rawId, {
    from: ["APPROVED"],
    to: "OFFERED",
    action: "recruitment.offer_issued",
    event: { kind: "offer", message: `You received an appointment offer: ${title}. Review it in the Candidate Portal.`, subject: "You have an offer from IsokoHub" },
    extra: (tx, a) => tx.offer.create({ data: { application_id: a.id, title, terms, employment_type: input.employmentType, start_date: start && !Number.isNaN(start.getTime()) ? start : null, expires_at: expires, responsibility_keys: keys } }),
  }, req);
}

export function withdrawOffer(actor, rawId, input = {}, req = null) {
  owner(actor, "remove");
  const reason = parseReason(input.reason);
  return step(actor, rawId, {
    from: ["OFFERED"],
    to: "APPROVED",
    reason,
    action: "recruitment.offer_withdrawn",
    event: { kind: "offer_withdrawn", message: "The appointment offer was withdrawn." },
    extra: async (tx, a) => {
      const { count } = await tx.offer.updateMany({ where: { application_id: a.id, status: "ISSUED" }, data: { status: "WITHDRAWN", responded_at: new Date() } });
      if (count < 1) throw CONFLICT("There's no open offer to withdraw.");
    },
  }, req);
}

/** The owner records an acceptance received outside the portal (e.g. signed letter). */
export function recordAcceptance(actor, rawId, input = {}, req = null) {
  owner(actor);
  const reason = parseReason(input.reason);
  return step(actor, rawId, {
    from: ["OFFERED"],
    to: "ACCEPTED",
    reason,
    action: "recruitment.offer_acceptance_recorded",
    event: { kind: "offer_accepted", message: "Your acceptance of the offer was recorded." },
    extra: async (tx, a) => {
      const { count } = await tx.offer.updateMany({ where: { application_id: a.id, status: "ISSUED" }, data: { status: "ACCEPTED", responded_at: new Date() } });
      if (count < 1) throw CONFLICT("There's no open offer to accept.");
    },
  }, req);
}

/** Owner: start security onboarding = appointment through the RECRUITMENT path. */
export function startOnboarding(actor, rawId, input = {}, req = null, opts = {}) {
  owner(actor);
  return admins.appoint(actor, { ...input, source: "RECRUITMENT", applicationId: parseId(rawId, "Application") }, req, opts);
}

/** Streams a candidate document to an authorised recruiter. */
export async function document(actor, rawAppId, rawDocId) {
  view(actor);
  const d = await prisma.applicationDocument.findFirst({ where: { id: parseId(rawDocId, "Document"), application_id: parseId(rawAppId, "Application") } });
  if (!d) throw NOT_FOUND("Document");
  const file = privatePath(d.stored_name);
  if (!fs.existsSync(file)) throw NOT_FOUND("Document");
  return { file, name: d.original_name, mime: d.mime };
}
