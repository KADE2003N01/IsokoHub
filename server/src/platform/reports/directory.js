// Read-only reports for the terminal (npm run ops): the extra columns of the customer, vendor,
// administrator and owner lists, the administrator journey and the recruitment pipeline.
//
// Everything here only READS (the terminal runs read commands on a connection where PostgreSQL
// refuses writes). The list reports never change what is listed: they take the page an existing
// service returned (same filters, order and paging) and add fields for those rows only.
// Nothing is invented: a value the database doesn't hold is null, and fields the platform never
// records are named in NOT_RECORDED so the terminal can say so.
//
// These reports are used by the terminal only; the Admin Portal API is unchanged.
import prisma from "../../utils/prisma.js";
import { hhmm } from "../../utils/helpers.js";
import { sectorOfType } from "../../utils/sectors.js";
import { authorize, parseId } from "../actors.js";
import { AppError } from "../../utils/errors.js";
import { effectivePermissions, PERMISSIONS } from "../permissions.js";
import { parseUserRef } from "../userRef.js";

/** Facts IsokoHub does not record anywhere; shown as "Not recorded", never guessed. */
export const NOT_RECORDED = {
  customerLastSignIn: "Customer and vendor sign-ins are not recorded (only platform sign-ins are audited).",
};

const ids = (rows) => rows.map((r) => Number(r.id)).filter(Number.isSafeInteger);
const byId = (rows) => new Map(rows.map((r) => [Number(r.id), r]));

/** Last successful platform sign-in per user, from the audit log (platform accounts only). */
async function lastPlatformSignIns(userIds) {
  if (!userIds.length) return new Map();
  const rows = await prisma.$queryRaw`
    SELECT actor_id AS id, max(created_at) AS at FROM "AuditLog"
    WHERE action = 'platform.login.success' AND actor_id = ANY(${userIds}::int[])
    GROUP BY actor_id`;
  return new Map(rows.map((r) => [Number(r.id), r.at]));
}

/** Security state of platform accounts: counts and expiry times only, never a secret. */
async function platformSecurity(userIds) {
  if (!userIds.length) return new Map();
  const rows = await prisma.$queryRaw`
    SELECT u.id,
           u.totp_enabled_at,
           (SELECT count(*)::int FROM "RecoveryCode" rc WHERE rc.user_id = u.id AND rc.used_at IS NULL) AS codes_left,
           (SELECT count(*)::int FROM "WebAuthnCredential" w WHERE w.user_id = u.id AND w.revoked_at IS NULL) AS security_keys,
           s.locked_until, s.two_factor_suspended_until, s.two_factor_restored_at
    FROM "User" u LEFT JOIN "PlatformAuthState" s ON s.user_id = u.id
    WHERE u.id = ANY(${userIds}::int[])`;
  const now = new Date();
  return new Map(rows.map((r) => [Number(r.id), {
    twoFactorEnabled: !!r.totp_enabled_at,
    twoFactorSince: r.totp_enabled_at,
    recoveryCodesLeft: r.codes_left,
    securityKeys: r.security_keys,
    // Only future times matter: an expired lock or suspension is no longer in force.
    lockedUntil: r.locked_until && r.locked_until > now ? r.locked_until : null,
    twoFactorSuspendedUntil: r.two_factor_suspended_until && r.two_factor_suspended_until > now && !r.two_factor_restored_at ? r.two_factor_suspended_until : null,
  }]));
}

