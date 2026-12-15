// Careers (public) and the Candidate Portal (CANDIDATE, CUSTOMER or VENDOR).
//
// Candidate accounts have no marketplace/business access. Authorisation here is OWNERSHIP:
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
import * as email from "../services/email/emailService.js";
import * as admins from "../platform/admins/adminService.js";
import { emailVerificationRequired } from "../services/authService.js";
import { applicationSnapshot, mapApplicationUploads, validateApplicationStatement } from "./applicationValidation.js";

const tokenHash = (t) => crypto.createHash("sha256").update(String(t || "")).digest("hex");
const CANDIDATE_ROLES = ["CUSTOMER", "VENDOR", "CANDIDATE"];

const PUBLIC_VACANCY = {
  id: true, title: true, summary: true, description: true, requirements: true, department: true,
  responsibilities: true, preferred_qualifications: true, experience_requirements: true, skills: true,
  required_documents: true, allow_immediate_availability: true, employment_type: true, location: true,
  deadline: true, published_at: true, visibility: true, status: true, closed_at: true, applications_open_at: true, archived_at: true, announced_at: true, updated_at: true,
  document_requirements: { orderBy: { position: "asc" }, select: { id: true, label: true, position: true } },
  // Only documents the Owner marked public; candidates' own files are never here.
  attachments: { where: { is_public: true, removed_at: null }, orderBy: [{ position: "asc" }, { id: "asc" }], select: { id: true, title: true, description: true, original_name: true, mime_type: true, size_bytes: true } },
};

/**
 * Accepting applications right now: published, not archived, applications already open and the
 * deadline (if any) not passed. Upcoming, closed and archived vacancies refuse applications.
 */
const openNow = () => {
  const now = new Date();
  return {
    status: "PUBLISHED",
    archived_at: null,
    AND: [{ OR: [{ deadline: null }, { deadline: { gt: now } }] }, { OR: [{ applications_open_at: null }, { applications_open_at: { lte: now } }] }],
  };
};

/** OPEN | UPCOMING | CLOSED | ARCHIVED, as the public sees it. */
export function vacancyState(v, now = new Date()) {
  if (v.archived_at) return "ARCHIVED";
  if (v.status === "CLOSED" || (v.deadline && new Date(v.deadline) <= now)) return "CLOSED";
  if (v.applications_open_at && new Date(v.applications_open_at) > now) return "UPCOMING";
  return "OPEN";
}

/** Strip owner-only bookkeeping from a public vacancy and add its state. */
function publicShape(v) {
  const { archived_at, updated_at, ...rest } = v;
  return { ...rest, state: vacancyState(v) };
}

// Ever published and public; archived ones are off the list. Closed ones stay listed (marked
// closed) for 90 days after closing so people who saw them know what happened.
const listedWhere = () => ({
  visibility: "PUBLIC",
  published_at: { not: null },
  archived_at: null,
  OR: [{ status: "PUBLISHED" }, { status: "CLOSED", closed_at: { gt: new Date(Date.now() - 90 * 864e5) } }],
});

export async function publicVacancies() {
  const rows = await prisma.vacancy.findMany({ where: listedWhere(), orderBy: { published_at: "desc" }, select: PUBLIC_VACANCY });
  const order = { OPEN: 0, UPCOMING: 1, CLOSED: 2 };
  return { vacancies: rows.map(publicShape).sort((a, b) => order[a.state] - order[b.state]) };
}

async function validInvitation(vacancyId, token) {
  if (!token) return null;
  const inv = await prisma.vacancyInvitation.findUnique({ where: { token_hash: tokenHash(token) } });
  if (!inv || inv.vacancy_id !== vacancyId || inv.revoked_at || inv.expires_at <= new Date()) return null;
  return inv;
}

export async function publicVacancy(rawId, inviteToken) {
  const id = parseId(rawId, "Vacancy");
  const v = await prisma.vacancy.findFirst({ where: { id, published_at: { not: null } }, select: PUBLIC_VACANCY });
  if (!v) throw NOT_FOUND("Vacancy");
  if (v.visibility === "INVITE_ONLY" && !(await validInvitation(id, inviteToken))) throw NOT_FOUND("Vacancy");
  // An archived vacancy keeps only a tombstone (title and state), so an old link explains itself.
  if (v.archived_at) return { vacancy: { id: v.id, title: v.title, state: "ARCHIVED" } };
  return { vacancy: publicShape(v) };
}

