// Recruitment: vacancies, applications, interviews/assessments, offers (staff side).
//
// Who decides:
//   recruitment.view    see vacancies and applications (admins who assist)
//   recruitment.assist  shortlist, request information, schedule interviews/assessments,
//                       record checks
//   OWNER ONLY          create/publish/close vacancies, invite candidates, reject, approve,
//                       issue/withdraw offers, record acceptance, start onboarding (appointment).
//
// Statuses are kept apart: recruitment (Application.status) is not employment (StaffRecord) is
// not platform access (PlatformAdmin.status) is not permissions. Applying grants nothing.
// Owner-private notes and verification details are never sent to candidates (candidate.js).
import crypto from "node:crypto";
import fs from "node:fs";
import prisma from "../../utils/prisma.js";
import { withPresence } from "../../services/presence.js";
import * as audit from "../audit.js";
import * as email from "../../services/email/emailService.js";
import { AppError } from "../../utils/errors.js";
import { cleanEmail } from "../../utils/validation.js";
import { authorize, auditActor, auditDetails, parseId, parseReason, cleanText, paging, pageResult, NOT_FOUND, CONFLICT } from "../actors.js";
import { privatePath } from "../../middleware/privateUpload.js";
import * as admins from "../admins/adminService.js";
import { auditFor } from "../auditQuery.js";
import { applicationSearchWhere } from "./applicationSearch.js";
import { shapeAppointmentDecision, decisionSnapshot, onboardingInput } from "./appointmentDecision.js";
import { routineReason } from "../reasons.js";
import { deletedFilter } from "../accounts/deletedFilter.js";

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
  const cleanList = (value, field, max = 10) => {
    const items = Array.isArray(value) ? value : String(value || "").split(/[\n,]/);
    const seen = new Set();
    return items
      .map((item) => cleanText(item, { field, max: 120, optional: true }))
      .filter((item) => {
        if (!item || seen.has(item.toLocaleLowerCase())) return false;
        seen.add(item.toLocaleLowerCase());
        return true;
      })
      .slice(0, max);
  };
  d.title = take("title", () => cleanText(input.title, { field: "Title", min: 3, max: 120 }));
  d.summary = take("summary", () => cleanText(input.summary, { field: "Summary", min: 10, max: 300 }));
  d.description = take("description", () => cleanText(input.description, { field: "Description", min: 20, max: 8000 }));
  d.requirements = take("requirements", () => cleanText(input.requirements, { field: "Requirements", max: 4000, optional: true }));
  d.department = take("department", () => cleanText(input.department, { field: "Department", max: 120, optional: true }));
  d.responsibilities = take("responsibilities", () => cleanText(input.responsibilities, { field: "Responsibilities", max: 4000, optional: true }));
  d.preferred_qualifications = take("preferredQualifications", () => cleanText(input.preferredQualifications, { field: "Preferred qualifications", max: 3000, optional: true }));
  d.experience_requirements = take("experienceRequirements", () => cleanText(input.experienceRequirements, { field: "Experience requirements", max: 2000, optional: true }));
  d.skills = take("skills", () => cleanList(input.skills, "Skill", 20));
  d.required_documents = take("requiredDocuments", () => cleanList(input.requiredDocuments, "Required document", 5));
  d.allow_immediate_availability = take("allowImmediateAvailability", () => input.allowImmediateAvailability === true);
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
  d.applications_open_at = take("applicationsOpenAt", () => {
    if (!input.applicationsOpenAt) return null;
    const t = new Date(input.applicationsOpenAt);
    if (Number.isNaN(t.getTime())) throw new AppError("The opening date isn't a valid date.", 400, "VALIDATION");
    return t;
  });
  d.responsibility_keys = take("responsibilityKeys", () => (Array.isArray(input.responsibilityKeys) ? input.responsibilityKeys.map(String).slice(0, 10) : []));
  return Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined));
}