// ── Customers ──
export async function enrichCustomers(actor, page) {
  authorize(actor, { permission: "customers.view" });
  const list = ids(page.items);
  const rows = list.length
    ? await prisma.$queryRaw`
      SELECT u.id, u.address, u.pending_email, u.email_verified_at, u.suspended_at, u.suspended_reason,
             (u.password_hash IS NOT NULL) AS has_password, (u.google_id IS NOT NULL) AS has_google,
             (SELECT coalesce(sum(o.total_amount), 0)::float8 FROM "Order" o WHERE o.customer_id = u.id AND o.status = 'COMPLETED') AS spent,
             (SELECT max(o.created_at) FROM "Order" o WHERE o.customer_id = u.id) AS last_order_at,
             (SELECT count(*)::int FROM "Review" r WHERE r.user_id = u.id) AS reviews,
             (SELECT count(*)::int FROM "Favorite" f WHERE f.user_id = u.id) AS favorites,
             EXISTS (SELECT 1 FROM "Vendor" v WHERE v.user_id = u.id) AS owns_business,
             (SELECT count(*)::int FROM "BusinessMember" m WHERE m.user_id = u.id AND m.removed_at IS NULL) AS business_memberships,
             (SELECT count(*)::int FROM "PlatformAdmin" a WHERE a.linked_user_id = u.id AND a.status <> 'REVOKED') AS admin_appointments,
             (SELECT count(*)::int FROM "Application" ap JOIN "CandidateProfile" c ON c.id = ap.candidate_id WHERE c.user_id = u.id) AS applications
      FROM "User" u WHERE u.id = ANY(${list}::int[])`
    : [];
  const extra = byId(rows);
  return {
    ...page,
    notRecorded: { lastSignIn: NOT_RECORDED.customerLastSignIn },
    items: page.items.map((c) => {
      const x = extra.get(Number(c.id)) || {};
      return {
        ...c,
        address: x.address ?? null,
        pendingEmail: x.pending_email ?? null,
        emailVerifiedAt: x.email_verified_at ?? null,
        signInMethods: signInMethods(x.has_password, x.has_google),
        suspendedAt: x.suspended_at ?? null,
        suspendedReason: x.suspended_reason ?? null,
        totalSpent: x.spent ?? 0,
        lastOrderAt: x.last_order_at ?? null,
        reviews: x.reviews ?? 0,
        favorites: x.favorites ?? 0,
        lastSignIn: null,
        relationships: {
          ownsBusiness: !!x.owns_business,
          businessMemberships: x.business_memberships ?? 0,
          adminAppointments: x.admin_appointments ?? 0,
          applications: x.applications ?? 0,
        },
      };
    }),
  };
}

function signInMethods(hasPassword, hasGoogle) {
  return [hasPassword && "Password", hasGoogle && "Google"].filter(Boolean).join(" + ") || "None set";
}

// ── Vendors ──
/** "Open now" only when it can be worked out: the shop's own switch AND its hours (local time). */
function openNow(v, now = new Date()) {
  // No fixed opening hours: open whenever the shop's own switch is on (never "closed" for lack of hours).
  if (v.fixed_hours === false) return !!v.is_open;
  const open = hhmm(v.opens_at);
  const close = hhmm(v.closes_at);
  if (!Number.isFinite(open) || !Number.isFinite(close)) return null;
  const minutes = now.getHours() * 60 + now.getMinutes();
  const withinHours = open <= close ? minutes >= open && minutes < close : minutes >= open || minutes < close;
  return !!v.is_open && withinHours;
}

export async function enrichVendors(actor, page) {
  authorize(actor, { permission: "businesses.view" });
  const list = ids(page.items);
  const rows = list.length
    ? await prisma.$queryRaw`
      SELECT v.id, v.phone AS shop_phone, v.opens_at, v.closes_at, v.fixed_hours, v.pickup_slots, v.pickup_arranged, v.delivery_arranged, v.is_open, v.prep_minutes, v.slot_capacity,
             v.reviewed_at, v.rejection_reason, v.suspended_at, v.suspended_reason,
             u.phone AS owner_phone, rb.name AS reviewed_by,
             (SELECT coalesce(sum(o.total_amount), 0)::float8 FROM "Order" o WHERE o.vendor_id = v.id AND o.status = 'COMPLETED') AS revenue,
             (SELECT count(*)::int FROM "MenuItem" mi WHERE mi.vendor_id = v.id AND mi.removed_at IS NULL AND NOT mi.is_archived) AS active_items
      FROM "Vendor" v
      JOIN "User" u ON u.id = v.user_id
      LEFT JOIN "User" rb ON rb.id = v.reviewed_by_id
      WHERE v.id = ANY(${list}::int[])`
    : [];
  const extra = byId(rows);
  return {
    ...page,
    notRecorded: { lastSignIn: NOT_RECORDED.customerLastSignIn },
    items: page.items.map((b) => {
      const x = extra.get(Number(b.id)) || {};
      const food = sectorOfType(b.cuisine) === "food";
      return {
        ...b,
        businessType: b.cuisine || null,
        // The free-text type doubles as the cuisine only for food businesses.
        cuisineIfFood: food ? b.cuisine : null,
        shopPhone: x.shop_phone ?? null,
        owner: { ...b.owner, phone: x.owner_phone ?? null },
        hours: x.fixed_hours === false ? "No fixed hours (by arrangement)" : x.opens_at && x.closes_at ? `${x.opens_at}–${x.closes_at}` : null,
        fulfilment: x.id ? [x.pickup_slots && "Pickup slots", x.pickup_arranged && "Pickup by arrangement", x.delivery_arranged && "Delivery by arrangement"].filter(Boolean) : null,
        acceptingOrders: x.is_open ?? null,
        // A hidden business (not approved, or suspended) is never open to customers.
        openNow: x.opens_at ? !!b.visible && openNow(x) : null,
        prepMinutes: x.prep_minutes ?? null,
        slotCapacity: x.slot_capacity ?? null,
        activeItems: x.active_items ?? 0,
        revenueCompleted: x.revenue ?? 0,
        reviewedAt: x.reviewed_at ?? null,
        reviewedBy: x.reviewed_by ?? null,
        rejectionReason: x.rejection_reason ?? null,
        suspendedAt: x.suspended_at ?? null,
        suspendedReason: x.suspended_reason ?? null,
        lastSignIn: null,
      };
    }),
  };
}

