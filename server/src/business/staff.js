// Business staff: the business owner invites employees and gives them business-only
// permissions. An employee is an ordinary IsokoHub account (customer or vendor) that accepted an
// invitation sent to its own email address. Staff never get platform permissions; the business
// owner keeps final authority over their business (subject to IsokoHub's platform governance:
// a suspended or unapproved business stays hidden whatever its staff do).
import crypto from "node:crypto";
import prisma from "../utils/prisma.js";
import * as audit from "../platform/audit.js";
import * as email from "../services/email/emailService.js";
import { AppError } from "../utils/errors.js";
import { cleanEmail } from "../utils/validation.js";
import { cleanText, parseId, NOT_FOUND, CONFLICT } from "../platform/actors.js";
import { cleanBusinessPermissions, BUSINESS_PERMISSIONS } from "./permissions.js";

const INVITE_DAYS = 7;
const tokenHash = (t) => crypto.createHash("sha256").update(String(t || "")).digest("hex");

function perms(list) {
  try {
    const p = cleanBusinessPermissions(list);
    if (!p.length) throw new AppError("Give the employee at least one permission.", 400, "VALIDATION");
    return p;
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(e.message, 400, "VALIDATION");
  }
}

const actorOf = (req) => ({ id: req.user.id, role: req.user.role, label: null });

const shape = (m) => ({ id: m.id, email: m.email, name: m.user?.name ?? null, title: m.title, status: m.status, permissions: m.permissions, invitedAt: m.created_at, acceptedAt: m.accepted_at, expiresAt: m.status === "INVITED" ? m.expires_at : null, suspendedAt: m.suspended_at, removedAt: m.removed_at });

export async function list(vendor) {
  const rows = await prisma.businessMember.findMany({ where: { vendor_id: vendor.id }, orderBy: { id: "asc" }, include: { user: { select: { name: true } } } });
  return { staff: rows.map(shape), permissions: BUSINESS_PERMISSIONS };
}

export async function invite(vendor, req, input = {}, { revealToken = false } = {}) {
  const to = cleanEmail(input.email);
  const permissions = perms(input.permissions);
  const title = cleanText(input.title, { field: "Job title", max: 80, optional: true });
  const owner = await prisma.user.findUnique({ where: { id: vendor.user_id }, select: { email: true } });
  if (owner.email === to) throw CONFLICT("You already own this business.");
  const target = await prisma.user.findUnique({ where: { email: to }, select: { role: true } });
  if (target && ["PLATFORM_OWNER", "PLATFORM_ADMIN"].includes(target.role)) throw CONFLICT("Platform accounts can't be business staff. Ask the person to use their own customer account.");
  if (target?.role === "CANDIDATE") throw CONFLICT("Candidate accounts are restricted to careers and can't be business staff.");
  const live = await prisma.businessMember.findFirst({ where: { vendor_id: vendor.id, email: to, status: { in: ["INVITED", "ACTIVE", "SUSPENDED"] } } });
  if (live) throw CONFLICT(`That person is already ${live.status.toLowerCase()} on your team.`);
  const token = crypto.randomBytes(24).toString("base64url");
  const m = await prisma.$transaction(async (tx) => {
    const m = await tx.businessMember.create({ data: { vendor_id: vendor.id, email: to, title, permissions, token_hash: tokenHash(token), expires_at: new Date(Date.now() + INVITE_DAYS * 864e5) } });
    await audit.record({ actor: actorOf(req), action: "business.staff.invited", target: { type: "Vendor", id: vendor.id }, details: { member_id: m.id, email: to, permissions }, req }, tx);
    return m;
  });
  const delivery = await email.sendNotice({ email: to, name: "" }, {
    kind: "staff-invitation",
    subject: `${vendor.shop_name} invited you to their team on IsokoHub`,
    heading: `Join ${vendor.shop_name} on IsokoHub`,
    lines: [`${vendor.shop_name} invited you to help run their shop${title ? ` as ${title}` : ""}.`, "Sign in (or create an account) with this email address, then accept the invitation.", `The invitation expires in ${INVITE_DAYS} days.`],
    link: email.appUrl(`/business/invitation?token=${encodeURIComponent(token)}`),
    linkLabel: "Accept the invitation",
  });
  const out = { member: shape(m), deliveredVia: delivery?.via ?? null };
  if (revealToken) Object.defineProperty(out, "token", { value: token, enumerable: false });
  return out;
}