/** A public document of a publicly listed (or validly invited) vacancy: { file, name, mime }. */
export async function publicAttachment(rawId, rawAttachmentId, inviteToken) {
  const id = parseId(rawId, "Vacancy");
  const aid = parseId(rawAttachmentId, "Document");
  const v = await prisma.vacancy.findFirst({ where: { id, published_at: { not: null }, archived_at: null }, select: { id: true, visibility: true } });
  if (!v || (v.visibility === "INVITE_ONLY" && !(await validInvitation(id, inviteToken)))) throw NOT_FOUND("Document");
  const a = await prisma.vacancyAttachment.findFirst({ where: { id: aid, vacancy_id: id, is_public: true, removed_at: null } });
  if (!a) throw NOT_FOUND("Document");
  return { file: privatePath(a.stored_name), name: a.original_name, mime: a.mime_type };
}

// ── Public vacancy notices ──
// Recently (re)announced, publicly listed vacancies that are open or upcoming. A signed-in person
// who dismissed a notice doesn't get it back until the Owner re-announces the vacancy (a newer
// announced_at). Dismissing never changes the vacancy.
const NOTICE_DAYS = 30;

export async function notices(user) {
  const rows = await prisma.vacancy.findMany({
    where: { ...listedWhere(), status: "PUBLISHED", announced_at: { gt: new Date(Date.now() - NOTICE_DAYS * 864e5) } },
    orderBy: { announced_at: "desc" },
    take: 5,
    select: { id: true, title: true, summary: true, deadline: true, published_at: true, announced_at: true, applications_open_at: true, status: true, archived_at: true, employment_type: true, location: true },
  });
  let dismissed = new Map();
  if (user && rows.length) {
    const d = await prisma.vacancyNoticeDismissal.findMany({ where: { user_id: user.id, vacancy_id: { in: rows.map((r) => r.id) } }, select: { vacancy_id: true, announced_at: true } });
    dismissed = new Map(d.map((x) => [x.vacancy_id, x.announced_at]));
  }
  const list = rows
    .map((v) => ({ ...v, state: vacancyState(v) }))
    .filter((v) => ["OPEN", "UPCOMING"].includes(v.state))
    .filter((v) => !(dismissed.get(v.id) >= v.announced_at))
    .map(({ archived_at, status, ...v }) => v);
  return { notices: list.slice(0, 3) };
}

/** Hide this announcement of a vacancy for this account (all devices). */
export async function dismissNotice(user, rawId) {
  const id = parseId(rawId, "Vacancy");
  const v = await prisma.vacancy.findFirst({ where: { id, visibility: "PUBLIC", published_at: { not: null } }, select: { id: true, announced_at: true } });
  if (!v || !v.announced_at) throw NOT_FOUND("Vacancy");
  await prisma.vacancyNoticeDismissal.upsert({
    where: { user_id_vacancy_id: { user_id: user.id, vacancy_id: id } },
    create: { user_id: user.id, vacancy_id: id, announced_at: v.announced_at },
    update: { announced_at: v.announced_at, dismissed_at: new Date() },
  });
  return { dismissed: true, announced_at: v.announced_at };
}

function assertCandidateUser(user) {
  if (!CANDIDATE_ROLES.includes(user.role)) throw new AppError("Use a candidate, customer or vendor account to apply.", 403, "FORBIDDEN");
}

async function myProfile(user, { create = false } = {}) {
  assertCandidateUser(user);
  let p = await prisma.candidateProfile.findUnique({ where: { user_id: user.id } });
  if (!p && create) p = await prisma.candidateProfile.create({ data: { user_id: user.id } });
  return p;
}