// ── Administrators ──
export async function enrichAdmins(actor, data) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  const list = ids(data.admins);
  const [phones, signIns, security] = await Promise.all([
    list.length ? prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, phone: true, suspended_at: true, platform_admin: { select: { invitation_accepted_at: true, recovery_codes_acknowledged_at: true } } } }) : [],
    lastPlatformSignIns(list),
    platformSecurity(list),
  ]);
  const extra = byId(phones);
  return {
    ...data,
    admins: data.admins.map((a) => ({
      ...a,
      phone: extra.get(Number(a.id))?.phone ?? null,
      accountSuspendedAt: extra.get(Number(a.id))?.suspended_at ?? null,
      onboardingDates: {
        invitationAcceptedAt: extra.get(Number(a.id))?.platform_admin?.invitation_accepted_at ?? null,
        recoveryCodesAcknowledgedAt: extra.get(Number(a.id))?.platform_admin?.recovery_codes_acknowledged_at ?? null,
      },
      lastSignIn: signIns.get(Number(a.id)) ?? null,
      effectivePermissionCount: a.permissions.length,
      securityState: security.get(Number(a.id)) ?? null,
    })),
  };
}

// ── Any account by Account ID (user:find) ──
/** Owner only: the reference spans every role, so the lookup is as wide as the owner's view. */
export async function findByUserRef(actor, raw) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  const ref = parseUserRef(raw);
  if (!ref) throw new AppError("Give an eight-digit Account ID (for example 48271639).", 400, "VALIDATION");
  const u = await prisma.user.findUnique({
    where: { user_ref: ref },
    select: { id: true, user_ref: true, role: true, name: true, email: true, email_verified_at: true, suspended_at: true, created_at: true, vendor: { select: { id: true, shop_name: true } }, platform_admin: { select: { status: true } } },
  });
  if (!u) throw new AppError("No account has that Account ID.", 404, "NOT_FOUND");
  const next = {
    CUSTOMER: `npm run ops -- customer:show --id ${u.id}`,
    VENDOR: u.vendor ? `npm run ops -- vendor:show --id ${u.vendor.id}` : "Vendor account without a business record.",
    CANDIDATE: "npm run ops -- recruitment:applications (filter by the candidate)",
    PLATFORM_ADMIN: `npm run ops -- admin:show --id ${u.id}`,
    PLATFORM_OWNER: "npm run ops -- owner:list",
  }[u.role];
  return {
    id: u.id,
    userRef: u.user_ref,
    role: u.role,
    name: u.name,
    email: u.email,
    status: u.suspended_at ? "SUSPENDED" : u.platform_admin ? u.platform_admin.status : u.email_verified_at ? "ACTIVE" : "UNVERIFIED",
    business: u.vendor ? { id: u.vendor.id, shopName: u.vendor.shop_name } : null,
    createdAt: u.created_at,
    next,
  };
}

// ── Owner and administrators together (owner:list) ──
export async function platformPeople(actor) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  const people = await prisma.user.findMany({
    where: { role: { in: ["PLATFORM_OWNER", "PLATFORM_ADMIN"] } },
    orderBy: [{ role: "desc" }, { id: "asc" }],
    select: {
      id: true, user_ref: true, role: true, name: true, email: true, phone: true, email_verified_at: true, suspended_at: true, created_at: true,
      platform_admin: { select: { status: true, permissions: true, responsibilities: { select: { responsibility_key: true, responsibility: { select: { permissions: true } } } } } },
    },
  });
  const list = people.map((p) => p.id);
  const [signIns, security] = await Promise.all([lastPlatformSignIns(list), platformSecurity(list)]);
  return {
    people: people.map((p) => {
      const owner = p.role === "PLATFORM_OWNER";
      const perms = effectivePermissions(p);
      return {
        id: p.id,
        userRef: p.user_ref,
        role: owner ? "OWNER" : "ADMIN",
        name: p.name,
        email: p.email,
        phone: p.phone,
        emailVerifiedAt: p.email_verified_at,
        status: owner ? (p.suspended_at ? "SUSPENDED" : "ACTIVE") : p.platform_admin?.status ?? "UNKNOWN",
        accountSuspended: !!p.suspended_at,
        createdAt: p.created_at,
        lastSignIn: signIns.get(p.id) ?? null,
        securityState: security.get(p.id) ?? null,
        responsibilities: owner ? [] : (p.platform_admin?.responsibilities ?? []).map((r) => r.responsibility_key),
        permissions: owner ? "ALL (owner, including owner-only powers)" : perms.join(", "),
        permissionCount: owner ? Object.keys(PERMISSIONS).length : perms.length,
      };
    }),
  };
}