async function syncDocumentRequirements(tx, vacancyId, labels) {
  const requested = [...new Set(labels.map((label) => label.trim()).filter(Boolean))];
  const existing = await tx.vacancyDocumentRequirement.findMany({ where: { vacancy_id: vacancyId } });
  const byLabel = new Map(existing.map((item) => [item.label.toLocaleLowerCase(), item]));
  const retained = new Set();

  for (const [position, label] of requested.entries()) {
    const match = byLabel.get(label.toLocaleLowerCase());
    if (match) {
      retained.add(match.id);
      if (match.position !== position || match.label !== label) {
        await tx.vacancyDocumentRequirement.update({ where: { id: match.id }, data: { label, position } });
      }
    } else {
      const created = await tx.vacancyDocumentRequirement.create({ data: { vacancy_id: vacancyId, label, position } });
      retained.add(created.id);
    }
  }

  await tx.vacancyDocumentRequirement.deleteMany({
    where: { vacancy_id: vacancyId, ...(retained.size ? { id: { notIn: [...retained] } } : {}) },
  });
}

export async function vacancies(actor, query = {}) {
  view(actor);
  const where = query.status === "ARCHIVED" ? { archived_at: { not: null } } : ["DRAFT", "PUBLISHED", "CLOSED"].includes(query.status) ? { status: query.status, archived_at: null } : {};
  const rows = await prisma.vacancy.findMany({ where, orderBy: { id: "desc" }, include: { _count: { select: { applications: true, invitations: true, attachments: { where: { removed_at: null } } } } } });
  return { vacancies: rows };
}

export async function vacancy(actor, rawId) {
  view(actor);
  const v = await prisma.vacancy.findUnique({
    where: { id: parseId(rawId, "Vacancy") },
    include: {
      document_requirements: { orderBy: { position: "asc" } },
      attachments: { where: { removed_at: null }, orderBy: [{ position: "asc" }, { id: "asc" }], select: { id: true, title: true, description: true, original_name: true, mime_type: true, size_bytes: true, is_public: true, position: true, created_at: true, updated_at: true } },
      _count: { select: { applications: true } },
      invitations: { orderBy: { id: "desc" }, select: { id: true, email: true, expires_at: true, accepted_at: true, revoked_at: true, created_at: true } },
    },
  });
  if (!v) throw NOT_FOUND("Vacancy");
  return { vacancy: v };
}

export async function createVacancy(actor, input = {}, req = null) {
  owner(actor);
  const reason = input.reason ? parseReason(input.reason) : null;
  const v = await prisma.$transaction(async (tx) => {
    const data = vacancyData(input);
    const v = await tx.vacancy.create({ data: { ...data, created_by_id: auditActor(actor).id } });
    await syncDocumentRequirements(tx, v.id, data.required_documents);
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
    const data = vacancyData(input, { partial: true });
    const v = await tx.vacancy.update({ where: { id }, data });
    if (data.required_documents !== undefined) await syncDocumentRequirements(tx, id, data.required_documents);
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
    const now = new Date();
    // Publishing a public vacancy issues its public notice (announced_at); invite-only ones get none.
    const pub = to === "PUBLISHED" && (await tx.vacancy.findUnique({ where: { id }, select: { visibility: true } }))?.visibility === "PUBLIC";
    const { count } = await tx.vacancy.updateMany({ where: { id, status: { in: from }, archived_at: null }, data: { status: to, ...(to === "PUBLISHED" && { published_at: now, ...(pub && { announced_at: now }) }), ...(to === "CLOSED" && { closed_at: now }) } });
    if (count !== 1) throw CONFLICT(`Only a ${from.join(" or ").toLowerCase()} vacancy can be ${to === "PUBLISHED" ? "published" : "closed"}.`);
    await audit.record({ actor: auditActor(actor), action, target: { type: "Vacancy", id }, reason, details: auditDetails(actor), req }, tx);
  });
  return vacancy(actor, String(id));
}