async function change(vendor, req, rawId, { from, data, action, extra = {} }) {
  const id = parseId(rawId, "Team member");
  const m = await prisma.$transaction(async (tx) => {
    const m = await tx.businessMember.findFirst({ where: { id, vendor_id: vendor.id } });
    if (!m) throw NOT_FOUND("Team member");
    if (!from.includes(m.status)) throw CONFLICT(`This team member is ${m.status.toLowerCase()}; that doesn't apply.`);
    const { count } = await tx.businessMember.updateMany({ where: { id, status: m.status }, data: data(m) });
    if (count !== 1) throw CONFLICT("This team member changed meanwhile. Reload and try again.");
    await audit.record({ actor: actorOf(req), action, target: { type: "Vendor", id: vendor.id }, details: { member_id: id, email: m.email, before: { status: m.status, permissions: m.permissions }, ...extra }, req }, tx);
    return tx.businessMember.findUnique({ where: { id }, include: { user: { select: { name: true } } } });
  });
  return { member: shape(m) };
}

export const updatePermissions = (vendor, req, id, input = {}) => {
  const p = perms(input.permissions);
  return change(vendor, req, id, { from: ["INVITED", "ACTIVE", "SUSPENDED"], data: () => ({ permissions: p }), action: "business.staff.permissions_changed", extra: { after: { permissions: p } } });
};
export const suspend = (vendor, req, id) => change(vendor, req, id, { from: ["ACTIVE"], data: () => ({ status: "SUSPENDED", suspended_at: new Date() }), action: "business.staff.suspended" });
export const reinstate = (vendor, req, id) => change(vendor, req, id, { from: ["SUSPENDED"], data: () => ({ status: "ACTIVE", suspended_at: null }), action: "business.staff.reinstated" });
/** Removal keeps the record (history); revoking an invitation is the same for INVITED. */
export const remove = (vendor, req, id) => change(vendor, req, id, { from: ["INVITED", "ACTIVE", "SUSPENDED"], data: () => ({ status: "REMOVED", removed_at: new Date(), token_hash: null }), action: "business.staff.removed" });

/** The signed-in person accepts an invitation sent to THEIR email address. */
export async function accept(req, token) {
  const u = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, email: true, role: true, email_verified_at: true } });
  if (!["CUSTOMER", "VENDOR"].includes(u.role)) throw new AppError("Use a customer or vendor account.", 403, "FORBIDDEN");
  if (!u.email_verified_at) throw new AppError("Confirm your email address first.", 403, "EMAIL_NOT_VERIFIED");
  const m = await prisma.$transaction(async (tx) => {
    const m = await tx.businessMember.findUnique({ where: { token_hash: tokenHash(token) } });
    if (!m || m.status !== "INVITED" || !m.expires_at || m.expires_at <= new Date()) throw new AppError("This invitation isn't valid any more. Ask the business owner for a new one.", 400, "INVITATION_INVALID");
    if (m.email !== u.email) throw new AppError("This invitation was sent to a different email address. Sign in with that address.", 403, "INVITATION_OTHER_EMAIL");
    const v = await tx.vendor.findUnique({ where: { id: m.vendor_id }, select: { user_id: true } });
    if (v.user_id === u.id) throw CONFLICT("You own this business.");
    const { count } = await tx.businessMember.updateMany({ where: { id: m.id, status: "INVITED" }, data: { status: "ACTIVE", user_id: u.id, accepted_at: new Date(), token_hash: null } });
    if (count !== 1) throw new AppError("This invitation isn't valid any more.", 400, "INVITATION_INVALID");
    await audit.record({ actor: { id: u.id, role: u.role, label: null }, action: "business.staff.joined", target: { type: "Vendor", id: m.vendor_id }, details: { member_id: m.id }, req }, tx);
    return m;
  });
  return { message: "You joined the team.", businessId: m.vendor_id };
}

/** Businesses the signed-in person works for (as staff). */
export async function myBusinesses(req) {
  const rows = await prisma.businessMember.findMany({ where: { user_id: req.user.id, status: { in: ["ACTIVE", "SUSPENDED"] } }, include: { vendor: { select: { id: true, shop_name: true, approval_status: true, suspended_at: true } } } });
  return { businesses: rows.map((m) => ({ memberId: m.id, businessId: m.vendor.id, shopName: m.vendor.shop_name, status: m.status, title: m.title, permissions: m.permissions })) };
}