// ── Administrator journey (recruitment + onboarding) ──
export const STEP = { DONE: "DONE", WAITING: "WAITING", NOT_STARTED: "NOT STARTED", FAILED: "FAILED", UNKNOWN: "UNKNOWN", NA: "N/A" };
const step = (n, name, status, { at = null, by = null, note = null, who = null } = {}) => ({ step: n, name, status, at, by, note, waitingOn: status === STEP.WAITING ? who : null });
const IN_REVIEW = ["SUBMITTED", "SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT"];

/** "terminal: Jane" stays; otherwise the actor's name (never their email). */
async function actorNames(rows) {
  const wanted = [...new Set(rows.map((r) => r.actor_id).filter(Boolean))];
  const users = wanted.length ? await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return (row) => (row ? (row.actor_label?.startsWith("terminal:") ? row.actor_label : names.get(row.actor_id) || (row.actor_id ? `user #${row.actor_id}` : row.actor_role || null)) : null);
}

async function loadApplication(id) {
  return prisma.application.findUnique({
    where: { id },
    select: {
      id: true, status: true, submitted_at: true, identity_verified_at: true, references_checked_at: true, decided_at: true,
      vacancy: { select: { id: true, title: true } },
      candidate: { select: { user: { select: { id: true, user_ref: true, name: true, email: true, email_verified_at: true } } } },
      requests: { select: { id: true, created_at: true, due_at: true, responded_at: true } },
      interviews: { select: { id: true, kind: true, status: true, scheduled_at: true, submitted_at: true } },
      offers: { orderBy: { issued_at: "asc" }, select: { id: true, title: true, status: true, issued_at: true, responded_at: true, expires_at: true } },
      events: { orderBy: { created_at: "asc" }, select: { kind: true, to_status: true, created_at: true, actor_id: true } },
      platform_admin: { select: { user_id: true } },
    },
  });
}