export const publishVacancy = (actor, id, req, reason) => setVacancyStatus(actor, id, "PUBLISHED", ["DRAFT"], "recruitment.vacancy_published", req, reason);
export const closeVacancy = (actor, id, req, reason) => setVacancyStatus(actor, id, "CLOSED", ["DRAFT", "PUBLISHED"], "recruitment.vacancy_closed", req, reason);

/** Permanently remove a vacancy and every application record attached to it. */
export async function deleteVacancy(actor, rawId, input = {}, req = null) {
  owner(actor, "remove");
  const id = parseId(rawId, "Vacancy");
  const reason = parseReason(input.reason);
  const files = await prisma.$transaction(async (tx) => {
    const v = await tx.vacancy.findUnique({ where: { id }, include: { attachments: { select: { stored_name: true } }, applications: { select: { id: true, documents: { select: { stored_name: true } } } } } });
    if (!v) throw NOT_FOUND("Vacancy");
    const candidateFiles = v.applications.flatMap((a) => a.documents.map((d) => d.stored_name));
    const attachmentFiles = v.attachments.map((a) => a.stored_name);
    if (v.applications.length) await tx.application.deleteMany({ where: { vacancy_id: id } });
    await tx.vacancy.delete({ where: { id } });
    await audit.record({ actor: auditActor(actor), action: "recruitment.vacancy_deleted", target: { type: "Vacancy", id }, reason, details: auditDetails(actor, { title: v.title, applications_deleted: v.applications.length, attachments_deleted: v.attachments.length, candidate_documents_deleted: candidateFiles.length }), req }, tx);
    return [...attachmentFiles, ...candidateFiles];
  });
  await Promise.all(files.map(async (name) => fs.promises.unlink(privatePath(name)).catch((error) => { if (error?.code !== "ENOENT") throw error; })));
  return { message: "Vacancy and its applications were permanently deleted." };
}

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
  const via = delivery?.via ?? null;
  // Say what actually happened: only the provider counts as "sent".
  const message = via === "brevo"
    ? `Invitation sent to ${to}.`
    : via === "console"
      ? `Invitation created for ${to}; the email was NOT sent (captured in the server console).`
      : `Invitation created for ${to}, but the email could not be sent.`;
  const out = { message, deliveredVia: via };
  if (revealToken) Object.defineProperty(out, "token", { value: token, enumerable: false });
  return out;
}

// ── Applications ──

export async function applications(actor, query = {}) {
  view(actor);
  const p = paging(query);
  // Search, then filters: both go into `where`, so the count and the pages cover only matches.
  const where = applicationSearchWhere(query.q);
  if (query.vacancyId && /^\d+$/.test(query.vacancyId)) where.vacancy_id = Number(query.vacancyId);
  if (query.status === "active") where.status = { notIn: FINAL };
  else if (APPLICATION_STATUSES.includes(query.status)) where.status = query.status;
  const [items, total] = await Promise.all([
    // candidate.user = the account that applied; its email is the applicant's account email.
    prisma.application.findMany({ where, orderBy: { id: "desc" }, take: p.take, skip: p.skip, select: { id: true, status: true, invited: true, submitted_at: true, updated_at: true, vacancy: { select: { id: true, title: true, employment_type: true } }, candidate: { select: { id: true, headline: true, user: { select: { id: true, user_ref: true, name: true, avatar_url: true, email: true, role: true, suspended_at: true, suspended_reason: true } } } } } }),
    prisma.application.count({ where }),
  ]);
  return pageResult(await withPresence(items, (a) => a.candidate.user.id), total, p);
}

/**
 * People → Candidates: every account with a candidate profile (CANDIDATE accounts, and customers
 * who also applied for a job), with their applications. Search: name, email, phone or Account ID.
 */
