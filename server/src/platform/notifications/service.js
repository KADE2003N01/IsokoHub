// Admin attention queue. Items are derived from unresolved platform records, so they disappear
// as soon as the related work is completed; no parallel notification state can go stale.
import prisma from "../../utils/prisma.js";
import { can } from "../actors.js";

export async function list(actor) {
  const [vendors, applications, cases] = await Promise.all([
    can(actor, { permission: "businesses.view" }) && can(actor, { permission: "businesses.review" })
      ? prisma.vendor.findMany({ where: { approval_status: "PENDING" }, orderBy: [{ submitted_at: "asc" }, { id: "asc" }], take: 20, select: { id: true, shop_name: true, submitted_at: true, created_at: true, user: { select: { name: true } } } })
      : [],
    can(actor, { permission: "recruitment.view" }) && can(actor, { permission: "recruitment.assist" })
      ? prisma.application.findMany({ where: { status: "SUBMITTED", candidate: { user: { suspended_at: null } } }, orderBy: [{ submitted_at: "asc" }, { id: "asc" }], take: 20, select: { id: true, submitted_at: true, vacancy: { select: { title: true } }, candidate: { select: { user: { select: { name: true, suspended_reason: true } } } } } })
      : [],
    can(actor, { permission: "support.view" }) && can(actor, { permission: "support.manage" })
      ? prisma.supportCase.findMany({ where: { status: { in: ["OPEN", "IN_PROGRESS", "ESCALATED"] } }, orderBy: [{ priority: "desc" }, { updated_at: "asc" }], take: 20, select: { id: true, reference: true, subject: true, status: true, priority: true, updated_at: true } })
      : [],
  ]);

  const items = [
    ...vendors.map((v) => ({ id: `vendor:${v.id}`, kind: "VENDOR_REVIEW", title: `Review ${v.shop_name}`, detail: `Application from ${v.user.name}`, at: v.submitted_at ?? v.created_at, to: `/businesses/${v.id}` })),
    ...applications.filter((a) => a.candidate.user.suspended_reason !== "Account deleted").map((a) => ({ id: `application:${a.id}`, kind: "CANDIDATE_REVIEW", title: `Review ${a.candidate.user.name}'s application`, detail: a.vacancy.title, at: a.submitted_at, to: `/recruitment?application=${a.id}` })),
    ...cases.map((c) => ({ id: `case:${c.id}`, kind: "SUPPORT_CASE", title: `${c.reference} · ${c.subject}`, detail: `${c.priority.toLowerCase()} · ${c.status.toLowerCase().replaceAll("_", " ")}`, at: c.updated_at, to: `/support?case=${c.id}` })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, 50);

  return { items, total: items.length, refreshedAt: new Date().toISOString() };
}