/** Steps 1–11 from the application's own records and its audit trail. */
function recruitmentSteps(app, audits, nameOf) {
  const now = new Date();
  const lastAudit = (action) => [...audits].reverse().find((r) => r.action === action) || null;
  const steps = [];
  const u = app.candidate.user;
  const closed = ["REJECTED", "WITHDRAWN", "DECLINED"].includes(app.status);

  steps.push(u.email_verified_at
    ? step(1, "Marketplace email confirmed", STEP.DONE, { at: u.email_verified_at, by: "candidate" })
    : step(1, "Marketplace email confirmed", STEP.WAITING, { who: "Candidate", note: "The account's email is not confirmed now." }));

  steps.push(step(2, `Application submitted (${app.vacancy.title})`, STEP.DONE, { at: app.submitted_at, by: "candidate" }));

  const shortlisted = lastAudit("recruitment.shortlisted");
  const shortlistEvent = app.events.find((e) => e.kind === "shortlisted" || e.to_status === "SHORTLISTED");
  if (shortlisted || shortlistEvent) steps.push(step(3, "Shortlisted", STEP.DONE, { at: shortlisted?.created_at ?? shortlistEvent.created_at, by: nameOf(shortlisted) }));
  else if (app.status === "SUBMITTED") steps.push(step(3, "Shortlisted", STEP.WAITING, { who: "Recruitment team", note: "Waiting for review." }));
  else if (closed) steps.push(step(3, "Shortlisted", STEP.NOT_STARTED, { note: "Application closed before shortlisting." }));
  else steps.push(step(3, "Shortlisted", STEP.UNKNOWN, { note: "The application moved on, but no shortlisting record exists." }));

  const open = app.requests.filter((r) => !r.responded_at);
  if (!app.requests.length) steps.push(step(4, "Additional information requested and answered", STEP.NOT_STARTED, { note: "Optional: none requested." }));
  else if (open.length) {
    const due = open.map((r) => r.due_at).filter(Boolean).sort((a, b) => a - b)[0];
    steps.push(step(4, "Additional information requested and answered", STEP.WAITING, { at: open[0].created_at, who: "Candidate", note: `${open.length} of ${app.requests.length} request(s) unanswered${due ? `, due ${due.toISOString().slice(0, 10)}` : ""}.` }));
  } else {
    const last = app.requests.map((r) => r.responded_at).sort((a, b) => b - a)[0];
    steps.push(step(4, "Additional information requested and answered", STEP.DONE, { at: last, by: "candidate", note: `${app.requests.length} request(s) answered.` }));
  }

  const meetings = (kind) => app.interviews.filter((i) => i.kind === kind);
  const interviews = meetings("INTERVIEW");
  const doneInterview = interviews.filter((i) => i.status === "COMPLETED").sort((a, b) => b.scheduled_at - a.scheduled_at)[0];
  const nextInterview = interviews.filter((i) => i.status === "SCHEDULED").sort((a, b) => a.scheduled_at - b.scheduled_at)[0];
  const noResult = "Result not recorded (interviews have no outcome field).";
  if (doneInterview) steps.push(step(5, "Interview scheduled and completed", STEP.DONE, { at: doneInterview.scheduled_at, by: nameOf(lastAudit("recruitment.interview_completed")), note: noResult }));
  else if (nextInterview) steps.push(step(5, "Interview scheduled and completed", STEP.WAITING, { at: nextInterview.scheduled_at, who: "Recruitment team", note: `Scheduled for ${nextInterview.scheduled_at.toISOString().slice(0, 16).replace("T", " ")} UTC.` }));
  else steps.push(step(5, "Interview scheduled and completed", STEP.NOT_STARTED, { note: interviews.length ? `${interviews.length} interview(s) cancelled.` : null }));

  const assessments = meetings("ASSESSMENT");
  const submitted = assessments.filter((i) => i.submitted_at).sort((a, b) => b.submitted_at - a.submitted_at)[0];
  const pendingAssessment = assessments.find((i) => i.status === "SCHEDULED" && !i.submitted_at);
  if (submitted) steps.push(step(6, "Assessment submitted", STEP.DONE, { at: submitted.submitted_at, by: "candidate", note: "Score not recorded (assessments have no outcome field)." }));
  else if (pendingAssessment) steps.push(step(6, "Assessment submitted", STEP.WAITING, { at: pendingAssessment.scheduled_at, who: "Candidate" }));
  else if (assessments.some((i) => i.status === "COMPLETED")) steps.push(step(6, "Assessment submitted", STEP.UNKNOWN, { note: "Marked completed, but no submission is recorded." }));
  else steps.push(step(6, "Assessment submitted", STEP.NOT_STARTED, { note: assessments.length ? `${assessments.length} assessment(s) cancelled.` : null }));

  const verification = audits.filter((r) => r.action === "recruitment.verification_recorded");
  steps.push(app.identity_verified_at
    ? step(7, "Identity verified", STEP.DONE, { at: app.identity_verified_at, by: nameOf(verification.find((r) => Math.abs(r.created_at - app.identity_verified_at) < 5000) || verification.at(-1)) })
    : step(7, "Identity verified", STEP.NOT_STARTED));
  steps.push(app.references_checked_at
    ? step(8, "References checked", STEP.DONE, { at: app.references_checked_at, by: nameOf(verification.find((r) => Math.abs(r.created_at - app.references_checked_at) < 5000) || verification.at(-1)) })
    : step(8, "References checked", STEP.NOT_STARTED));

  const approved = lastAudit("recruitment.approved");
  const rejected = lastAudit("recruitment.rejected");
  const withdrawn = app.events.find((e) => e.kind === "withdrawn");
  if (rejected && app.status === "REJECTED") steps.push(step(9, "Owner decision", STEP.FAILED, { at: rejected.created_at, by: nameOf(rejected), note: `Rejected: ${rejected.reason || "no reason recorded"}` }));
  else if (app.status === "WITHDRAWN") steps.push(step(9, "Owner decision", STEP.FAILED, { at: withdrawn?.created_at ?? null, by: "candidate", note: "Withdrawn by the candidate." }));
  else if (approved) steps.push(step(9, "Owner decision", STEP.DONE, { at: approved.created_at, by: nameOf(approved), note: approved.reason ? `Approved: ${approved.reason}` : "Approved." }));
  else if (IN_REVIEW.includes(app.status)) steps.push(step(9, "Owner decision", STEP.WAITING, { who: "Platform owner", note: "Approve or reject after the checks above." }));
  else steps.push(step(9, "Owner decision", STEP.UNKNOWN, { note: "No approval record, although the application moved on." }));

  const offer = app.offers.at(-1);
  if (offer) steps.push(step(10, "Offer issued", STEP.DONE, { at: offer.issued_at, by: nameOf(lastAudit("recruitment.offer_issued")), note: offer.title }));
  else if (app.status === "APPROVED") steps.push(step(10, "Offer issued", STEP.WAITING, { who: "Platform owner" }));
  else steps.push(step(10, "Offer issued", STEP.NOT_STARTED));

  if (!offer) steps.push(step(11, "Offer accepted", STEP.NOT_STARTED));
  else if (offer.status === "ACCEPTED") steps.push(step(11, "Offer accepted", STEP.DONE, { at: offer.responded_at, by: "candidate" }));
  else if (offer.status === "DECLINED") steps.push(step(11, "Offer accepted", STEP.FAILED, { at: offer.responded_at, by: "candidate", note: "Declined by the candidate." }));
  else if (offer.status === "WITHDRAWN") steps.push(step(11, "Offer accepted", STEP.FAILED, { at: offer.responded_at, note: "Offer withdrawn." }));
  else if (offer.expires_at && offer.expires_at <= now) steps.push(step(11, "Offer accepted", STEP.FAILED, { note: `Expired ${offer.expires_at.toISOString().slice(0, 10)} without an answer.` }));
  else steps.push(step(11, "Offer accepted", STEP.WAITING, { who: "Candidate", note: offer.expires_at ? `Answer by ${offer.expires_at.toISOString().slice(0, 10)}.` : null }));
  return steps;
}