export async function candidates(actor, query = {}) {
  view(actor);
  const p = paging(query);
  const s = typeof query.q === "string" ? query.q.trim() : "";
  // Deleted accounts are listed only with ?status=deleted (accounts/deletedFilter.js).
  const userWhere = { AND: [deletedFilter(query.status)] };
  if (s) userWhere.OR = [{ name: { contains: s, mode: "insensitive" } }, { email: { contains: s, mode: "insensitive" } }, { phone: { contains: s } }, ...(/^[1-9]\d{7}$/.test(s) ? [{ user_ref: s }] : [])];
  if (query.status === "suspended") userWhere.suspended_at = { not: null };
  if (query.status === "active") Object.assign(userWhere, { suspended_at: null, email_verified_at: { not: null } });
  if (query.status === "unverified") userWhere.email_verified_at = null;
  const where = { user: userWhere };
  const [rows, total] = await Promise.all([
    prisma.candidateProfile.findMany({
      where,
      orderBy: { id: "desc" },
      take: p.take,
      skip: p.skip,
      select: {
        id: true,
        headline: true,
        location: true,
        user: { select: { id: true, user_ref: true, name: true, avatar_url: true, email: true, phone: true, role: true, email_verified_at: true, suspended_at: true, suspended_reason: true, created_at: true } },
        _count: { select: { applications: true } },
        applications: { orderBy: { id: "desc" }, take: 1, select: { id: true, status: true, submitted_at: true, vacancy: { select: { id: true, title: true } } } },
      },
    }),
    prisma.candidateProfile.count({ where }),
  ]);
  const items = rows.map((c) => ({
    profileId: c.id,
    id: c.user.id,
    userRef: c.user.user_ref,
    name: c.user.name,
    avatarUrl: c.user.avatar_url ?? null,
    email: c.user.email,
    phone: c.user.phone,
    role: c.user.role,
    status: c.user.suspended_reason === "Account deleted" ? "DELETED" : c.user.suspended_at ? "SUSPENDED" : c.user.email_verified_at ? "ACTIVE" : "UNVERIFIED",
    joinedAt: c.user.created_at,
    headline: c.headline,
    location: c.location,
    applications: c._count.applications,
    latest: c.applications[0] ? { id: c.applications[0].id, status: c.applications[0].status, submittedAt: c.applications[0].submitted_at, vacancy: c.applications[0].vacancy.title } : null,
  }));
  return pageResult(await withPresence(items), total, p);
}

async function setCandidateAccountSuspension(actor, rawUserId, rawReason, req, suspended) {
  authorize(actor, { permission: "candidates.suspend", kind: suspended ? "remove" : "grant" });
  const id = parseId(rawUserId, "Candidate account");
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
    const candidate = await tx.candidateProfile.findUnique({ where: { user_id: id }, select: { user: { select: { id: true, role: true, name: true, email: true, suspended_at: true, suspended_reason: true } } } });
    const u = candidate?.user;
    if (!u) throw NOT_FOUND("Candidate account");
    if (u.suspended_reason === "Account deleted") throw CONFLICT("This account was deleted and can't be changed.");
    const { count } = await tx.user.updateMany({
      where: { id, suspended_at: suspended ? null : { not: null }, ...(suspended ? {} : { OR: [{ suspended_reason: null }, { suspended_reason: { not: "Account deleted" } }] }) },
      data: suspended ? { suspended_at: new Date(), suspended_reason: reason, token_version: { increment: 1 } } : { suspended_at: null, suspended_reason: null },
    });
    if (count !== 1) throw CONFLICT(suspended ? "This account is already suspended." : "This account isn't suspended.");
    await audit.record({ actor: auditActor(actor), action: suspended ? "recruitment.candidate_account_suspended" : "recruitment.candidate_account_reinstated", target: { type: "User", id }, reason, details: auditDetails(actor, { role: u.role, email: u.email, sessions_ended: suspended }), req }, tx);
  });
  return { message: suspended ? "Candidate account suspended. They can no longer sign in." : "Candidate account reinstated. They can sign in again." };
}

