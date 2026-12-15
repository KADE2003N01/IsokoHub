import crypto from "node:crypto";
import prisma from "../utils/prisma.js";
import * as audit from "./audit.js";
import * as email from "../services/email/emailService.js";
import { AppError } from "../utils/errors.js";
import { authorize, auditActor, auditDetails, parseId, parseReason, NOT_FOUND, CONFLICT } from "./actors.js";
import { cleanBusinessPermissions, BUSINESS_PERMISSIONS } from "../business/permissions.js";
import { routineReason } from "./reasons.js";

const hash = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");
const scope = (actor, kind = "read") => authorize(actor, { ownerOnly: true, kind });
const shape = (m) => ({
  id: m.id, businessId: m.vendor_id, email: m.email, name: m.user?.name ?? null,
  title: m.title, status: m.status, permissions: m.permissions, invitedAt: m.created_at,
  acceptedAt: m.accepted_at, expiresAt: m.status === "INVITED" ? m.expires_at : null,
  suspendedAt: m.suspended_at, removedAt: m.removed_at,
});

export async function list(actor, rawVendorId) {
  scope(actor);
  const vendorId = parseId(rawVendorId, "Business");
  if (!(await prisma.vendor.findUnique({ where: { id: vendorId }, select: { id: true } }))) throw NOT_FOUND("Business");
  const rows = await prisma.businessMember.findMany({ where: { vendor_id: vendorId }, orderBy: { id: "asc" }, include: { user: { select: { name: true } } } });
  return { staff: rows.map(shape), permissions: BUSINESS_PERMISSIONS };
}

export async function get(actor, rawVendorId, rawId) {
  scope(actor);
  const vendorId = parseId(rawVendorId, "Business");
  const id = parseId(rawId, "Team member");
  const member = await prisma.businessMember.findFirst({ where: { id, vendor_id: vendorId }, include: { user: { select: { name: true } } } });
  if (!member) throw NOT_FOUND("Team member");
  return { member: shape(member), permissions: BUSINESS_PERMISSIONS };
}

export async function invite(actor, rawVendorId, input = {}, rawReason) {
  scope(actor, "grant");
  const vendorId = parseId(rawVendorId, "Business");
  const reason = await routineReason(rawReason);
  const emailAddress = String(input.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddress)) throw new AppError("Give a valid staff email address.", 400, "VALIDATION");
  let permissions;
  try { permissions = cleanBusinessPermissions(input.permissions); } catch (e) { throw new AppError(e.message, 400, "VALIDATION"); }
  if (!permissions.length) throw new AppError("Give the staff member at least one business permission.", 400, "VALIDATION");
  const title = typeof input.title === "string" ? input.title.trim().slice(0, 80) || null : null;
  const [business, user] = await Promise.all([
    prisma.vendor.findUnique({ where: { id: vendorId }, select: { id: true, user_id: true, shop_name: true } }),
    prisma.user.findUnique({ where: { email: emailAddress }, select: { id: true, role: true } }),
  ]);
  if (!business) throw NOT_FOUND("Business");
  if (user && ["PLATFORM_OWNER", "PLATFORM_ADMIN"].includes(user.role)) throw CONFLICT("Platform accounts cannot become business staff.");
  if (user?.id === business.user_id) throw CONFLICT("The business owner cannot be invited as staff.");
  const token = crypto.randomBytes(24).toString("base64url");
  const member = await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw`SELECT id FROM "Vendor" WHERE id = ${vendorId} FOR UPDATE`;
    if (!locked) throw NOT_FOUND("Business");
    const live = await tx.businessMember.findFirst({ where: { vendor_id: vendorId, email: emailAddress, status: { in: ["INVITED", "ACTIVE", "SUSPENDED"] } } });
    if (live) throw CONFLICT(`This person already has a ${live.status.toLowerCase()} membership in that business.`);
    const created = await tx.businessMember.create({
      data: { vendor_id: vendorId, email: emailAddress, title, permissions, token_hash: hash(token), expires_at: new Date(Date.now() + 7 * 864e5) },
      include: { user: { select: { name: true } } },
    });
    await audit.record({
      actor: auditActor(actor), action: "business.staff.invited", target: { type: "Vendor", id: vendorId }, reason,
      details: auditDetails(actor, { member_id: created.id, email: emailAddress, permissions }), 
    }, tx);
    return created;
  });
  const delivery = await email.sendNotice({ email: emailAddress, name: "" }, {
    kind: "staff-invitation", subject: `${business.shop_name} invited you to their team on IsokoHub`,
    heading: `Join ${business.shop_name} on IsokoHub`,
    lines: ["A business owner invited you to help run their shop.", "Sign in (or create an account) with this email address to accept. The invitation expires in 7 days."],
    link: email.appUrl(`/business/invitation?token=${encodeURIComponent(token)}`), linkLabel: "Accept the invitation",
  });
  return { member: shape(member), deliveredVia: delivery?.via ?? null };
}