/** Steps 12–17 from the platform account, its invitation and its audit trail. */
async function onboardingSteps(adminUserId, { offerAccepted }) {
  if (!adminUserId) {
    const s12 = offerAccepted ? step(12, "Platform account created", STEP.WAITING, { who: "Platform owner", note: "Start onboarding (admin:appoint --application <id>)." }) : step(12, "Platform account created", STEP.NOT_STARTED);
    return { admin: null, steps: [s12, ...["Invitation email accepted by Brevo", "Invitation accepted, password set", "Two-factor set up", "Recovery codes confirmed", "Activated by the owner"].map((name, i) => step(13 + i, name, STEP.NOT_STARTED))] };
  }
  const a = await prisma.platformAdmin.findUnique({
    where: { user_id: adminUserId },
    select: {
      status: true, created_at: true, invitation_accepted_at: true, recovery_codes_acknowledged_at: true, activated_at: true, appointment_source: true,
      appointed_by: { select: { name: true } }, activated_by: { select: { name: true } },
      user: { select: { id: true, user_ref: true, name: true, email: true, totp_enabled_at: true } },
    },
  });
  const [inv] = await prisma.platformInvitation.findMany({ where: { admin_user_id: adminUserId }, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: 1 });
  const audits = await prisma.auditLog.findMany({ where: { target_type: "User", target_id: String(adminUserId), action: { in: ["admin.appointed", "admin.activated", "platform.admin.revoked"] } }, orderBy: { id: "asc" } });
  const nameOf = await actorNames(audits);
  const revoked = a.status === "REVOKED";
  const steps = [step(12, "Platform account created", STEP.DONE, { at: a.created_at, by: a.appointed_by?.name ?? nameOf(audits.find((r) => r.action === "admin.appointed")), note: `${a.appointment_source.toLowerCase()} appointment` })];

  if (!inv) steps.push(step(13, "Invitation email accepted by Brevo", STEP.UNKNOWN, { note: "No invitation record." }));
  else if (inv.email_status === "ACCEPTED_BY_PROVIDER") steps.push(step(13, "Invitation email accepted by Brevo", STEP.DONE, { at: inv.email_accepted_at ?? inv.email_last_attempt_at, note: "Brevo's API accepted the message; inbox delivery is not confirmed." }));
  else if (inv.email_status === "FAILED") steps.push(step(13, "Invitation email accepted by Brevo", STEP.FAILED, { at: inv.email_last_attempt_at, note: `Sending failed (${inv.email_error_code || "no error code"}). Resend: admin:invitation:resend.` }));
  else if (inv.email_status === "NOT_SENT") steps.push(step(13, "Invitation email accepted by Brevo", STEP.FAILED, { at: inv.created_at, note: "Not sent: the server was in development console mode (no Brevo)." }));
  else steps.push(step(13, "Invitation email accepted by Brevo", STEP.UNKNOWN, { at: inv.email_last_attempt_at, note: `Email status ${inv.email_status}.` }));

  const expired = inv && !inv.accepted_at && inv.expires_at <= new Date();
  if (a.invitation_accepted_at) steps.push(step(14, "Invitation accepted, password set", STEP.DONE, { at: a.invitation_accepted_at, by: "new administrator" }));
  else if (revoked) steps.push(step(14, "Invitation accepted, password set", STEP.FAILED, { note: "Appointment revoked." }));
  else if (expired) steps.push(step(14, "Invitation accepted, password set", STEP.FAILED, { note: `Invitation expired ${inv.expires_at.toISOString().slice(0, 16).replace("T", " ")} UTC. Resend: admin:invitation:resend.` }));
  else steps.push(step(14, "Invitation accepted, password set", inv ? STEP.WAITING : STEP.UNKNOWN, { who: "New administrator", note: inv ? `Link valid until ${inv.expires_at.toISOString().slice(0, 16).replace("T", " ")} UTC.` : null }));

  const after = (done, prev, name, n, who) => {
    if (done) return step(n, name, STEP.DONE, { at: done, by: "new administrator" });
    if (revoked) return step(n, name, STEP.FAILED, { note: "Appointment revoked." });
    return step(n, name, prev ? STEP.WAITING : STEP.NOT_STARTED, { who });
  };
  steps.push(after(a.user.totp_enabled_at, a.invitation_accepted_at, "Two-factor set up", 15, "New administrator"));
  steps.push(after(a.recovery_codes_acknowledged_at, a.user.totp_enabled_at, "Recovery codes confirmed", 16, "New administrator"));

  if (a.activated_at) steps.push(step(17, "Activated by the owner", STEP.DONE, { at: a.activated_at, by: a.activated_by?.name ?? nameOf(audits.find((r) => r.action === "admin.activated")), note: `Current status: ${a.status}` }));
  else if (revoked) {
    const r = audits.find((x) => x.action === "platform.admin.revoked");
    steps.push(step(17, "Activated by the owner", STEP.FAILED, { at: r?.created_at ?? null, by: nameOf(r), note: `Revoked${r?.reason ? `: ${r.reason}` : ""}.` }));
  } else steps.push(step(17, "Activated by the owner", a.recovery_codes_acknowledged_at ? STEP.WAITING : STEP.NOT_STARTED, { who: "Platform owner", note: a.recovery_codes_acknowledged_at ? "Ready: admin:activate --id " + a.user.id : null }));

  return { admin: { id: a.user.id, userRef: a.user.user_ref, name: a.user.name, email: a.user.email, status: a.status, source: a.appointment_source }, steps };
}