export const suspendCandidateAccount = (actor, id, reason, req) => setCandidateAccountSuspension(actor, id, reason, req, true);
export const reinstateCandidateAccount = (actor, id, reason, req) => setCandidateAccountSuspension(actor, id, reason, req, false);

export async function application(actor, rawId, req = null, { auditSensitive = true } = {}) {
  view(actor);
  const ownerView = actor.role === "PLATFORM_OWNER";
  const a = await prisma.application.findUnique({
    where: { id: parseId(rawId, "Application") },
    include: {
      vacancy: true,
      candidate: { include: { user: { select: { id: true, user_ref: true, name: true, email: true, role: true, email_verified_at: true, suspended_at: true, created_at: true } } } },
      requests: { orderBy: { id: "asc" }, include: { documents: { select: { id: true, original_name: true, mime: true, size: true, uploaded_at: true } } } },
      documents: {
        orderBy: { id: "asc" },
        select: {
          id: true, original_name: true, mime: true, size: true, uploaded_at: true, request_id: true, kind: true,
          requirement_id: true, requirement_label: true, category: true,
        },
      },
      ...(ownerView && { notes: { orderBy: { id: "asc" }, include: { author: { select: { id: true, name: true } } } } }),
      interviews: { orderBy: { scheduled_at: "asc" } },
      offers: { orderBy: { id: "desc" } },
      events: { orderBy: [{ created_at: "asc" }, { id: "asc" }], include: { actor: { select: { id: true, name: true, role: true } } } },
      platform_admin: { select: { user_id: true, status: true } },
      appointment_decided_by: { select: { id: true, name: true } },
    },
  });
  if (!a) throw NOT_FOUND("Application");
  shapeAppointmentDecision(a, ownerView);
  if (ownerView && auditSensitive) {
    await audit.record({
      actor: auditActor(actor),
      action: "recruitment.owner_notes_viewed",
      target: { type: "Application", id: a.id },
      details: auditDetails(actor, { private_notes_included: true }),
      req,
    });
  }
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
  await email.sendNotice(u, { kind: "recruitment-update", subject, heading: subject, lines: [line, "Open your Candidate Portal for details."], link: email.appUrl("/candidate"), linkLabel: "Open the Candidate Portal" });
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
    if (to && a.status === "SUBMITTED") {
      await tx.applicationEvent.create({
        data: {
          application_id: id,
          actor_id: auditActor(actor).id,
          from_status: "SUBMITTED",
          to_status: "SUBMITTED",
          kind: "under_review",
          message: "Your application is now under review.",
        },
      });
    }
    if (event || to) {
      const statusEvent = event || { kind: "status_changed", message: `Your application status changed to ${to.toLowerCase().replaceAll("_", " ")}.` };
      await tx.applicationEvent.create({
        data: {
          application_id: id,
          actor_id: auditActor(actor).id,
          from_status: to ? a.status : null,
          to_status: to || null,
          kind: statusEvent.kind,
          message: statusEvent.message,
        },
      });
    }
    await audit.record({ actor: auditActor(actor), action, target: { type: "Application", id }, reason, details: auditDetails(actor, { from: a.status, to: to ?? a.status }), req }, tx);
    return a;
  });
  if (event && event.notify !== false) await notifyCandidate(a.user_id, event.subject || "Update on your IsokoHub application", event.message);
  return application(actor, String(id), null, { auditSensitive: false });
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
  owner(actor);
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
  return step(actor, rawId, {
    from: ["SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT"],
    to: "APPROVED",
    reason,
    data: { decided_at: new Date() },
    action: "recruitment.approved",
    event: { kind: "approved", message: "Your application has advanced to final review.", notify: false },
  }, req);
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

// ── Appointment decision (pending onboarding) ──
//
// The Owner may decide to appoint before an IsokoHub work email exists. The decision is kept on
// the application (status stays ACCEPTED) and creates nothing else: no platform account, no
// invitation, no candidate-visible event or email. Adding a work email later runs the normal
// appointment below. Pending = status ACCEPTED and appointment_decided_at set.