async function change(actor, rawVendorId, rawId, rawReason, operation) {
  scope(actor, operation.kind);
  const vendorId = parseId(rawVendorId, "Business");
  const id = parseId(rawId, "Team member");
  const reason = parseReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const [m] = await tx.$queryRaw`
      SELECT id, vendor_id, email, status::text AS status, permissions
      FROM "BusinessMember" WHERE id = ${id} AND vendor_id = ${vendorId} FOR UPDATE`;
    if (!m) throw NOT_FOUND("Team member in this business");
    if (!operation.from.includes(m.status)) throw CONFLICT(`This team member is ${m.status.toLowerCase()}; that action doesn't apply.`);
    const data = operation.data(m);
    const { count } = await tx.businessMember.updateMany({ where: { id, vendor_id: vendorId, status: m.status }, data });
    if (count !== 1) throw CONFLICT("This membership changed meanwhile. Reload and try again.");
    await audit.record({
      actor: auditActor(actor), action: operation.action, target: { type: "Vendor", id: vendorId }, reason,
      details: auditDetails(actor, { member_id: id, email: m.email, before: { status: m.status, permissions: m.permissions }, after: data }),
    }, tx);
  });
  return get(actor, vendorId, id);
}

export async function updatePermissions(actor, vendorId, id, permissions, reason) {
  let clean;
  try { clean = cleanBusinessPermissions(permissions); } catch (e) { throw new AppError(e.message, 400, "VALIDATION"); }
  if (!clean.length) throw new AppError("Give at least one business permission.", 400, "VALIDATION");
  return change(actor, vendorId, id, reason, { kind: "grant", from: ["INVITED", "ACTIVE", "SUSPENDED"], data: () => ({ permissions: clean }), action: "business.staff.permissions_changed" });
}

export const suspend = (a, v, id, reason) => change(a, v, id, reason, { kind: "remove", from: ["ACTIVE"], data: () => ({ status: "SUSPENDED", suspended_at: new Date() }), action: "business.staff.suspended" });
export const reinstate = (a, v, id, reason) => change(a, v, id, reason, { kind: "grant", from: ["SUSPENDED"], data: () => ({ status: "ACTIVE", suspended_at: null }), action: "business.staff.reinstated" });
export const remove = (a, v, id, reason) => change(a, v, id, reason, { kind: "remove", from: ["INVITED", "ACTIVE", "SUSPENDED"], data: () => ({ status: "REMOVED", removed_at: new Date(), token_hash: null }), action: "business.staff.removed" });

export async function endSessions(actor, rawVendorId, rawId, rawReason) {
  scope(actor, "remove");
  const vendorId = parseId(rawVendorId, "Business");
  const id = parseId(rawId, "Team member");
  const reason = await routineReason(rawReason);
  await prisma.$transaction(async (tx) => {
    const member = await tx.businessMember.findFirst({ where: { id, vendor_id: vendorId, status: "ACTIVE", user_id: { not: null } }, select: { id: true, user_id: true, email: true } });
    if (!member) throw NOT_FOUND("Active team member in this business");
    await tx.user.update({ where: { id: member.user_id }, data: { token_version: { increment: 1 } } });
    await audit.record({
      actor: auditActor(actor), action: "business.staff.sessions_ended", target: { type: "Vendor", id: vendorId }, reason,
      details: auditDetails(actor, { member_id: id, email: member.email }),
    }, tx);
  });
  return { message: "Every session of this staff account has ended." };
}