function nextAction(steps, finalStatus) {
  if (finalStatus === "ACTIVE") return "Complete: the administrator is active.";
  const failed = steps.find((s) => s.status === STEP.FAILED);
  // The next action is the first waiting step after the furthest completed one; earlier open
  // steps (e.g. an interview never marked completed) are mentioned, not chosen.
  const furthest = Math.max(0, ...steps.filter((s) => s.status === STEP.DONE).map((s) => s.step));
  const waitingAll = steps.filter((s) => s.status === STEP.WAITING);
  const waiting = waitingAll.find((s) => s.step > furthest) || waitingAll[0];
  const older = waitingAll.filter((s) => s !== waiting).map((s) => s.step);
  if (waiting) return `${waiting.waitingOn || "Someone"} must complete step ${waiting.step}: ${waiting.name}.${older.length ? ` Still open: step ${older.join(", ")}.` : ""}${failed ? ` (Step ${failed.step} failed: ${failed.note || failed.name}.)` : ""}`;
  if (failed) return `Stopped at step ${failed.step} (${failed.name}): ${failed.note || "failed"}.`;
  const unknown = steps.find((s) => s.status === STEP.UNKNOWN);
  if (unknown) return `Check step ${unknown.step} (${unknown.name}): the records don't show its result.`;
  return "No action pending.";
}

/** Read-only. `applicationId` (recruitment) or `adminId` (any appointment). */
export async function journey(actor, { applicationId = null, adminId = null } = {}) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  let app = null;
  let adminUserId = null;
  if (applicationId) {
    app = await loadApplication(parseId(applicationId, "Application"));
    if (!app) throw new AppError("Application not found.", 404, "NOT_FOUND");
    adminUserId = app.platform_admin?.user_id ?? null;
  } else if (adminId) {
    const id = parseId(adminId, "Administrator");
    const a = await prisma.platformAdmin.findUnique({ where: { user_id: id }, select: { user_id: true, application_id: true } });
    if (!a) throw new AppError("Administrator not found.", 404, "NOT_FOUND");
    adminUserId = a.user_id;
    if (a.application_id) app = await loadApplication(a.application_id);
  } else {
    throw new AppError("Give --application <id> or --id <administrator id>.", 400, "VALIDATION");
  }

  let steps;
  if (app) {
    const audits = await prisma.auditLog.findMany({ where: { target_type: "Application", target_id: String(app.id) }, orderBy: { id: "asc" }, select: { action: true, actor_id: true, actor_label: true, actor_role: true, reason: true, created_at: true } });
    steps = recruitmentSteps(app, audits, await actorNames(audits));
  } else {
    steps = Array.from({ length: 11 }, (_, i) => step(i + 1, ["Marketplace email confirmed", "Application submitted", "Shortlisted", "Additional information requested and answered", "Interview scheduled and completed", "Assessment submitted", "Identity verified", "References checked", "Owner decision", "Offer issued", "Offer accepted"][i], STEP.NA, { note: i === 0 ? "Direct appointment: no recruitment stage." : null }));
  }
  const offerAccepted = app?.offers.at(-1)?.status === "ACCEPTED";
  const onboarding = await onboardingSteps(adminUserId, { offerAccepted });
  steps.push(...onboarding.steps);
  return {
    application: app ? { id: app.id, status: app.status, vacancy: app.vacancy.title, submittedAt: app.submitted_at } : null,
    candidate: app ? { id: app.candidate.user.id, userRef: app.candidate.user.user_ref, name: app.candidate.user.name, email: app.candidate.user.email } : null,
    administrator: onboarding.admin,
    steps,
    nextAction: nextAction(steps, onboarding.admin?.status),
  };
}