export async function getProfile(user) {
  assertCandidateUser(user);
  const u = await prisma.user.findUnique({ where: { id: user.id }, select: { name: true, email: true, phone: true, email_verified_at: true } });
  return { profile: await myProfile(user), account: { name: u.name, email: u.email, phone: u.phone, emailVerified: !!u.email_verified_at } };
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

export async function apply(user, rawVacancyId, input = {}, req = null, files = []) {
  assertCandidateUser(user);
  const id = parseId(rawVacancyId, "Vacancy");
  const u = await prisma.user.findUnique({ where: { id: user.id }, select: { id: true, name: true, email: true, role: true, email_verified_at: true } });
  // Only while the owner requires email confirmation (Admin Portal -> Settings -> Sign-up).
  if (!u.email_verified_at && (await emailVerificationRequired("CANDIDATE"))) throw new AppError("Confirm your email address before applying.", 403, "EMAIL_NOT_VERIFIED");
  const v = await prisma.vacancy.findFirst({
    where: { id, ...openNow() },
    include: { document_requirements: { orderBy: { position: "asc" }, select: { id: true, label: true, position: true } } },
  });
  if (!v) {
    // Say why for a vacancy the public can see but that isn't taking applications now.
    const seen = await prisma.vacancy.findFirst({ where: { id, visibility: "PUBLIC", published_at: { not: null } }, select: { status: true, deadline: true, applications_open_at: true, archived_at: true } });
    const state = seen && vacancyState(seen);
    if (state === "UPCOMING") throw new AppError("Applications for this vacancy haven't opened yet.", 409, "VACANCY_UPCOMING");
    if (state === "CLOSED" || state === "ARCHIVED") throw new AppError("This vacancy is closed to applications.", 409, "VACANCY_CLOSED");
    throw NOT_FOUND("Vacancy");
  }
  const inv = await validInvitation(id, input.inviteToken);
  if (inv && inv.email !== u.email) throw new AppError("This invitation was sent to a different email address.", 403, "INVITATION_OTHER_EMAIL");
  if (v.visibility === "INVITE_ONLY" && !inv) throw NOT_FOUND("Vacancy");
  const coverLetter = validateApplicationStatement(input.coverLetter);
  const snapshot = applicationSnapshot(input.applicationData, u, v);
  const documents = mapApplicationUploads(files, v.document_requirements);
  const profile = await myProfile(user, { create: true });
  try {
    const a = await prisma.$transaction(async (tx) => {
      const a = await tx.application.create({
        data: {
          vacancy_id: id,
          candidate_id: profile.id,
          cover_letter: coverLetter,
          application_data: snapshot,
          invited: !!inv,
          events: {
            create: {
              actor_id: user.id,
              to_status: "SUBMITTED",
              kind: "submitted",
              message: "Application received.",
            },
          },
        },
      });
      for (const document of documents) {
        const { file } = document;
        await tx.applicationDocument.create({
          data: {
            application_id: a.id,
            kind: document.kind,
            requirement_id: document.requirementId,
            requirement_label: document.requirementLabel,
            category: document.category,
            original_name: String(file.originalname).slice(0, 200),
            stored_name: file.filename,
            mime: file.mimetype,
            size: file.size,
          },
        });
      }
      if (inv && !inv.accepted_at) await tx.vacancyInvitation.update({ where: { id: inv.id }, data: { accepted_at: new Date() } });
      await audit.record({ actor: { id: user.id, role: user.role, label: null }, action: "recruitment.application_submitted", target: { type: "Application", id: a.id }, details: { vacancy_id: id, invited: !!inv }, req }, tx);
      return a;
    });
    // Confirmation to the applicant. Sent after the commit and never blocks the response:
    // a mail problem must not make a saved application look failed.
    email.sendNotice(u, {
      kind: "application-received",
      subject: `Application received: ${v.title}`,
      heading: "We received your application",
      lines: [
        `Your application for “${v.title}” was submitted successfully and sent to the IsokoHub team.`,
        `Reference: application #${a.id}.`,
        "You can follow its status at any time in your Candidate Portal. We'll also email you when something changes.",
      ],
      link: email.appUrl(`/candidate/applications/${a.id}`),
      linkLabel: "Track my application",
    }).catch(() => {});
    return myApplication(user, String(a.id));
  } catch (e) {
    if (e?.code === "P2002") throw CONFLICT("You've already applied for this vacancy.");
    for (const f of files) fs.unlink(f.path, () => {});
    throw e;
  }
}

export async function myApplications(user) {
  const profile = await myProfile(user);
  if (!profile) return { applications: [] };
  const rows = await prisma.application.findMany({
    where: { candidate_id: profile.id },
    orderBy: { id: "desc" },
    select: {
      id: true, status: true, submitted_at: true, updated_at: true,
      vacancy: { select: { id: true, title: true, employment_type: true } },
      _count: {
        select: {
          events: { where: { read_at: null } },
          // What the candidate has to act on (dashboard "Needs your attention").
          requests: { where: { responded_at: null } },
          interviews: { where: { status: "SCHEDULED" } },
          offers: { where: { status: "ISSUED" } },
        },
      },
    },
  });
  return {
    applications: rows.map((r) => ({
      id: r.id, status: r.status, submittedAt: r.submitted_at, updatedAt: r.updated_at, vacancy: r.vacancy, unread: r._count.events,
      attention: { openRequests: r._count.requests, scheduled: r._count.interviews, offers: r._count.offers },
    })),
  };
}

/** One of MY applications, with only candidate-safe fields. */
export async function myApplication(user, rawId) {
  const profile = await myProfile(user);
  const id = parseId(rawId, "Application");
  const a = profile && (await prisma.application.findFirst({
    where: { id, candidate_id: profile.id },
    select: {
      id: true, status: true, cover_letter: true, application_data: true, submitted_at: true, updated_at: true,
      vacancy: { select: { id: true, title: true, summary: true, employment_type: true, location: true } },
      requests: { orderBy: { id: "asc" }, select: { id: true, message: true, due_at: true, response_text: true, responded_at: true, created_at: true, documents: { select: { id: true, original_name: true, size: true, uploaded_at: true } } } },
      documents: { orderBy: { id: "asc" }, select: { id: true, original_name: true, size: true, uploaded_at: true, request_id: true, kind: true, requirement_label: true, category: true } },
      interviews: { orderBy: { scheduled_at: "asc" }, select: { id: true, kind: true, scheduled_at: true, duration_minutes: true, location: true, instructions: true, status: true, submission: true, submitted_at: true } },
      offers: { where: { status: { in: ["ISSUED", "ACCEPTED", "DECLINED", "WITHDRAWN"] } }, orderBy: { id: "desc" }, select: { id: true, title: true, employment_type: true, start_date: true, terms: true, status: true, expires_at: true, issued_at: true, responded_at: true } },
      events: { orderBy: { id: "asc" }, select: { id: true, kind: true, message: true, to_status: true, created_at: true, read_at: true } },
    },
  }));
  if (!a) throw NOT_FOUND("Application");
  // From the Onboarding step: the person's own Admin Portal setup progress and Account ID.
  const adminOnboarding = ["ONBOARDING", "APPOINTED"].includes(a.status) ? await admins.onboardingForCandidate(user.id, a.id) : null;
  return { application: { ...a, adminOnboarding } };
}

/** Opens MY Admin Portal onboarding page (single-use link) from the Candidate Portal. */
export async function openAdminOnboarding(user, rawId, req = null) {
  const id = parseId(rawId, "Application");
  const profile = await myProfile(user);
  const a = profile && (await prisma.application.findFirst({ where: { id, candidate_id: profile.id }, select: { id: true, status: true } }));
  if (!a) throw NOT_FOUND("Application");
  if (a.status !== "ONBOARDING") throw CONFLICT("Admin Portal setup opens when your application reaches the Onboarding step.");
  return admins.candidatePortalInvitation(user, a.id, req);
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
      for (const f of files) await tx.applicationDocument.create({ data: { application_id: id, request_id: rid, kind: "REQUEST_RESPONSE", original_name: String(f.originalname).slice(0, 200), stored_name: f.filename, mime: f.mimetype, size: f.size } });
      await tx.applicationEvent.create({ data: { application_id: id, actor_id: user.id, kind: "information_sent", message: "You sent the requested information.", read_at: new Date() } });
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
    await tx.applicationEvent.create({
      data: { application_id: id, actor_id: user.id, from_status: a.status, to_status: "WITHDRAWN", kind: "withdrawn", message: "You withdrew your application.", read_at: new Date() },
    });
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
    await tx.applicationEvent.create({
      data: {
        application_id: id,
        actor_id: user.id,
        from_status: "OFFERED",
        to_status: accept ? "ACCEPTED" : "DECLINED",
        kind: accept ? "offer_accepted" : "offer_declined",
        message: accept ? "You accepted the offer. IsokoHub will contact you about onboarding." : "You declined the offer.",
        read_at: new Date(),
      },
    });
    await audit.record({ actor: { id: user.id, role: user.role, label: null }, action: accept ? "recruitment.offer_accepted" : "recruitment.offer_declined", target: { type: "Application", id }, details: { offer_id: oid }, req }, tx);
  });
  return myApplication(user, String(id));
}

