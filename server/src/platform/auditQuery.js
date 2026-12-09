// Reading the audit log (Admin Portal "Security & audit" and the terminal).
//
//   Owner / terminal: everything.
//   Admin with audit.view: marketplace actions only (customers, businesses, reviews, support,
//   categories), and never anything the owner did, and never platform sign-in/security,
//   administrator or recruitment records. Those stay owner-only ("audit.admin_activity").
import prisma from "../utils/prisma.js";
import { authorize, paging, pageResult } from "./actors.js";

export const ADMIN_VISIBLE_PREFIXES = ["customer.", "business.", "vendor.", "review.", "support.", "category."];

export const CATEGORIES = {
  security: { label: "Sign-in and security", prefixes: ["platform.login", "platform.2fa", "platform.codes", "platform.recovery", "platform.step_up", "platform.logout", "platform.enrollment_pin", "platform.password", "platform.shop_login", "platform.google_login", "platform.webauthn"] },
  owner: { label: "Owner", prefixes: ["owner.", "platform.owner"] },
  admins: { label: "Administrators", prefixes: ["admin.", "platform.admin"] },
  accounts: { label: "Customer and vendor accounts", prefixes: ["customer.", "vendor."] },
  businesses: { label: "Businesses", prefixes: ["business."] },
  recruitment: { label: "Recruitment", prefixes: ["recruitment."] },
  support: { label: "Support and moderation", prefixes: ["support.", "review.", "category."] },
  settings: { label: "Settings", prefixes: ["settings."] },
};

function adminScope() {
  return {
    AND: [{ OR: ADMIN_VISIBLE_PREFIXES.map((p) => ({ action: { startsWith: p } })) }, { NOT: { actor_role: "PLATFORM_OWNER" } }],
  };
}

function whereFor(actor, query = {}) {
  const AND = [];
  const ownerView = actor.kind === "terminal" || actor.isOwner;
  if (!ownerView) AND.push(adminScope());
  const cat = CATEGORIES[query.category];
  if (cat) AND.push({ OR: cat.prefixes.map((p) => ({ action: { startsWith: p } })) });
  if (query.action) AND.push({ action: { startsWith: String(query.action) } });
  if (query.actorRole) AND.push({ actor_role: String(query.actorRole) });
  if (query.targetType) AND.push({ target_type: String(query.targetType) });
  if (query.targetId) AND.push({ target_id: String(query.targetId) });
  const date = (v) => (v && !Number.isNaN(new Date(String(v)).getTime()) ? new Date(String(v)) : null);
  if (date(query.from)) AND.push({ created_at: { gte: date(query.from) } });
  if (date(query.to)) AND.push({ created_at: { lte: date(query.to) } });
  if (query.q) {
    const s = String(query.q);
    AND.push({ OR: [{ action: { contains: s, mode: "insensitive" } }, { actor_label: { contains: s, mode: "insensitive" } }, { reason: { contains: s, mode: "insensitive" } }, { target_id: s }] });
  }
  return AND.length ? { AND } : {};
}

const shape = (r) => ({
  id: r.id,
  at: r.created_at,
  action: r.action,
  actorRole: r.actor_role,
  actorId: r.actor_id,
  actorLabel: r.actor_label,
  targetType: r.target_type,
  targetId: r.target_id,
  reason: r.reason,
  details: r.details,
  ip: r.ip,
});

export async function list(actor, query = {}) {
  authorize(actor, { permission: "audit.view" });
  const p = paging(query, { max: 200, def: 50 });
  const where = whereFor(actor, query);
  const [rows, total] = await Promise.all([prisma.auditLog.findMany({ where, orderBy: { id: "desc" }, take: p.take, skip: p.skip }), prisma.auditLog.count({ where })]);
  return { ...pageResult(rows.map(shape), total, p), categories: Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, v.label])), ownerView: actor.kind === "terminal" || !!actor.isOwner };
}

/** History of one record (e.g. a customer). Same visibility rules. */
export async function auditFor(actor, { targetType, targetId, query = {} }) {
  return list(actor, { ...query, targetType, targetId: String(targetId) });
}

/** Counts for the security overview (owner / terminal). */
export async function securitySummary(actor) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  const since = new Date(Date.now() - 7 * 864e5);
  const count = (where) => prisma.auditLog.count({ where: { created_at: { gte: since }, ...where } });
  const [failedLogins, lockouts, refusedShop, recoveries, adminChanges, twoFactorResets] = await Promise.all([
    count({ action: "platform.login.failed" }),
    count({ action: "platform.codes.locked" }),
    count({ action: { in: ["platform.shop_login.refused", "platform.google_login.refused"] } }),
    count({ action: { in: ["platform.owner.recovered", "owner.recovered"] } }),
    count({ OR: [{ action: { startsWith: "admin." } }, { action: { startsWith: "platform.admin." } }] }),
    count({ action: { in: ["platform.admin.2fa_reset"] } }),
  ]);
  return { windowDays: 7, failedLogins, lockouts, refusedShopLogins: refusedShop, ownerRecoveries: recoveries, adminChanges, twoFactorResets };
}