// ── Recruitment pipeline ──
export const PIPELINE_STAGES = {
  review: ["SUBMITTED", "SHORTLISTED", "INFO_REQUESTED"],
  interview: ["INTERVIEW", "ASSESSMENT"],
  decision: ["APPROVED"],
  offer: ["OFFERED", "ACCEPTED"],
  onboarding: ["ONBOARDING"],
  appointed: ["APPOINTED"],
  closed: ["REJECTED", "WITHDRAWN", "DECLINED"],
};

function dateArg(raw, name) {
  if (raw === undefined || raw === null || raw === true) return null;
  const d = new Date(String(raw));
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(raw)) || Number.isNaN(d.getTime())) throw new AppError(`--${name} must be a date like 2026-12-01.`, 400, "VALIDATION");
  return d;
}

export async function pipeline(actor, query = {}) {
  authorize(actor, { permission: "recruitment.view" });
  const where = {};
  if (query.vacancyId !== undefined && query.vacancyId !== true) where.vacancy_id = Number(parseId(query.vacancyId, "Vacancy"));
  const statuses = new Set();
  if (query.status && query.status !== true) {
    const s = String(query.status).toUpperCase();
    if (!Object.values(PIPELINE_STAGES).flat().includes(s)) throw new AppError(`Unknown status "${query.status}". Use one of: ${Object.values(PIPELINE_STAGES).flat().join(", ")}.`, 400, "VALIDATION");
    statuses.add(s);
  }
  if (query.stage && query.stage !== true) {
    const list = PIPELINE_STAGES[String(query.stage).toLowerCase()];
    if (!list) throw new AppError(`Unknown stage "${query.stage}". Use one of: ${Object.keys(PIPELINE_STAGES).join(", ")}.`, 400, "VALIDATION");
    if (statuses.size) {
      for (const s of [...statuses]) if (!list.includes(s)) statuses.delete(s);
      if (!statuses.size) statuses.add("__none__");
    } else list.forEach((s) => statuses.add(s));
  }
  if (statuses.size) where.status = { in: [...statuses].filter((s) => s !== "__none__") };
  const from = dateArg(query.from, "from");
  const to = dateArg(query.to, "to");
  if (from || to) where.submitted_at = { ...(from && { gte: from }), ...(to && { lt: new Date(to.getTime() + 86400000) }) };

  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 25));
  const page = Math.max(1, Number(query.page) || 1);
  const [rows, total] = await Promise.all([
    prisma.application.findMany({ where, orderBy: { id: "desc" }, take: pageSize, skip: (page - 1) * pageSize, select: { id: true } }),
    prisma.application.count({ where }),
  ]);
  const items = [];
  for (const r of rows) {
    const j = await journey(actor, { applicationId: String(r.id) });
    const s = (n) => j.steps[n - 1];
    const onboardingDone = j.steps.slice(11, 16).filter((x) => x.status === STEP.DONE).length;
    items.push({
      applicationId: j.application.id,
      applicationStatus: j.application.status,
      userRef: j.candidate.userRef,
      name: j.candidate.name,
      email: j.candidate.email,
      vacancy: j.application.vacancy,
      submittedAt: j.application.submittedAt,
      shortlisted: s(3),
      interview: s(5),
      assessment: s(6),
      identity: s(7),
      references: s(8),
      decision: s(9),
      offer: s(11).status === STEP.NOT_STARTED ? s(10) : s(11),
      onboarding: { done: onboardingDone, of: 5, started: s(12).status === STEP.DONE },
      adminStatus: j.administrator?.status ?? null,
      nextAction: j.nextAction,
    });
  }
  return { items, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}