const DECISION_SELECT = { appointment_decided_at: true, appointment_reason: true, appointment_responsibility_keys: true };

/**
 * Owner: save (or update) the decision to appoint without a work email. input: { reason,
 * responsibilities? } – responsibilities default to the accepted offer's.
 */
export async function saveAppointmentDecision(actor, rawId, input = {}, req = null) {
  owner(actor);
  const id = parseId(rawId, "Application");
  const reason = parseReason(input.reason);
  await prisma.$transaction(async (tx) => {
    await lockApp(tx, id, ["ACCEPTED"]);
    const row = await tx.application.findUnique({
      where: { id },
      select: { ...DECISION_SELECT, platform_admin: { select: { user_id: true } }, offers: { where: { status: "ACCEPTED" }, orderBy: { id: "desc" }, take: 1, select: { responsibility_keys: true } } },
    });
    if (row.platform_admin) throw CONFLICT("This application already has a platform account.");
    const offer = row.offers[0];
    if (!offer) throw CONFLICT("Only an application whose offer was accepted can move to appointment.");
    const given = Array.isArray(input.responsibilities) && input.responsibilities.length ? input.responsibilities : null;
    const responsibilities = await admins.knownResponsibilities(tx, given ?? offer.responsibility_keys ?? []);
    if (!responsibilities.length) throw new AppError("Assign at least one responsibility. Administrators never get every permission automatically.", 400, "VALIDATION");
    const before = decisionSnapshot(row);
    const ownerId = auditActor(actor).id;
    await tx.application.update({
      where: { id },
      data: { appointment_decided_at: new Date(), appointment_decided_by_id: ownerId, appointment_reason: reason, appointment_responsibility_keys: responsibilities },
    });
    await audit.record({
      actor: auditActor(actor),
      action: before ? "recruitment.appointment_decision_updated" : "recruitment.appointment_decided",
      target: { type: "Application", id },
      reason,
      details: auditDetails(actor, { status: "ACCEPTED", pending_work_email: true, responsibilities, ...(before && { previous: before }) }),
      req,
    }, tx);
  });
  return application(actor, String(id), null, { auditSensitive: false });
}

/** Owner: cancel a pending appointment decision. The application stays ACCEPTED. */
export async function cancelAppointmentDecision(actor, rawId, input = {}, req = null) {
  owner(actor);
  const id = parseId(rawId, "Application");
  const reason = parseReason(input.reason);
  await prisma.$transaction(async (tx) => {
    await lockApp(tx, id, ["ACCEPTED"]);
    const row = await tx.application.findUnique({ where: { id }, select: DECISION_SELECT });
    const before = decisionSnapshot(row);
    if (!before) throw CONFLICT("There's no pending appointment decision to cancel.");
    await tx.application.update({
      where: { id },
      data: { appointment_decided_at: null, appointment_decided_by_id: null, appointment_reason: null, appointment_responsibility_keys: [] },
    });
    await audit.record({
      actor: auditActor(actor),
      action: "recruitment.appointment_decision_cancelled",
      target: { type: "Application", id },
      reason,
      details: auditDetails(actor, { status: "ACCEPTED", previous: before }),
      req,
    }, tx);
  });
  return application(actor, String(id), null, { auditSensitive: false });
}

/**
 * Owner: start security onboarding = appointment through the RECRUITMENT path. Needs the
 * IsokoHub work email (platformEmail). With a pending decision, its reason and responsibilities
 * are used unless new ones are given; appoint() re-checks everything inside its transaction.
 */
export async function startOnboarding(actor, rawId, input = {}, req = null, opts = {}) {
  owner(actor);
  const applicationId = parseId(rawId, "Application");
  const saved = await prisma.application.findUnique({ where: { id: applicationId }, select: { status: true, ...DECISION_SELECT } });
  const pending = saved?.status === "ACCEPTED" ? decisionSnapshot(saved) : null;
  return admins.appoint(actor, { ...onboardingInput(input, pending), source: "RECRUITMENT", applicationId }, req, opts);
}