/**
 * MY recruitment notifications: the candidate-facing timeline messages of my own applications,
 * newest first (the same messages each application's timeline shows; no internal notes exist in it).
 */
export async function myNotifications(user, { limit = 100 } = {}) {
  const profile = await myProfile(user);
  if (!profile) return { notifications: [], unread: 0 };
  const where = { application: { candidate_id: profile.id } };
  const [rows, unread] = await Promise.all([
    prisma.applicationEvent.findMany({
      where,
      orderBy: { id: "desc" },
      take: Math.min(Math.max(Number(limit) || 100, 1), 200),
      select: { id: true, kind: true, message: true, created_at: true, read_at: true, application: { select: { id: true, vacancy: { select: { id: true, title: true } } } } },
    }),
    prisma.applicationEvent.count({ where: { ...where, read_at: null } }),
  ]);
  return {
    unread,
    notifications: rows.map((e) => ({ id: e.id, kind: e.kind, message: e.message, createdAt: e.created_at, read: !!e.read_at, applicationId: e.application.id, vacancy: e.application.vacancy })),
  };
}

/** Marks every notification of MY applications as read. */
export async function markAllRead(user) {
  const profile = await myProfile(user);
  if (!profile) return { ok: true, updated: 0 };
  const { count } = await prisma.applicationEvent.updateMany({ where: { read_at: null, application: { candidate_id: profile.id } }, data: { read_at: new Date() } });
  return { ok: true, updated: count };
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