/** Streams a candidate document to an authorised recruiter. */
export async function document(actor, rawAppId, rawDocId, req = null) {
  view(actor);
  const applicationId = parseId(rawAppId, "Application");
  const d = await prisma.applicationDocument.findFirst({ where: { id: parseId(rawDocId, "Document"), application_id: applicationId } });
  if (!d) throw NOT_FOUND("Document");
  const file = privatePath(d.stored_name);
  if (!fs.existsSync(file)) throw NOT_FOUND("Document");
  await audit.record({
    actor: auditActor(actor),
    action: "recruitment.document_downloaded",
    target: { type: "ApplicationDocument", id: d.id },
    details: auditDetails(actor, { application_id: applicationId, requirement_id: d.requirement_id, category: d.category }),
    req,
  });
  return { file, name: d.original_name, mime: d.mime };
}

// ── Archive, re-announce (owner) ──

/** Archive: off the public Careers page entirely. Only a draft or closed vacancy (close it first). */
export async function archiveVacancy(actor, rawId, input = {}, req = null) {
  owner(actor);
  const id = parseId(rawId, "Vacancy");
  const reason = await routineReason(input.reason);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.vacancy.updateMany({ where: { id, archived_at: null, status: { in: ["DRAFT", "CLOSED"] } }, data: { archived_at: new Date() } });
    if (count !== 1) throw CONFLICT("Only a draft or closed vacancy can be archived. Close it first.");
    await audit.record({ actor: auditActor(actor), action: "recruitment.vacancy_archived", target: { type: "Vacancy", id }, reason, details: auditDetails(actor), req }, tx);
  });
  return vacancy(actor, String(id));
}

export async function unarchiveVacancy(actor, rawId, input = {}, req = null) {
  owner(actor);
  const id = parseId(rawId, "Vacancy");
  const reason = await routineReason(input.reason);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.vacancy.updateMany({ where: { id, archived_at: { not: null } }, data: { archived_at: null } });
    if (count !== 1) throw CONFLICT("This vacancy isn't archived.");
    await audit.record({ actor: auditActor(actor), action: "recruitment.vacancy_unarchived", target: { type: "Vacancy", id }, reason, details: auditDetails(actor), req }, tx);
  });
  return vacancy(actor, String(id));
}

/**
 * Re-issue the public notice after a meaningful update: people who dismissed the earlier notice
 * see it again. Only for a published, public, unarchived vacancy.
 */
export async function announceVacancy(actor, rawId, input = {}, req = null) {
  owner(actor);
  const id = parseId(rawId, "Vacancy");
  const reason = await routineReason(input.reason);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.vacancy.updateMany({ where: { id, status: "PUBLISHED", visibility: "PUBLIC", archived_at: null }, data: { announced_at: new Date() } });
    if (count !== 1) throw CONFLICT("Only a published public vacancy can be announced.");
    await audit.record({ actor: auditActor(actor), action: "recruitment.vacancy_announced", target: { type: "Vacancy", id }, reason, details: auditDetails(actor), req }, tx);
  });
  return vacancy(actor, String(id));
}

// ── Vacancy documents (owner manages; recruitment.view may read) ──
// Files live in private storage (random names, signature-checked by the route before this runs).
// The public can download one only while it is marked public and the vacancy is publicly listed
// (careers.js). Removal is soft so the record of what was published stays.
const MAX_ATTACHMENTS = 10;

function attachmentFields(input, { partial = false } = {}) {
  const d = {};
  if (!partial || input.title !== undefined) d.title = cleanText(input.title, { field: "Title", min: 2, max: 120 });
  if (!partial || input.description !== undefined) d.description = cleanText(input.description, { field: "Description", max: 500, optional: true });
  if (input.isPublic !== undefined) d.is_public = input.isPublic === true || input.isPublic === "true";
  if (input.position !== undefined) d.position = Number.parseInt(input.position, 10) || 0;
  return d;
}

export async function addAttachment(actor, rawId, input = {}, file, req = null) {
  owner(actor);
  const id = parseId(rawId, "Vacancy");
  if (!file) throw new AppError("Choose a file (PDF, JPG or PNG, up to 5 MB).", 400, "VALIDATION");
  const data = attachmentFields(input);
  const a = await prisma.$transaction(async (tx) => {
    const v = await tx.vacancy.findUnique({ where: { id }, select: { id: true, archived_at: true } });
    if (!v) throw NOT_FOUND("Vacancy");
    if (v.archived_at) throw CONFLICT("Unarchive the vacancy before changing its documents.");
    const count = await tx.vacancyAttachment.count({ where: { vacancy_id: id, removed_at: null } });
    if (count >= MAX_ATTACHMENTS) throw new AppError(`A vacancy can have up to ${MAX_ATTACHMENTS} documents.`, 400, "VALIDATION");
    const a = await tx.vacancyAttachment.create({
      data: { ...data, position: data.position ?? count, vacancy_id: id, stored_name: file.filename, original_name: String(file.originalname).slice(0, 200), mime_type: file.mimetype, size_bytes: file.size, uploaded_by_id: auditActor(actor).id },
    });
    await audit.record({ actor: auditActor(actor), action: "recruitment.vacancy_document_added", target: { type: "Vacancy", id }, details: auditDetails(actor, { attachment_id: a.id, title: a.title, public: a.is_public }), req }, tx);
    return a;
  });
  return { attachment: { id: a.id }, ...(await vacancy(actor, String(id))) };
}

export async function updateAttachment(actor, rawId, rawAttachmentId, input = {}, req = null) {
  owner(actor);
  const id = parseId(rawId, "Vacancy");
  const aid = parseId(rawAttachmentId, "Document");
  const data = attachmentFields(input, { partial: true });
  if (!Object.keys(data).length) throw new AppError("Nothing to change.", 400, "VALIDATION");
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.vacancyAttachment.updateMany({ where: { id: aid, vacancy_id: id, removed_at: null }, data });
    if (count !== 1) throw NOT_FOUND("Document");
    await audit.record({ actor: auditActor(actor), action: "recruitment.vacancy_document_updated", target: { type: "Vacancy", id }, details: auditDetails(actor, { attachment_id: aid, fields: Object.keys(data) }), req }, tx);
  });
  return vacancy(actor, String(id));
}

export async function removeAttachment(actor, rawId, rawAttachmentId, input = {}, req = null) {
  owner(actor);
  const id = parseId(rawId, "Vacancy");
  const aid = parseId(rawAttachmentId, "Document");
  const reason = await routineReason(input.reason);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.vacancyAttachment.updateMany({ where: { id: aid, vacancy_id: id, removed_at: null }, data: { removed_at: new Date(), is_public: false } });
    if (count !== 1) throw NOT_FOUND("Document");
    await audit.record({ actor: auditActor(actor), action: "recruitment.vacancy_document_removed", target: { type: "Vacancy", id }, reason, details: auditDetails(actor, { attachment_id: aid }), req }, tx);
  });
  return vacancy(actor, String(id));
}

export async function attachmentFile(actor, rawId, rawAttachmentId) {
  view(actor);
  const a = await prisma.vacancyAttachment.findFirst({ where: { id: parseId(rawAttachmentId, "Document"), vacancy_id: parseId(rawId, "Vacancy"), removed_at: null } });
  if (!a) throw NOT_FOUND("Document");
  const file = privatePath(a.stored_name);
  if (!fs.existsSync(file)) throw NOT_FOUND("Document");
  return { file, name: a.original_name, mime: a.mime_type };
}
