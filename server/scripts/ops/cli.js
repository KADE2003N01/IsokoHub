// IsokoHub terminal management: one command structure for customers, businesses, platform
// administrators and the platform owner. The commands call the SAME service modules as the
// Admin Portal API (src/platform/**), so authorization, conditional updates and audit records
// are identical; the terminal only adds its own safety steps:
//
//   1. print the database target (host / database / schema; never credentials)
//   2. preflight: every migration applied, audit protections on (+ keys when needed)
//   3. read-only commands: run on a connection where PostgreSQL itself refuses writes
//      (default_transaction_read_only=on), verified before running
//   4. write commands: interactive terminal required (refused BEFORE any prompt otherwise),
//      the target shown, typed confirmation, operator name, mandatory reason
//   5. granting/restoring and explicitly owner-only commands: the Owner's CURRENT authenticator
//      code (D2); ordinary access removal stays fast
//   6. the services write the audit record (actor_label "terminal: <operator>")
//
// Personal data (emails, phones, addresses, pending emails, IPs) is masked. The platform owner
// may reveal it on a READ command with --show-private (--show-email is the older spelling):
// the owner's current authenticator code is checked and the reveal is audited (categories and
// record ids, never the values) BEFORE anything is printed. Passwords, PINs, TOTP secrets and
// recovery codes are never shown that way; the few that must be shown (a 2FA-reset PIN, new
// recovery codes) are printed once to the terminal only, by the command that issues them.
import { authorize, maskEmail, terminalActor } from "../../src/platform/actors.js";
import { PRIVATE_KEYS, maskEmbeddedEmails, maskValue, revealScope } from "../../src/platform/privacy.js";
import { syncRefusal } from "../../src/sync/dbRefusals.js";
import { bullets, counts, dateTime, detail, fmt, grid, humanize, join, layoutOf, listBody, record, section, table } from "./render.js";

export const READ = "read";
export const REMOVE = "remove";
export const GRANT = "grant";

// ── Argument parsing ──
export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z0-9-]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m) {
      out._.push(argv[i]);
      continue;
    }
    if (m[2] !== undefined) out[m[1]] = m[2];
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) out[m[1]] = argv[++i];
    else out[m[1]] = true;
  }
  return out;
}

const list = (v) => (v === undefined || v === true ? [] : String(v).split(",").map((s) => s.trim()).filter(Boolean));
const idArg = (opts) => {
  const v = opts.id ?? opts._[0];
  if (v === undefined || v === true) throw new CliError("Give the record id: --id <number>");
  const id = String(v).trim();
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
    throw new CliError("Give a valid record id: --id <positive number>");
  }
  return id;
};
const businessIdArg = (opts) => {
  const value = opts["business-id"];
  if (value === undefined || value === true) throw new CliError("Give --business-id <business id>.");
  return String(value);
};

export class CliError extends Error {}

// ── Output ──
// Personal data (emails, phones, addresses, pending emails, IPs) is masked unless the owner
// reveals it (--show-private, see run()). Secrets are ALWAYS replaced, revealed or not.
const ALWAYS_REDACT = /password|jwt|token|ticket|secret|totp|manual.?key|recovery.?codes?|code_hash|public.?key|credential.?id|challenge/i;
// A yes/no flag or a count is never a secret, even when its name mentions one
// ("recoveryCodesLeft: 3", "hasPassword: true").
// A timestamp is never a secret either ("recoveryCodesAcknowledgedAt").
const harmless = (k, v) => typeof v === "boolean" || v === null || (typeof v === "number" && /(left|count|keys)$/i.test(k)) || (v instanceof Date && /At$/.test(k)) || (typeof v === "string" && /At$/.test(k) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v));
export function masked(value, show, redactEnrollmentPin = false) {
  // Email addresses inside any other text (actor labels, "by" labels, notes) are masked too.
  if (typeof value === "string") return show ? value : maskEmbeddedEmails(value);
  if (Array.isArray(value)) return value.map((v) => masked(v, show, redactEnrollmentPin));
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => {
      if (redactEnrollmentPin && /enrollment.?pin|^pin$/i.test(k) && typeof v !== "boolean") return [k, "[redacted]"];
      if (ALWAYS_REDACT.test(k) && !harmless(k, v)) return [k, "[redacted]"];
      if (PRIVATE_KEYS[k] && typeof v === "string") return [k, show ? v : maskValue(k, v)];
      return [k, masked(v, show, redactEnrollmentPin)];
    }));
  }
  return value;
}

// Tables, cards, records and the generic renderer live in render.js: one rendering layer for
// every command. Re-exported here for existing callers.
export { table, cards, grid } from "./render.js";

// Cell helpers. "—" = empty / doesn't apply; "Not recorded" = IsokoHub doesn't store it.
const NONE = "—";
const dash = (v) => (v === null || v === undefined || v === "" ? NONE : v);
const yes = (b) => (b === null || b === undefined ? NONE : b ? "Yes" : "No");
const at = (d) => (d ? when(d) : NONE);
const money = (n) => (n === null || n === undefined ? NONE : `${Number(n).toLocaleString("en-US")} RWF`);
const since = (d, reason) => (d ? `${when(d)}${reason ? ` (${reason})` : ""}` : NONE);
const LEGEND = "  — = empty or not applicable · Not recorded = IsokoHub doesn't store this · times in UTC";

const pageTable = (data, cols) => `${table(data.items, cols)}\n  Page ${data.page}/${data.pages}, ${data.total} total`;
const when = (d) => { if (!d) return ""; const t = new Date(d); return Number.isNaN(t.getTime()) ? String(d) : t.toISOString().slice(0, 16).replace("T", " "); };
const authorizeTerminalOwnerRead = (actor) => authorize(actor, { ownerOnly: true, kind: "read" });
function parseSettingValue(value) {
  if (value === undefined || value === true) throw new CliError("Give --value <value>.");
  if (value === "true") return true;
  if (value === "false") return false;
  try { return JSON.parse(value); } catch { return String(value); }
}

// ── Command registry ──
// kind: read | remove | grant.  run(ctx) returns data; show(data, ctx) prints it (default JSON).
// preview(ctx) (write commands) returns a one-paragraph description of the target, read-only.
export const COMMANDS = {};
const def = (name, spec) => (COMMANDS[name] = { name, ...spec });

const pageQuery = (o) => ({ q: o.q ?? o.search, status: o.status, page: o.page, pageSize: o["page-size"], approval: o.approval });

// Customers
const CUSTOMER_COLUMNS = [
  ["ID", (r) => r.id], ["Account ID", (r) => dash(r.userRef)], ["Name", (r) => r.name], ["Email", (r) => r.email], ["Phone", (r) => dash(r.phone)], ["Address", (r) => dash(r.address)],
  ["Pending email", (r) => dash(r.pendingEmail)], ["Status", (r) => r.status], ["Email verified", (r) => (r.emailVerifiedAt ? at(r.emailVerifiedAt) : "No")],
  ["Sign-in", (r) => r.signInMethods], ["Orders", (r) => r.orders], ["Spent (completed)", (r) => money(r.totalSpent)], ["Last order", (r) => at(r.lastOrderAt)],
  ["Reviews", (r) => r.reviews], ["Favourites", (r) => r.favorites],
  ["Business", (r) => [r.relationships.ownsBusiness && "owner", r.relationships.businessMemberships && `staff in ${r.relationships.businessMemberships}`].filter(Boolean).join(", ") || NONE],
  ["Admin appointment", (r) => (r.relationships.adminAppointments ? "Yes" : "No")], ["Applications", (r) => r.relationships.applications],
  ["Joined", (r) => at(r.createdAt)], ["Suspended", (r) => since(r.suspendedAt, r.suspendedReason)], ["Last sign-in", () => "Not recorded"],
];
const customerPage = (d, c) => `${grid(d.items, CUSTOMER_COLUMNS, c, { title: (r) => `Customer #${r.id} · ${r.name}` })}\n  Page ${d.page}/${d.pages}, ${d.total} total\n${LEGEND}`;
def("customer:list", { area: "Customers", kind: READ, summary: "List customers with every recorded detail (--status active|suspended|unverified, --page, --layout)", run: async (c) => c.svc.reports.enrichCustomers(c.reader, await c.svc.customers.list(c.reader, pageQuery(c.opts))), show: customerPage });
def("customer:search", { area: "Customers", kind: READ, summary: "Search customers by name, email, phone, id or 8-digit Account ID (--q <text>)", run: async (c) => { if (!c.opts.q && !c.opts._[0]) throw new CliError("Give --q <text>"); return c.svc.reports.enrichCustomers(c.reader, await c.svc.customers.list(c.reader, { ...pageQuery(c.opts), q: c.opts.q ?? c.opts._[0] })); }, show: customerPage });
def("customer:show", { area: "Customers", kind: READ, summary: "Customer profile, verification, registration and order summary (--id)", run: (c) => c.svc.customers.get(c.reader, idArg(c.opts)) });
def("customer:orders", { area: "Customers", kind: READ, summary: "A customer's orders (--id, --page)", run: (c) => c.svc.customers.orders(c.reader, idArg(c.opts), pageQuery(c.opts)), show: (d) => table(d.items, [["Order", (r) => r.code], ["Shop", (r) => r.vendor.shop_name], ["Status", (r) => r.status], ["Total", (r) => r.total_amount], ["Payment", (r) => `${r.payment_method}/${r.payment_status}`], ["Placed", (r) => when(r.created_at)]]) });
def("customer:audit", { area: "Customers", kind: READ, summary: "Audit history of a customer account (--id)", run: (c) => c.svc.customers.auditHistory(c.reader, idArg(c.opts), pageQuery(c.opts)), show: (d) => auditTable(d) });
def("customer:suspend", { area: "Customers", kind: REMOVE, reason: true, summary: "Suspend a customer (blocks sign-in, ends sessions) (--id)", preview: (c) => describeCustomer(c), run: (c) => c.svc.customers.suspend(c.actor, idArg(c.opts), c.reason) });
def("customer:reinstate", { area: "Customers", kind: GRANT, reason: true, summary: "Reinstate a suspended customer [Owner code] (--id)", preview: (c) => describeCustomer(c), run: (c) => c.svc.customers.reinstate(c.actor, idArg(c.opts), c.reason) });
def("customer:sessions:revoke", { area: "Customers", kind: REMOVE, reason: true, summary: "End every session of a customer (--id)", preview: (c) => describeCustomer(c), run: (c) => c.svc.customers.endSessions(c.actor, idArg(c.opts), c.reason) });
def("customer:password-reset", { area: "Customers", kind: REMOVE, reason: true, summary: "Email the customer a password-reset code (to their own address) (--id)", preview: (c) => describeCustomer(c), run: (c) => c.svc.customers.sendPasswordReset(c.actor, idArg(c.opts), c.reason) });

// Vendors / businesses
const VENDOR_COLUMNS = [
  ["ID", (r) => r.id], ["Code", (r) => dash(r.businessCode)], ["Shop", (r) => r.shopName], ["Business type", (r) => dash(r.businessType)], ["Sector", (r) => dash(r.sector)],
  ["Cuisine", (r) => dash(r.cuisineIfFood)], ["Owner", (r) => r.owner.name], ["Owner Account ID", (r) => dash(r.owner.userRef)], ["Owner email", (r) => r.owner.email], ["Owner phone", (r) => dash(r.owner.phone)],
  ["Shop phone", (r) => dash(r.shopPhone)], ["Location", (r) => dash(r.location)], ["Hours", (r) => dash(r.hours)], ["Accepting orders", (r) => yes(r.acceptingOrders)],
  ["Open now", (r) => yes(r.openNow)], ["Prep (min)", (r) => dash(r.prepMinutes)], ["Pickup slot capacity", (r) => dash(r.slotCapacity)],
  ["Items (active/all)", (r) => `${r.activeItems}/${r.counts.menuItems}`], ["Staff", (r) => r.counts.staff], ["Orders", (r) => r.counts.orders],
  ["Revenue (completed)", (r) => money(r.revenueCompleted)], ["Rating", (r) => (r.rating.count ? `${Number(r.rating.average).toFixed(1)} (${r.rating.count})` : "no reviews")],
  ["Approval", (r) => r.approvalStatus], ["Basis", (r) => dash(r.approvalBasis)], ["Verification", (r) => r.verification], ["Submitted", (r) => at(r.submittedAt)],
  ["Reviewed", (r) => at(r.reviewedAt)], ["Reviewed by", (r) => dash(r.reviewedBy)], ["Rejection reason", (r) => dash(r.rejectionReason)],
  ["Identity verified", (r) => at(r.identityVerifiedAt)], ["Ownership verified", (r) => at(r.ownershipVerifiedAt)],
  ["Business suspended", (r) => since(r.suspendedAt, r.suspendedReason)], ["Owner account", (r) => (r.owner.accountSuspended ? "SUSPENDED" : "active")],
  ["Joined", (r) => at(r.createdAt)], ["Last sign-in", () => "Not recorded"],
];
const vendorPage = (d, c) => `${grid(d.items, VENDOR_COLUMNS, c, { title: (r) => `Business #${r.id} · ${r.shopName}` })}\n  Page ${d.page}/${d.pages}, ${d.total} total\n${LEGEND}`;
def("vendor:list", { area: "Vendors and businesses", kind: READ, summary: "List businesses with every recorded detail (--approval PENDING|APPROVED|REJECTED, --status suspended|legacy, --layout)", run: async (c) => c.svc.reports.enrichVendors(c.reader, await c.svc.vendors.list(c.reader, pageQuery(c.opts))), show: vendorPage });
def("vendor:search", { area: "Vendors and businesses", kind: READ, summary: "Search businesses by shop, owner, location, id or the owner's 8-digit Account ID (--q)", run: async (c) => { if (!c.opts.q && !c.opts._[0]) throw new CliError("Give --q <text>"); return c.svc.reports.enrichVendors(c.reader, await c.svc.vendors.list(c.reader, { ...pageQuery(c.opts), q: c.opts.q ?? c.opts._[0] })); }, show: vendorPage });
def("vendor:show", { area: "Vendors and businesses", kind: READ, summary: "Business profile, owner/representatives, staff, approval and verification (--id = business id)", run: (c) => c.svc.vendors.get(c.reader, idArg(c.opts)) });
def("vendor:audit", { area: "Vendors and businesses", kind: READ, summary: "Audit history of a business and its owner account (--id)", run: (c) => c.svc.vendors.auditHistory(c.reader, idArg(c.opts), pageQuery(c.opts)), show: (d) => auditTable(d) });
def("vendor:applications", { area: "Vendors and businesses", kind: READ, summary: "Pending business applications, oldest first (--status REJECTED for rejected)", run: (c) => c.svc.vendors.applications(c.reader, { ...pageQuery(c.opts), status: c.opts.status }), show: (d, c) => COMMANDS["vendor:list"].show(d, c) });
def("vendor:application:review", {
  area: "Vendors and businesses",
  kind: (o) => (o.approve ? GRANT : REMOVE),
  reason: true,
  summary: "Approve [Owner code] or reject a pending application (--id, --approve|--reject, --identity-verified, --ownership-verified)",
  preview: (c) => describeBusiness(c),
  run: (c) => {
    if (!!c.opts.approve === !!c.opts.reject) throw new CliError("Choose exactly one: --approve or --reject");
    return c.svc.vendors.review(c.actor, idArg(c.opts), { decision: c.opts.approve ? "approve" : "reject", reason: c.reason, identityVerified: c.opts["identity-verified"] === true, ownershipVerified: c.opts["ownership-verified"] === true });
  },
});
def("vendor:verify", { area: "Vendors and businesses", kind: GRANT, reason: true, summary: "Record identity/ownership checks on an approved business [Owner code] (--id, --identity, --ownership)", preview: (c) => describeBusiness(c), run: (c) => c.svc.vendors.markVerified(c.actor, idArg(c.opts), { identity: c.opts.identity === true, ownership: c.opts.ownership === true, reason: c.reason }) });
def("vendor:suspend", { area: "Vendors and businesses", kind: REMOVE, reason: true, summary: "Suspend the BUSINESS (hide, no new orders) or with --account the vendor's sign-in (--id)", preview: (c) => describeBusiness(c), run: (c) => (c.opts.account ? c.svc.vendors.suspendAccount(c.actor, idArg(c.opts), c.reason) : c.svc.vendors.suspendBusiness(c.actor, idArg(c.opts), c.reason)) });
def("vendor:reinstate", { area: "Vendors and businesses", kind: GRANT, reason: true, summary: "Reinstate the business, or with --account the vendor's sign-in [Owner code] (--id)", preview: (c) => describeBusiness(c), run: (c) => (c.opts.account ? c.svc.vendors.reinstateAccount(c.actor, idArg(c.opts), c.reason) : c.svc.vendors.reinstateBusiness(c.actor, idArg(c.opts), c.reason)) });
def("vendor:note", { area: "Vendors and businesses", kind: REMOVE, reason: true, summary: "OFFLINE: set (or with an empty --note clear) an internal note on a business, kept in this workspace only (--id, --note)", preview: (c) => describeBusiness(c), run: (c) => c.svc.vendors.setLocalNote(c.actor, idArg(c.opts), c.opts.note === true ? "" : String(c.opts.note ?? ""), c.reason) });
def("vendor:sessions:revoke", { area: "Vendors and businesses", kind: REMOVE, reason: true, summary: "End every session of the business owner (--id)", preview: (c) => describeBusiness(c), run: (c) => c.svc.vendors.endSessions(c.actor, idArg(c.opts), c.reason) });
def("vendor:password-reset", { area: "Vendors and businesses", kind: REMOVE, reason: true, summary: "Email the business owner a password-reset code (--id)", preview: (c) => describeBusiness(c), run: (c) => c.svc.vendors.passwordReset(c.actor, idArg(c.opts), c.reason) });

// Platform administrators
const ADMIN_COLUMNS = [
  ["ID", (r) => r.id], ["Account ID", (r) => dash(r.userRef)], ["Name", (r) => r.name], ["Email", (r) => r.email], ["Phone", (r) => dash(r.phone)], ["Status", (r) => r.status],
  ["Title", (r) => dash(r.employment?.title)], ["Employment", (r) => dash(r.employment?.type)], ["Start date", (r) => (r.employment?.startDate ? String(r.employment.startDate).slice(0, 10) : NONE)],
  ["Linked account", (r) => (r.appointment.linkedAccount ? `#${r.appointment.linkedAccount.id} ${r.appointment.linkedAccount.role} ${r.appointment.linkedAccount.email}` : NONE)],
  ["Application", (r) => (r.appointment.applicationId ? `#${r.appointment.applicationId}` : NONE)], ["Source", (r) => r.appointment.source],
  ["Appointed by", (r) => dash(r.appointment.appointedBy?.name)], ["Appointed", (r) => at(r.appointment.appointedAt)], ["Appointment reason", (r) => dash(r.appointment.reason)],
  ["Invitation", (r) => dash(r.invitation?.status)], ["Invitation email", (r) => dash(r.invitation?.emailStatus)], ["Invitation accepted", (r) => at(r.onboardingDates?.invitationAcceptedAt)],
  ["Recovery codes confirmed", (r) => at(r.onboardingDates?.recoveryCodesAcknowledgedAt)], ["Activated", (r) => at(r.onboarding.activatedAt)],
  ["Activated by", (r) => dash(r.onboarding.activatedBy?.name)], ["Responsibilities", (r) => r.responsibilities.map((x) => x.key).join(", ") || NONE],
  ["Permissions", (r) => r.effectivePermissionCount], ["Permission list", (r) => r.permissions.join(", ") || NONE],
  ["2FA", (r) => (r.securityState?.twoFactorEnabled ? `on since ${at(r.securityState.twoFactorSince)}` : "not set up")],
  ["Recovery codes left", (r) => dash(r.securityState?.recoveryCodesLeft)], ["Security keys", (r) => dash(r.securityState?.securityKeys)],
  ["Locked until", (r) => at(r.securityState?.lockedUntil)], ["2FA suspended until", (r) => at(r.securityState?.twoFactorSuspendedUntil)],
  ["Account suspended", (r) => at(r.accountSuspendedAt)], ["Last sign-in", (r) => (r.lastSignIn ? at(r.lastSignIn) : "never")],
];
const adminRows = (d, c) => grid(d.admins, ADMIN_COLUMNS, c, { title: (r) => `Administrator #${r.id} · ${r.name}` });
const adminPageRows = (d, c) => `${adminRows(d, c)}\n  Page ${d.page}/${d.pages}, ${d.total} total\n${LEGEND}`;
const invitationRows = (d) => table(d.invitations, [["Email", (r) => r.email], ["Admin", (r) => r.adminName], ["Appointment", (r) => r.adminStatus], ["Invitation", (r) => r.status], ["Email status", (r) => r.emailStatus], ["Expires", (r) => when(r.expiresAt)], ["Provider ID", (r) => r.providerMessageId], ["Error", (r) => r.emailErrorCode]]);
def("admin:list", { area: "Platform administrators", kind: READ, summary: "List administrators with every recorded detail (--status PENDING_ONBOARDING|ACTIVE|SUSPENDED|REVOKED, --page, --page-size, --layout)", run: async (c) => c.svc.reports.enrichAdmins(c.reader, await c.svc.admins.list(c.reader, { ...pageQuery(c.opts), status: c.opts.status })), show: adminPageRows });
def("admin:search", { area: "Platform administrators", kind: READ, summary: "Search administrators by name, email, id or 8-digit Account ID (--q, --page, --page-size)", run: async (c) => c.svc.reports.enrichAdmins(c.reader, await c.svc.admins.list(c.reader, { ...pageQuery(c.opts), q: c.opts.q ?? c.opts._[0] })), show: adminPageRows });
def("admin:journey", {
  area: "Platform administrators",
  kind: READ,
  summary: "Step-by-step recruitment and onboarding journey, 17 steps, read-only (--application <id> or --id <admin id>)",
  run: (c) => {
    const app = c.opts.application;
    const id = c.opts.id ?? c.opts._[0];
    if ((app === undefined || app === true) && (id === undefined || id === true)) throw new CliError("Give --application <application id> or --id <administrator id>.");
    return c.svc.reports.journey(c.reader, { applicationId: app === true ? null : app ?? null, adminId: app ? null : id });
  },
  show: (d, c) => {
    const who = [
      d.candidate && `  Candidate:     ${d.candidate.name} <${d.candidate.email}> (account #${d.candidate.id}, Account ID: ${dash(d.candidate.userRef)})`,
      d.application && `  Application:   #${d.application.id} for "${d.application.vacancy}", status ${d.application.status}`,
      d.administrator ? `  Administrator: #${d.administrator.id} ${d.administrator.name} <${d.administrator.email}> (Account ID: ${dash(d.administrator.userRef)}), status ${d.administrator.status} (${d.administrator.source.toLowerCase()} appointment)` : "  Administrator: not appointed yet",
    ].filter(Boolean);
    const steps = grid(d.steps, [["#", (s) => s.step], ["Step", (s) => s.name], ["Result", (s) => s.status], ["Date (UTC)", (s) => at(s.at)], ["By", (s) => dash(s.by)], ["Waiting on", (s) => dash(s.waitingOn)], ["Note", (s) => dash(s.note)]], c, { title: (s) => `Step ${s.step} · ${s.name}` });
    return [...who, "", steps, "", `  Next action: ${d.nextAction}`, "  DONE = recorded as completed · WAITING = someone must act · NOT STARTED · FAILED = refused, expired or rejected · UNKNOWN = no record proves the result · N/A = not part of this path"].join("\n");
  },
});
def("admin:show", { area: "Platform administrators", kind: READ, summary: "Profile, responsibilities, effective permissions, employment, security (--id)", run: (c) => c.svc.admins.get(c.reader, idArg(c.opts)) });
def("admin:audit", { area: "Platform administrators", kind: READ, summary: "Audit history of an administrator and their actions (--id)", run: (c) => c.svc.admins.auditHistory(c.reader, idArg(c.opts), pageQuery(c.opts)) });
def("admin:responsibilities", { area: "Platform administrators", kind: READ, summary: "Responsibility presets and their permissions", run: (c) => c.svc.admins.responsibilities(c.reader), show: (d) => table(d.responsibilities, [["Key", (r) => r.key], ["Name", (r) => r.name], ["Permissions", (r) => r.permissions.join(", ")], ["Assigned", (r) => r.assigned]]) });
def("admin:invitations", { area: "Platform administrators", kind: READ, summary: "Invitation lifecycle and email-provider status (provider acceptance is not inbox delivery)", run: (c) => c.svc.admins.invitations(c.reader), show: invitationRows });
def("admin:appoint", {
  area: "Platform administrators",
  kind: GRANT,
  reason: true,
  needKeys: true,
  summary: "Appoint an admin [Owner code]: --direct --from <id|email> OR --application <id>; --platform-email, --responsibilities a,b, [--permissions x,y], --employment EMPLOYEE|CONTRACTOR|VOLUNTEER, [--title]",
  preview: async (c) => {
    const o = c.opts;
    const source = o.application ? "RECRUITMENT" : "DIRECT";
    if (source === "DIRECT" && !o.direct && c.command !== "admin:add") throw new CliError("Say how: --direct --from <id|email>, or --application <id>");
    if (source === "DIRECT" && (!o.from || o.from === true)) throw new CliError("Give --from <customer or vendor id or email>");
    if (!o["platform-email"] || o["platform-email"] === true) throw new CliError("Give --platform-email <separate address for the platform account>");
    if (!list(o.responsibilities).length && !list(o.permissions).length) throw new CliError("Give --responsibilities (and/or --permissions). Administrators never get every permission automatically.");
    const src = o.application ? `the accepted application #${o.application}` : `the existing account ${o.from}`;
    const platformEmail = c.show ? o["platform-email"] : maskEmail(o["platform-email"]);
    return `Appoint ${src} as a platform administrator.\n  Platform account: ${platformEmail} (new, dedicated; the marketplace account is not changed)\n  Responsibilities: ${list(o.responsibilities).join(", ") || "(none)"}\n  Individual permissions: ${list(o.permissions).join(", ") || "(none)"}\n  Status: PENDING_ONBOARDING until invitation, password, 2FA and recovery codes are done and you activate them.`;
  },
  run: (c) => {
    const o = c.opts;
    const source = o.application ? "RECRUITMENT" : "DIRECT";
    if (source === "DIRECT" && !o.direct && c.command !== "admin:add") throw new CliError("Say how: --direct --from <id|email>, or --application <id>");
    if (source === "DIRECT" && (!o.from || o.from === true)) throw new CliError("Give --from <customer or vendor id or email>");
    return c.svc.admins.appoint(c.actor, { source, from: o.from, applicationId: o.application, platformEmail: o["platform-email"], name: o.name, responsibilities: list(o.responsibilities), permissions: list(o.permissions), employmentType: o.employment, title: o.title, reason: c.reason });
  },
});
COMMANDS["admin:add"] = { ...COMMANDS["admin:appoint"], name: "admin:add", summary: "Alias of admin:appoint --direct (Stage A name). Use --from <id|email>" };
def("admin:activate", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, summary: "Activate an administrator whose onboarding is complete [Owner code] (--id, [--responsibilities a,b])", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.activate(c.actor, idArg(c.opts), { reason: c.reason, ...(c.opts.responsibilities && { responsibilities: list(c.opts.responsibilities) }) }) });
def("admin:suspend", { area: "Platform administrators", kind: REMOVE, ownerAuthorization: true, reason: true, summary: "Suspend an administrator (ends sessions) (--id)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.suspend(c.actor, idArg(c.opts), c.reason) });
def("admin:reinstate", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, summary: "Reinstate a SUSPENDED administrator [Owner code] (revoked ones never) (--id)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.restore(c.actor, idArg(c.opts), c.reason) });
def("admin:revoke", { area: "Platform administrators", kind: REMOVE, ownerAuthorization: true, reason: true, summary: "PERMANENTLY revoke an appointment (--id)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.revoke(c.actor, idArg(c.opts), c.reason) });
def("admin:sessions:revoke", { area: "Platform administrators", kind: REMOVE, ownerAuthorization: true, reason: true, summary: "End every Admin Portal session of an administrator (--id)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.endSessions(c.actor, idArg(c.opts), c.reason) });
def("admin:reset-2fa", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, secretDisplay: true, summary: "Reset an administrator's 2FA; prints a one-time PIN once [Owner code] (--id)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.resetTwoFactor(c.actor, idArg(c.opts), c.reason), show: (d) => `\n  One-time enrolment PIN (valid ${d.pinValidMinutes} minutes, shown once, give it over a trusted channel):\n\n      ${d.enrollmentPin}\n` });
def("admin:password-reset", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, summary: "Email an administrator a password-reset code; 2FA still required [Owner code] (--id)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.passwordReset(c.actor, idArg(c.opts), c.reason) });
def("admin:invitation:resend", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, summary: "New onboarding link (old one stops working) [Owner code] (--id)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.resendInvitation(c.actor, idArg(c.opts), c.reason) });
def("admin:responsibility:add", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, summary: "Add a responsibility [Owner code] (--id, --key)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.addResponsibility(c.actor, idArg(c.opts), c.opts.key, c.reason) });
def("admin:responsibility:remove", { area: "Platform administrators", kind: REMOVE, ownerAuthorization: true, reason: true, summary: "Remove a responsibility (permissions another source still gives stay) (--id, --key)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.removeResponsibility(c.actor, idArg(c.opts), c.opts.key, c.reason) });

// Owner
def("owner:status", { area: "Platform owner", kind: READ, summary: "Owner account and security state", run: (c) => c.svc.owner.status(c.reader) });
const PEOPLE_COLUMNS = [
  ["Role", (r) => r.role], ["ID", (r) => r.id], ["Account ID", (r) => dash(r.userRef)], ["Name", (r) => r.name], ["Email", (r) => r.email], ["Phone", (r) => dash(r.phone)],
  ["Email verified", (r) => (r.emailVerifiedAt ? at(r.emailVerifiedAt) : "No")], ["Status", (r) => r.status], ["Account", (r) => (r.accountSuspended ? "SUSPENDED" : "active")],
  ["Created", (r) => at(r.createdAt)], ["2FA", (r) => (r.securityState?.twoFactorEnabled ? `on since ${at(r.securityState.twoFactorSince)}` : "not set up")],
  ["Recovery codes left", (r) => dash(r.securityState?.recoveryCodesLeft)], ["Security keys", (r) => dash(r.securityState?.securityKeys)],
  ["2FA suspended until", (r) => at(r.securityState?.twoFactorSuspendedUntil)], ["Locked until", (r) => at(r.securityState?.lockedUntil)],
  ["Last sign-in", (r) => (r.lastSignIn ? at(r.lastSignIn) : "never")], ["Responsibilities", (r) => r.responsibilities.join(", ") || NONE],
  ["Permissions", (r) => `${r.permissionCount}: ${r.permissions || NONE}`],
];
def("user:find", {
  area: "Platform owner",
  kind: READ,
  summary: "Find any account (customer, vendor, candidate, administrator, owner) by its 8-digit Account ID (--ref)",
  run: (c) => c.svc.reports.findByUserRef(c.reader, c.opts.ref ?? c.opts._[0]),
  show: (d) => [
    `  Account ID: ${d.userRef}`,
    `  Account:        #${d.id} ${d.name} <${d.email}>`,
    `  Role:           ${d.role}${d.business ? ` (business #${d.business.id} ${d.business.shopName})` : ""}`,
    `  Status:         ${d.status}`,
    `  Created:        ${at(d.createdAt)}`,
    `  Details:        ${d.next}`,
  ].join("\n"),
});
def("owner:list", { area: "Platform owner", kind: READ, summary: "The owner and every administrator, clearly marked, with security state (--layout)", run: (c) => c.svc.reports.platformPeople(c.reader), show: (d, c) => `${grid(d.people, PEOPLE_COLUMNS, c, { title: (r) => `${r.role} #${r.id} · ${r.name}` })}\n${LEGEND}` });
def("owner:security-status", { area: "Platform owner", kind: READ, summary: "Platform security: migrations, keys, 2FA coverage, lock-outs, last 7 days", run: (c) => c.svc.owner.securityStatus(c.reader) });
def("owner:sessions", { area: "Platform owner", kind: READ, summary: "Owner session length and recent sign-in history", run: async (c) => (await c.svc.owner.status(c.reader)).sessions });
def("owner:audit", { area: "Platform owner", kind: READ, summary: "Owner actions and owner security events", run: (c) => c.svc.audit.list(c.reader, { category: "owner", ...pageQuery(c.opts) }), show: (d) => auditTable(d) });
def("owner:sessions:revoke", { area: "Platform owner", kind: REMOVE, ownerAuthorization: true, reason: true, summary: "End every Admin Portal session of the owner", preview: () => "End every Admin Portal session of the platform owner.", run: (c) => c.svc.owner.revokeSessions(c.actor, c.reason) });
def("owner:password-reset", {
  area: "Platform owner",
  kind: GRANT,
  reason: true,
  needKeys: true,
  summary: "Set a new owner password [Owner's current code]; 2FA unchanged, sessions end",
  preview: () => "Set a NEW PASSWORD for the platform owner. Two-factor stays on; every owner session ends.\n  (Lost the authenticator too? Use owner:recover --with-password instead.)",
  run: async (c) => {
    const pw = await c.io.askHidden("New owner password: ");
    const again = await c.io.askHidden("Type it again: ");
    if (pw !== again) throw new CliError("The two passwords don't match. Nothing was changed.");
    return c.svc.owner.passwordReset(c.actor, pw, c.reason);
  },
});
def("owner:recovery-codes:regenerate", {
  area: "Platform owner",
  kind: GRANT,
  oneTimeSecret: true,
  reason: true,
  needKeys: true,
  summary: "New owner recovery codes, shown once [Owner's current code]",
  preview: () => "Replace ALL of the owner's recovery codes with 10 new ones (shown once here).",
  run: (c) => c.svc.owner.regenerateRecoveryCodes(c.actor, c.reason),
  show: (d) => `\n  Ten new recovery codes (each can be used once; save them securely now):\n\n${d.recoveryCodes.map((code) => `    ${code}`).join("\n")}\n\n  ${d.invalidated} unused old codes invalidated.\n`,
});
def("owner:recover", { area: "Platform owner", kind: "external", summary: "EMERGENCY: lost authenticator (+ --with-password if the password is lost too). Runs scripts/platform/recover-owner.js", external: "scripts/platform/recover-owner.js" });
COMMANDS["owner:reset-2fa"] = { ...COMMANDS["owner:recover"], name: "owner:reset-2fa", summary: "Reset a lost owner authenticator through the separate emergency recovery procedure" };
def("owner:2fa:temporary-disable", {
  area: "Platform owner", kind: GRANT, reason: true, needKeys: true,
  summary: "Temporarily suspend owner 2FA enforcement for 1–72 hours (--duration-hours)",
  preview: async (c) => {
    const { owner } = await c.svc.owner.status(c.reader);
    return `Temporarily suspend 2FA enforcement for the platform owner #${owner.id} for ${c.opts["duration-hours"] || "?"} hour(s). Sensitive platform writes will be blocked; the authenticator and recovery codes remain stored.`;
  },
  run: async (c) => {
    const { owner } = await c.svc.owner.status(c.reader);
    return c.svc.twoFactor.suspend(c.actor, owner.id, c.opts["duration-hours"], c.reason);
  },
});
def("owner:2fa:reenable", {
  area: "Platform owner", kind: GRANT, reason: true, needKeys: true,
  summary: "Restore owner 2FA enforcement before its expiry",
  preview: async (c) => {
    const { owner } = await c.svc.owner.status(c.reader);
    return `Restore two-factor enforcement immediately for the platform owner #${owner.id}.`;
  },
  run: async (c) => {
    const { owner } = await c.svc.owner.status(c.reader);
    return c.svc.twoFactor.reenable(c.actor, owner.id, c.reason);
  },
});
def("admin:2fa:temporary-disable", {
  area: "Platform administrators", kind: GRANT, reason: true, needKeys: true,
  summary: "Temporarily suspend an active administrator's 2FA enforcement for 1–72 hours (--id, --duration-hours)",
  preview: async (c) => {
    const { admin } = await c.svc.admins.get(c.reader, idArg(c.opts));
    return `Temporarily suspend 2FA enforcement for administrator #${admin.id} (${maskEmail(admin.email)}) for ${c.opts["duration-hours"] || "?"} hour(s). Sensitive platform writes will be blocked; existing credentials remain stored.`;
  },
  run: (c) => c.svc.twoFactor.suspend(c.actor, idArg(c.opts), c.opts["duration-hours"], c.reason),
});
def("admin:2fa:reenable", {
  area: "Platform administrators", kind: GRANT, reason: true, needKeys: true,
  summary: "Restore an administrator's 2FA enforcement before expiry (--id)",
  preview: async (c) => {
    const { admin } = await c.svc.admins.get(c.reader, idArg(c.opts));
    return `Restore two-factor enforcement immediately for administrator #${admin.id} (${maskEmail(admin.email)}).`;
  },
  run: (c) => c.svc.twoFactor.reenable(c.actor, idArg(c.opts), c.reason),
});

// ── Sign-in two-factor policies (role-wide; src/platform/auth/loginPolicyService.js) ──
// Same service as the Admin Portal (PUT /platform/security/login-2fa): same checks and audit.
const POLICY_DURATIONS = { "15m": 15, "30m": 30, "1h": 60, "4h": 240, indefinite: "indefinite" };
function policyRoleArg(opts, { both = false } = {}) {
  const r = String(opts.role ?? "").toLowerCase();
  const allowed = both ? ["owner", "admin", "both"] : ["owner", "admin"];
  if (!allowed.includes(r)) throw new CliError(`Give --role ${allowed.join(" | ")}. Nothing was changed.`);
  return r === "both" ? ["owner", "admin"] : [r];
}
function policyDurationArg(opts) {
  const d = String(opts.duration ?? "").toLowerCase();
  if (!(d in POLICY_DURATIONS)) throw new CliError(`Give --duration ${Object.keys(POLICY_DURATIONS).join(" | ")}. Nothing was changed.`);
  return POLICY_DURATIONS[d];
}
// Policy status as tables, like every other record the terminal shows (never JSON unless --json).
const POLICY_CAUSE = { relaxed: "Turned off", restored: "Required again", expired: "Restored automatically" };
const POLICY_VIA = { portal: "Admin Portal", terminal: "Terminal", system: "Automatic" };
function policyState(p) {
  if (!p.required) return p.indefinite ? "NOT required (no end date)" : "NOT required (temporary)";
  return p.endedUnrecorded ? "Required (exception ended)" : "Required";
}
function policyText(d, ctx = {}) {
  // One row per field, one column per role: always fits the terminal (long reasons wrap).
  const fields = [
    ["Code at sign-in", (p) => policyState(p)],
    ["Auto-restore at", (p) => (p.required ? NONE : p.indefinite ? "Never: restore by hand" : dateTime(p.relaxedUntil))],
    ["Last change", (p) => (p.lastChange ? `${POLICY_CAUSE[p.lastChange.cause] ?? humanize(p.lastChange.cause)}, ${dateTime(p.lastChange.at)}` : "None (default)")],
    ["Changed by", (p) => p.lastChange?.by ?? NONE],
    ["Via", (p) => (p.lastChange?.via ? POLICY_VIA[p.lastChange.via] ?? p.lastChange.via : NONE)],
    ["Reason", (p) => p.lastChange?.reason ?? NONE],
    ["Notices", (p) => (p.noticePending ? "Still being delivered" : p.lastChange ? "Delivered" : NONE)],
  ];
  const rows = fields.map(([label, f]) => ({ label, owner: f(d.policies.owner), admin: f(d.policies.admin) }));
  const body = layoutOf(ctx) === "cards"
    ? rows.map((r) => `  ${r.label.padEnd(16)} Owner: ${r.owner}\n  ${"".padEnd(16)} Admin: ${r.admin}`).join("\n")
    : table(rows, [["Item", (r) => r.label], ["Platform Owner sign-in", (r) => r.owner], ["Platform Admin sign-in", (r) => r.admin]], { maxWidth: ctx.width || 110, wrap: [1, 2] });
  return join(
    section("Sign-in two-factor policies", body),
    section("Administrators", record([
      ["Active administrators", String(d.activeAdmins)],
      ["Without an authenticator", `${d.activeAdminsWithoutAuthenticator} (they must set one up whatever the policy)`],
    ], ctx, { headers: ["Item", "Count"] })),
  );
}
const policyResult = (d, ctx) => join(section("What happened", `  ${d.message}`), policyText(d, ctx));
def("security:login-2fa:status", {
  area: "Platform owner", kind: READ,
  summary: "Whether Owner and Admin sign-in currently require the authenticator code",
  run: (c) => c.svc.loginPolicy.status(c.reader),
  show: (d, c) => policyText(d, c),
});
def("security:login-2fa:relax", {
  area: "Platform owner", kind: GRANT, reason: true, needKeys: true,
  summary: "Stop asking Owner OR Admin sign-in for the code for 15m/30m/1h/4h or until restored [Owner code + password] (--role, --duration)",
  preview: async (c) => {
    const [name] = policyRoleArg(c.opts);
    const duration = policyDurationArg(c.opts);
    const now = await c.svc.loginPolicy.status(c.reader);
    const who = name === "owner" ? "Platform Owner" : "every Platform Admin";
    return [
      policyText(now, c),
      "",
      `Sign-in for ${who} will NOT ask for the authenticator code ${duration === "indefinite" ? "UNTIL SOMEONE RESTORES IT BY HAND" : `for ${duration} minutes, then automatically again`}.`,
      "Anyone who knows the password can then sign in. Sensitive actions still ask for a code;",
      "authenticators, recovery codes and security keys stay as they are. Notices are emailed.",
      ...(duration === "indefinite" ? ["", "WARNING: there is no automatic end. You will also be asked to type a confirmation phrase."] : []),
    ].join("\n");
  },
  run: async (c) => {
    const [name] = policyRoleArg(c.opts);
    const duration = policyDurationArg(c.opts);
    let confirmation;
    if (duration === "indefinite") {
      const phrase = c.svc.loginPolicy.CONFIRMATION_PHRASE;
      confirmation = (await c.io.ask(`Type "${phrase}" to turn the code off until it is restored: `)).trim();
      if (confirmation !== phrase) throw new CliError("The phrase didn't match. Nothing was changed.");
    }
    const password = await c.io.askHidden("Platform owner's password: ");
    return c.svc.loginPolicy.change(c.actor, { [name]: { required: false, duration }, password, confirmation, reason: c.reason });
  },
  show: (d, c) => policyResult(d, c),
});
def("security:login-2fa:enforce", {
  area: "Platform owner", kind: REMOVE, reason: true,
  summary: "Require the authenticator code again for Owner, Admin or both sign-ins; password-only sessions end (--role owner|admin|both)",
  preview: async (c) => {
    const names = policyRoleArg(c.opts, { both: true });
    const now = await c.svc.loginPolicy.status(c.reader);
    return `${policyText(now, c)}\n\nRequire the authenticator code again for: ${names.map((n) => (n === "owner" ? "Platform Owner" : "Platform Admin")).join(" and ")} sign-in.\nSessions signed in with the password alone end on their next request.`;
  },
  run: (c) => {
    const names = policyRoleArg(c.opts, { both: true });
    return c.svc.loginPolicy.change(c.actor, { ...Object.fromEntries(names.map((n) => [n, { required: true }])), reason: c.reason });
  },
  show: (d, c) => policyResult(d, c),
});

// Platform-wide
def("platform:audit:list", { area: "Platform", kind: READ, summary: "Audit log (--category security|owner|admins|accounts|businesses|recruitment|support|settings, --action, --q)", run: (c) => c.svc.audit.list(c.reader, { ...pageQuery(c.opts), category: c.opts.category, action: c.opts.action }), show: (d) => auditTable(d) });
def("platform:security-status", { area: "Platform", kind: READ, summary: "Same as owner:security-status", run: (c) => c.svc.owner.securityStatus(c.reader) });
def("platform:overview", { area: "Platform", kind: READ, summary: "Counts: customers, businesses, orders, recorded payments, support, recruitment, admins", run: (c) => c.svc.insights.overview(c.reader) });
def("recruitment:applications", { area: "Platform", kind: READ, summary: "Recruitment applications (--status active|<STATUS>, --vacancy-id)", run: (c) => c.svc.recruitment.applications(c.reader, { status: c.opts.status, vacancyId: c.opts["vacancy-id"], page: c.opts.page }), show: (d) => table(d.items, [["ID", (r) => r.id], ["Vacancy", (r) => r.vacancy.title], ["Candidate", (r) => r.candidate.user.name], ["Status", (r) => r.status], ["Submitted", (r) => when(r.submitted_at)]]) });
const stepCell = (s) => (!s ? NONE : s.status === "DONE" ? `✓ ${s.at ? when(s.at).slice(0, 10) : "done"}` : s.status === "WAITING" ? "… waiting" : s.status === "FAILED" ? "✗ failed" : s.status === "UNKNOWN" ? "? unknown" : s.status === "N/A" ? "n/a" : "not started");
def("recruitment:pipeline", {
  area: "Recruitment",
  kind: READ,
  summary: "Every candidate and how far they got, one row each (--vacancy-id, --status, --stage review|interview|decision|offer|onboarding|appointed|closed, --from/--to YYYY-MM-DD, --page)",
  run: (c) => c.svc.reports.pipeline(c.reader, { vacancyId: c.opts["vacancy-id"], status: c.opts.status, stage: c.opts.stage, from: c.opts.from, to: c.opts.to, page: c.opts.page, pageSize: c.opts["page-size"] }),
  show: (d, c) => `${grid(d.items, [
    ["App", (r) => r.applicationId], ["Account ID", (r) => dash(r.userRef)], ["Applicant", (r) => r.name], ["Email", (r) => r.email], ["Position", (r) => r.vacancy], ["Applied", (r) => at(r.submittedAt)],
    ["Shortlisted", (r) => stepCell(r.shortlisted)], ["Interview", (r) => stepCell(r.interview)], ["Assessment", (r) => stepCell(r.assessment)],
    ["Identity", (r) => stepCell(r.identity)], ["References", (r) => stepCell(r.references)],
    ["Decision", (r) => (r.decision.status === "DONE" ? "✓ approved" : r.decision.status === "FAILED" ? `✗ ${/withdrawn/i.test(r.decision.note || "") ? "withdrawn" : "rejected"}` : stepCell(r.decision))],
    ["Offer", (r) => (r.offer.step === 11 ? (r.offer.status === "DONE" ? "✓ accepted" : r.offer.status === "FAILED" ? "✗ declined/withdrawn/expired" : stepCell(r.offer)) : r.offer.status === "DONE" ? "issued" : stepCell(r.offer))],
    ["Onboarding", (r) => (r.onboarding.started ? `${r.onboarding.done}/${r.onboarding.of} steps` : NONE)], ["Admin status", (r) => dash(r.adminStatus)],
    ["Application status", (r) => r.applicationStatus], ["Next action", (r) => r.nextAction],
  ], c, { title: (r) => `Application #${r.applicationId} · ${r.name}` })}\n  Page ${d.page}/${d.pages}, ${d.total} total. Full detail: npm run admin:journey -- --application <id>\n${LEGEND}`,
});
def("support:cases", { area: "Platform", kind: READ, summary: "Support cases (--status active|OPEN|ESCALATED|…)", run: (c) => c.svc.support.list(c.reader, { status: c.opts.status, page: c.opts.page }), show: (d) => pageTable(d, [["Ref", (r) => r.reference], ["Subject", (r) => r.subject], ["Category", (r) => r.category], ["Status", (r) => r.status], ["Priority", (r) => r.priority], ["Assignee", (r) => r.assigned_to?.name], ["Updated", (r) => when(r.updated_at)]]) });

// Additional management commands use the same domain services and authorization as the API.
def("vendor:approve", { ...COMMANDS["vendor:application:review"], name: "vendor:approve", kind: GRANT, summary: "Approve a pending business application (--id, [--identity-verified, --ownership-verified])", run: (c) => c.svc.vendors.review(c.actor, idArg(c.opts), { decision: "approve", reason: c.reason, identityVerified: c.opts["identity-verified"] === true, ownershipVerified: c.opts["ownership-verified"] === true }) });
def("vendor:reject", { ...COMMANDS["vendor:application:review"], name: "vendor:reject", kind: REMOVE, summary: "Reject a pending business application (--id)", run: (c) => c.svc.vendors.review(c.actor, idArg(c.opts), { decision: "reject", reason: c.reason }) });
COMMANDS["admin:invite"] = { ...COMMANDS["admin:appoint"], name: "admin:invite", summary: "Owner-only appointment and secure onboarding invitation; same options as admin:appoint" };
def("admin:permissions", { area: "Platform administrators", kind: READ, summary: "Show an administrator's individual and effective permissions (--id)", run: (c) => c.svc.admins.get(c.reader, idArg(c.opts)) });
def("admin:permissions:update", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, summary: "Replace individually granted permissions; responsibility grants remain (--id, --permissions a,b)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.updatePermissions(c.actor, idArg(c.opts), list(c.opts.permissions), c.reason) });

def("recruitment:vacancies", { area: "Recruitment", kind: READ, summary: "List vacancies (--status DRAFT|PUBLISHED|CLOSED)", run: (c) => c.svc.recruitment.vacancies(c.reader, { status: c.opts.status }), show: (d) => table(d.vacancies, [["ID", (r) => r.id], ["Title", (r) => r.title], ["Status", (r) => r.status], ["Employment", (r) => r.employment_type], ["Location", (r) => r.location], ["Deadline", (r) => when(r.deadline)], ["Applications", (r) => r._count.applications]]) });
def("recruitment:vacancy:create", { area: "Recruitment", kind: GRANT, reason: true, needKeys: true, summary: "Create a draft vacancy (--title, --summary, --description, --employment, [--location])", preview: (c) => `Create vacancy "${c.opts.title || "(untitled)"}" as a draft.`, run: (c) => c.svc.recruitment.createVacancy(c.actor, { title: c.opts.title, summary: c.opts.summary, description: c.opts.description, requirements: c.opts.requirements, location: c.opts.location, employmentType: c.opts.employment, visibility: c.opts.visibility, deadline: c.opts.deadline, responsibilityKeys: list(c.opts.responsibilities), reason: c.reason }) });
def("recruitment:vacancy:update", { area: "Recruitment", kind: GRANT, reason: true, needKeys: true, summary: "Update an open vacancy (--id and fields)", preview: (c) => `Update vacancy #${idArg(c.opts)}.`, run: (c) => c.svc.recruitment.updateVacancy(c.actor, idArg(c.opts), { title: c.opts.title, summary: c.opts.summary, description: c.opts.description, requirements: c.opts.requirements, location: c.opts.location, employmentType: c.opts.employment, visibility: c.opts.visibility, deadline: c.opts.deadline, responsibilityKeys: c.opts.responsibilities === undefined ? undefined : list(c.opts.responsibilities), reason: c.reason }) });
def("recruitment:vacancy:publish", { area: "Recruitment", kind: GRANT, reason: true, needKeys: true, summary: "Publish a draft vacancy (--id)", preview: (c) => `Publish vacancy #${idArg(c.opts)}.`, run: (c) => c.svc.recruitment.publishVacancy(c.actor, idArg(c.opts), null, c.reason) });
def("recruitment:vacancy:close", { area: "Recruitment", kind: GRANT, reason: true, needKeys: true, summary: "Close a vacancy (--id)", preview: (c) => `Close vacancy #${idArg(c.opts)}.`, run: (c) => c.svc.recruitment.closeVacancy(c.actor, idArg(c.opts), null, c.reason) });
def("recruitment:application:show", { area: "Recruitment", kind: READ, summary: "Show application history, interviews, offers, and internal notes (--id)", run: (c) => c.svc.recruitment.application(c.reader, idArg(c.opts)) });
def("recruitment:application:status", { area: "Recruitment", kind: (o) => (["approve", "reject"].includes(String(o.action)) ? GRANT : REMOVE), reason: true, needKeys: true, summary: "Advance application: shortlist|request-info|interview|approve|reject (--id, --action)", preview: (c) => `Apply action "${c.opts.action || "?"}" to application #${idArg(c.opts)}.`, run: (c) => {
  const id = idArg(c.opts);
  const input = { reason: c.reason, message: c.opts.message, dueAt: c.opts.due, kind: c.opts.kind, scheduledAt: c.opts["scheduled-at"], durationMinutes: c.opts.duration, location: c.opts.location, instructions: c.opts.instructions };
  switch (String(c.opts.action || "").toLowerCase()) {
    case "shortlist": return c.svc.recruitment.shortlist(c.actor, id, null, input);
    case "request-info": return c.svc.recruitment.requestInformation(c.actor, id, input, null);
    case "interview": return c.svc.recruitment.scheduleInterview(c.actor, id, input, null);
    case "approve": return c.svc.recruitment.approve(c.actor, id, input);
    case "reject": return c.svc.recruitment.reject(c.actor, id, input);
    default: throw new CliError("Choose --action shortlist|request-info|interview|approve|reject");
  }
} });
def("recruitment:application:notes", { area: "Recruitment", kind: REMOVE, reason: true, summary: "Add an internal-only recruiter note (--id, --note)", preview: (c) => `Add an internal note to application #${idArg(c.opts)}. It is not shown to candidates.`, run: (c) => c.svc.recruitment.addNote(c.actor, idArg(c.opts), { note: c.opts.note, reason: c.reason }, null) });
def("recruitment:interviews", { area: "Recruitment", kind: READ, summary: "List interviews (--status, --application-id)", run: (c) => c.svc.recruitment.interviews(c.reader, { status: c.opts.status, applicationId: c.opts["application-id"], page: c.opts.page, pageSize: c.opts["page-size"] }), show: (d) => pageTable(d, [["ID", (r) => r.id], ["Application", (r) => r.application.id], ["Candidate", (r) => r.application.candidate?.user?.name], ["Vacancy", (r) => r.application.vacancy?.title], ["Kind", (r) => r.kind], ["Scheduled", (r) => when(r.scheduled_at)], ["Status", (r) => r.status]]) });
def("recruitment:offers", { area: "Recruitment", kind: READ, summary: "List offers (--status, --application-id)", run: (c) => c.svc.recruitment.offers(c.reader, { status: c.opts.status, applicationId: c.opts["application-id"], page: c.opts.page, pageSize: c.opts["page-size"] }), show: (d) => pageTable(d, [["ID", (r) => r.id], ["Application", (r) => r.application.id], ["Candidate", (r) => r.application.candidate?.user?.name], ["Title", (r) => r.title], ["Employment", (r) => r.employment_type], ["Status", (r) => r.status], ["Issued", (r) => when(r.issued_at)]]) });
def("recruitment:application:audit", { area: "Recruitment", kind: READ, summary: "Show application audit history (--id)", run: (c) => c.svc.recruitment.applicationAudit(c.reader, idArg(c.opts), pageQuery(c.opts)), show: (d) => auditTable(d) });

def("support:list", { area: "Support", kind: READ, summary: "List support cases (--status, --category, --page)", run: (c) => c.svc.support.list(c.reader, { ...pageQuery(c.opts), category: c.opts.category, mine: c.opts.mine }), show: (d) => pageTable(d, [["Ref", (r) => r.reference], ["Subject", (r) => r.subject], ["Category", (r) => r.category], ["Status", (r) => r.status], ["Priority", (r) => r.priority], ["Assignee", (r) => r.assigned_to?.name], ["Updated", (r) => when(r.updated_at)]]) });
def("support:search", { area: "Support", kind: READ, summary: "Search cases by reference or subject (--q)", run: (c) => c.svc.support.list(c.reader, { ...pageQuery(c.opts), q: c.opts.q }), show: (d) => pageTable(d, [["Ref", (r) => r.reference], ["Subject", (r) => r.subject], ["Category", (r) => r.category], ["Status", (r) => r.status], ["Priority", (r) => r.priority], ["Assignee", (r) => r.assigned_to?.name], ["Updated", (r) => when(r.updated_at)]]) });
def("support:show", { area: "Support", kind: READ, summary: "Show case messages, separate internal notes, and history (--id)", run: (c) => c.svc.support.get(c.reader, idArg(c.opts)) });
def("support:assign", { area: "Support", kind: REMOVE, reason: true, summary: "Assign case to an active admin/owner, or clear with --unassign (--id, --admin-id)", preview: (c) => `Assign support case #${idArg(c.opts)}.`, run: (c) => c.svc.support.assign(c.actor, idArg(c.opts), { adminId: c.opts.unassign ? null : c.opts["admin-id"], reason: c.reason }) });
def("support:respond", { area: "Support", kind: REMOVE, reason: true, summary: "Send a customer-visible response (--id, --message)", preview: (c) => `Send a response to support case #${idArg(c.opts)}.`, run: (c) => c.svc.support.reply(c.actor, idArg(c.opts), { message: c.opts.message, reason: c.reason }) });
def("support:notes", { area: "Support", kind: REMOVE, reason: true, summary: "Add an internal-only case note (--id, --note)", preview: (c) => `Add an internal note to support case #${idArg(c.opts)}.`, run: (c) => c.svc.support.addNote(c.actor, idArg(c.opts), { note: c.opts.note, reason: c.reason }) });
def("support:status", { area: "Support", kind: REMOVE, reason: true, summary: "Transition case status (--id, --status, [--resolution])", preview: (c) => `Change support case #${idArg(c.opts)} to ${c.opts.status || "(missing status)"}.`, run: (c) => c.svc.support.setStatus(c.actor, idArg(c.opts), { status: c.opts.status, reason: c.reason, resolution: c.opts.resolution }) });
def("support:escalate", { area: "Support", kind: REMOVE, reason: true, summary: "Escalate a case and mark urgent (--id)", preview: (c) => `Escalate support case #${idArg(c.opts)}.`, run: (c) => c.svc.support.escalate(c.actor, idArg(c.opts), { reason: c.reason }) });

def("review:list", { area: "Moderation and settings", kind: READ, summary: "List reviews (--state visible|hidden, --vendor-id)", run: (c) => c.svc.marketplace.reviews(c.reader, { state: c.opts.state, vendorId: c.opts["vendor-id"], page: c.opts.page, pageSize: c.opts["page-size"] }), show: (d) => pageTable(d, [["ID", (r) => r.id], ["Business", (r) => r.vendor?.shop_name], ["Customer", (r) => r.user?.name], ["Rating", (r) => r.rating], ["Visibility", (r) => r.hidden_at ? "HIDDEN" : "VISIBLE"], ["Photos", (r) => r.photos.length], ["Created", (r) => when(r.created_at)]]) });
def("review:hide", { area: "Moderation and settings", kind: REMOVE, reason: true, summary: "Hide a review without deleting it (--id)", preview: (c) => `Hide review #${idArg(c.opts)}; its record and photos remain.`, run: (c) => c.svc.marketplace.hideReview(c.actor, idArg(c.opts), c.reason) });
def("review:restore", { area: "Moderation and settings", kind: GRANT, reason: true, summary: "Restore a hidden review (--id)", preview: (c) => `Restore review #${idArg(c.opts)}.`, run: (c) => c.svc.marketplace.restoreReview(c.actor, idArg(c.opts), c.reason) });
def("category:list", { area: "Moderation and settings", kind: READ, summary: "List categories and current listing counts", run: (c) => c.svc.marketplace.categories(c.reader), show: (d) => table(d.categories, [["ID", (r) => r.id], ["Name", (r) => r.name], ["Active", (r) => r.is_active], ["Order", (r) => r.sort_order], ["Active listings", (r) => r.items]]) });
def("category:create", { area: "Moderation and settings", kind: GRANT, reason: true, summary: "Create category (--name, [--description, --sort-order])", preview: (c) => `Create category "${c.opts.name || "(unnamed)"}".`, run: (c) => c.svc.marketplace.createCategory(c.actor, { name: c.opts.name, description: c.opts.description, sortOrder: c.opts["sort-order"], reason: c.reason }, null) });
def("category:update", { area: "Moderation and settings", kind: GRANT, reason: true, summary: "Update category (--id, [--name, --description, --sort-order, --active])", preview: (c) => `Update category #${idArg(c.opts)}.`, run: (c) => c.svc.marketplace.updateCategory(c.actor, idArg(c.opts), { name: c.opts.name, description: c.opts.description, sortOrder: c.opts["sort-order"], reason: c.reason, ...(c.opts.active !== undefined && { isActive: c.opts.active !== "false" }) }, null) });
def("category:disable", { area: "Moderation and settings", kind: REMOVE, reason: true, summary: "Disable a category without deleting it (--id)", preview: (c) => `Disable category #${idArg(c.opts)}.`, run: (c) => c.svc.marketplace.updateCategory(c.actor, idArg(c.opts), { isActive: false, reason: c.reason }, null) });
def("settings:show", { area: "Moderation and settings", kind: READ, summary: "Show all platform settings", run: (c) => { authorizeTerminalOwnerRead(c.reader); return c.svc.settings.list(); } });
def("settings:update", { area: "Moderation and settings", kind: GRANT, reason: true, needKeys: true, summary: "Update an editable setting (--key, --value)", preview: (c) => `Change platform setting ${c.opts.key || "(missing key)"} to ${c.opts.value ?? "(missing value)"}.`, run: (c) => c.svc.settings.update(c.actor, c.opts.key, parseSettingValue(c.opts.value), c.reason) });

def("staff:list", { area: "Business staff", kind: READ, summary: "List members of one business (--business-id)", run: (c) => c.svc.staff.list(c.reader, businessIdArg(c.opts)), show: (d) => table(d.staff, [["ID", (r) => r.id], ["Name", (r) => r.name], ["Email", (r) => r.email], ["Title", (r) => r.title], ["Status", (r) => r.status], ["Permissions", (r) => r.permissions.join(", ")], ["Invited", (r) => when(r.invitedAt)]]) });
def("staff:show", { area: "Business staff", kind: READ, summary: "Show one member scoped to a business (--business-id, --id)", run: (c) => c.svc.staff.get(c.reader, businessIdArg(c.opts), idArg(c.opts)) });
def("staff:invite", { area: "Business staff", kind: GRANT, reason: true, summary: "Invite a customer/vendor to one business (--business-id, --email, --permissions)", preview: (c) => `Invite ${c.show ? c.opts.email : maskEmail(c.opts.email)} to business #${businessIdArg(c.opts)} with business-only permissions: ${list(c.opts.permissions).join(", ")}.`, run: (c) => c.svc.staff.invite(c.actor, businessIdArg(c.opts), { email: c.opts.email, title: c.opts.title, permissions: list(c.opts.permissions) }, c.reason) });
def("staff:permissions", { area: "Business staff", kind: READ, summary: "Show available permissions or one member's grants (--business-id, [--id])", run: (c) => c.opts.id ? c.svc.staff.get(c.reader, businessIdArg(c.opts), idArg(c.opts)) : c.svc.staff.list(c.reader, businessIdArg(c.opts)) });
def("staff:permissions:update", { area: "Business staff", kind: GRANT, reason: true, summary: "Replace a member's business-scoped permissions (--business-id, --id, --permissions)", preview: (c) => `Replace permissions for team member #${idArg(c.opts)} in business #${businessIdArg(c.opts)}. No platform permissions are affected.`, run: (c) => c.svc.staff.updatePermissions(c.actor, businessIdArg(c.opts), idArg(c.opts), list(c.opts.permissions), c.reason) });
def("staff:suspend", { area: "Business staff", kind: REMOVE, ownerAuthorization: true, reason: true, summary: "Suspend membership in this business only (--business-id, --id)", preview: (c) => `Suspend member #${idArg(c.opts)} in business #${businessIdArg(c.opts)} only.`, run: (c) => c.svc.staff.suspend(c.actor, businessIdArg(c.opts), idArg(c.opts), c.reason) });
def("staff:reinstate", { area: "Business staff", kind: GRANT, reason: true, summary: "Reinstate a suspended membership (--business-id, --id)", preview: (c) => `Reinstate member #${idArg(c.opts)} in business #${businessIdArg(c.opts)}.`, run: (c) => c.svc.staff.reinstate(c.actor, businessIdArg(c.opts), idArg(c.opts), c.reason) });
def("staff:remove", { area: "Business staff", kind: REMOVE, ownerAuthorization: true, reason: true, summary: "Remove a member or revoke their invitation without deleting history (--business-id, --id)", preview: (c) => `Remove member #${idArg(c.opts)} from business #${businessIdArg(c.opts)}; retain the membership history.`, run: (c) => c.svc.staff.remove(c.actor, businessIdArg(c.opts), idArg(c.opts), c.reason) });
def("staff:sessions:revoke", { area: "Business staff", kind: REMOVE, ownerAuthorization: true, reason: true, summary: "End an active member's account sessions (--business-id, --id)", preview: (c) => `End the active member's sessions for business #${businessIdArg(c.opts)}.`, run: (c) => c.svc.staff.endSessions(c.actor, businessIdArg(c.opts), idArg(c.opts), c.reason) });

function auditTable(d) {
  return `${table(d.items, [["ID", (r) => r.id], ["When (UTC)", (r) => when(r.at)], ["Action", (r) => r.action], ["Actor", (r) => r.actorLabel || r.actorRole], ["Target", (r) => (r.targetType ? `${r.targetType} ${r.targetId}` : "")], ["Reason", (r) => r.reason || ""]])}\n  Page ${d.page}/${d.pages}, ${d.total} total`;
}

async function describeCustomer(c) {
  const { customer: u } = await c.svc.customers.get(c.reader, idArg(c.opts));
  return `Customer #${u.id}: ${u.name} <${c.show ? u.email : maskEmail(u.email)}>, status ${u.status}, ${u.orders} order(s).`;
}
async function describeBusiness(c) {
  const { business: b } = await c.svc.vendors.get(c.reader, idArg(c.opts));
  return `Business #${b.id}: ${b.shopName} (owner ${b.owner.name} <${c.show ? b.owner.email : maskEmail(b.owner.email)}>), approval ${b.approvalStatus}, ${b.verification}, business ${b.businessSuspended ? "SUSPENDED" : "active"}, account ${b.owner.accountSuspended ? "SUSPENDED" : "active"}.`;
}
async function describeAdmin(c) {
  const { admin: a } = await c.svc.admins.get(c.reader, idArg(c.opts));
  return `Administrator #${a.id}: ${a.name} <${c.show ? a.email : maskEmail(a.email)}>, status ${a.status}, responsibilities ${a.responsibilities.map((r) => r.key).join(", ") || "none"}.`;
}

// ── Running ──
// Synchronization (src/sync/*). Owner-only on both sides (D-4 a); every change needs the
// Owner's current authenticator code (D-10 b). Run on the machine named in each summary.
const SYNC = "Synchronization";
const strArg = (opts, flag, what) => {
  const v = opts[flag];
  if (v === undefined || v === true || !String(v).trim()) throw new CliError(`Give ${what}: --${flag} <value>.`);
  return String(v).trim();
};
const syncPage = (q) => ({ page: q.page, pageSize: q["page-size"], status: q.status, all: q.all === true });
const pkgCols = [["Manifest", (r) => r.manifestId], ["Type", (r) => r.type], ["Status", (r) => r.status], ["Entries", (r) => r.entityCount], ["Submitted by", (r) => dash(r.submittedBy)], ["Assembled", (r) => at(r.assembledAt)], ["Signed by", (r) => r.signedBy?.slice(0, 16)]];
const nextLine = (d) => (d?.next ? `\n  Next: ${d.next}` : "");
const keyForPeer = (k) => ({ purpose: k.purpose, environment: k.environment, fingerprint: k.fingerprint, keyToInstallOnPeer: k.publicKey, status: k.status });
def("sync:status", { area: SYNC, kind: READ, summary: "Synchronization overview: role, outbox, packages, checkpoints, keys and what needs attention", run: (c) => c.svc.sync.status.overview(c.reader) });
def("sync:key:list", { area: SYNC, kind: READ, summary: "This environment's own keys and the installed peer keys (fingerprints, status)", run: async (c) => { const d = await c.svc.sync.keys.list(c.reader); return { syncRole: d.syncRole, keys: d.keys.map((k) => ({ id: k.id, ownership: k.ownership, ...keyForPeer(k), createdAt: k.createdAt })) }; }, show: (d) => table(d.keys, [["ID", (r) => r.id], ["Whose", (r) => r.ownership], ["Environment", (r) => r.environment], ["Purpose", (r) => r.purpose], ["Status", (r) => r.status], ["Fingerprint", (r) => r.fingerprint], ["Created", (r) => at(r.createdAt)]]) });
def("sync:key:generate", { area: SYNC, kind: GRANT, reason: true, summary: "Create this environment's key (--purpose SIGNING | SEALING; SEALING offline only). Rotates the previous one", preview: (c) => `Create a new ${strArg(c.opts, "purpose", "the purpose (SIGNING or SEALING)").toUpperCase()} key for this environment. An existing active key of that purpose is retired; the other side must install the new public key.`, run: async (c) => { const r = await c.svc.sync.keys.generate(c.actor, { purpose: strArg(c.opts, "purpose", "the purpose").toUpperCase(), reason: c.reason }); return { key: keyForPeer(r.key), retiredFingerprint: r.retired?.fingerprint ?? null, next: r.next }; }, show: (d) => `  Fingerprint: ${d.key.fingerprint}\n  Key to install on the other side: ${d.key.keyToInstallOnPeer}${nextLine(d)}\n  Read the fingerprint aloud to the other Owner; they type it when installing.` });
def("sync:key:install", { area: SYNC, kind: GRANT, reason: true, summary: "Install the other environment's public key after comparing its fingerprint (--environment, --purpose, --key, --fingerprint)", preview: (c) => `Trust the ${strArg(c.opts, "environment", "the environment (PRODUCTION or OFFLINE)").toUpperCase()} ${strArg(c.opts, "purpose", "the purpose").toUpperCase()} key with fingerprint ${strArg(c.opts, "fingerprint", "the fingerprint the other Owner read to you")}. Packages signed by it will be accepted here.`, run: async (c) => { const r = await c.svc.sync.keys.installPeer(c.actor, { environment: strArg(c.opts, "environment", "the environment").toUpperCase(), purpose: strArg(c.opts, "purpose", "the purpose").toUpperCase(), publicKey: strArg(c.opts, "key", "the key the other side printed"), fingerprint: strArg(c.opts, "fingerprint", "the fingerprint"), reason: c.reason }); return { installed: keyForPeer(r.key), retiredFingerprint: r.retired?.fingerprint ?? null }; } });
def("sync:key:revoke", { area: SYNC, kind: GRANT, reason: true, summary: "Revoke a key at once (loss or compromise): packages it signed are refused from now on (--id)", preview: (c) => `Revoke synchronization key #${idArg(c.opts)}. This cannot be undone.`, run: async (c) => { const r = await c.svc.sync.keys.revoke(c.actor, { id: idArg(c.opts), reason: c.reason }); return { revoked: keyForPeer(r.key), next: r.next }; } });
def("sync:full:prepare", { area: SYNC, kind: GRANT, reason: true, summary: "OFFLINE, once before the first full import: keep rows created here as local-only drafts (D-6)", preview: async (c) => (await c.svc.sync.importer.preparePreview(c.reader)).effect, run: (c) => c.svc.sync.importer.prepare(c.actor, { reason: c.reason }) });
def("sync:request", { area: SYNC, kind: GRANT, reason: true, summary: "OFFLINE: write a signed incremental request (your checkpoints) to carry to Production", preview: () => "Write a signed incremental-synchronization request into the sync folder.", run: (c) => c.svc.sync.extract.createIncrementalRequest(c.actor, { reason: c.reason }), show: (d) => `  Request: ${d.requestId}\n  Folder: ${d.path}${nextLine(d)}` });
def("sync:extract", { area: SYNC, kind: GRANT, reason: true, summary: "PRODUCTION: write a sealed, signed package for the offline workspace (--type FULL, or --type INCREMENTAL --request <folder>)", preview: (c) => `Extract a ${strArg(c.opts, "type", "the type (FULL or INCREMENTAL)").toUpperCase()} package: approved businesses, their menus, categories, collections, orders and reviews, and the customer/vendor accounts they reference (no passwords, 2FA or tokens). Sealed to the installed offline key.`, run: (c) => c.svc.sync.extract.extract(c.actor, { type: strArg(c.opts, "type", "the type").toUpperCase(), requestPath: c.opts.request && c.opts.request !== true ? String(c.opts.request) : null, reason: c.reason }), show: (d) => `  Package: ${d.manifestId} (${d.packageType}, sealed)\n  Folder: ${d.path}\n  Records: ${counts(d.counts)}${nextLine(d)}` });
def("sync:import:preview", { area: SYNC, kind: READ, summary: "OFFLINE: verify a package and show what it holds, without importing (--path <folder>)", run: (c) => c.svc.sync.importer.importPreview(c.reader, { path: strArg(c.opts, "path", "the package folder") }) });
def("sync:import", { area: SYNC, kind: GRANT, reason: true, summary: "OFFLINE: verify, decrypt and import a Production package (--path <folder>)", preview: async (c) => { const p = await c.svc.sync.importer.importPreview(c.reader, { path: strArg(c.opts, "path", "the package folder") }); return `Import ${p.packageType} package ${p.manifestId} (signature verified, ${p.alreadyImported ? "ALREADY IMPORTED: nothing will change" : "not yet imported"}). Records: ${counts(p.counts)}; deletions: ${p.deletions}.`; }, run: (c) => c.svc.sync.importer.importPackage(c.actor, { path: strArg(c.opts, "path", "the package folder"), reason: c.reason }) });
def("sync:errors", { area: SYNC, kind: READ, summary: "OFFLINE: unresolved import issues (deferred, failed, protected removals) (--all, --page)", run: (c) => c.svc.sync.status.importErrors(c.reader, syncPage(c.opts)), show: (d, c) => `${grid(d.items, [["ID", (r) => r.id], ["Kind", (r) => r.kind], ["Entity", (r) => r.entityType], ["Ref", (r) => dash(r.syncRef)], ["Problem", (r) => r.message], ["Attempts", (r) => r.attempts], ["Resolved", (r) => at(r.resolvedAt)]], c)}\n  Page ${d.page}/${d.pages}, ${d.total} total` });
def("sync:error:resolve", { area: SYNC, kind: GRANT, reason: true, summary: "OFFLINE: mark an import issue resolved after fixing its cause (--id, --resolution)", preview: (c) => `Mark import issue #${idArg(c.opts)} resolved.`, run: (c) => c.svc.sync.importer.resolveError(c.actor, { id: idArg(c.opts), resolution: c.opts.resolution === true ? undefined : c.opts.resolution, reason: c.reason }) });
def("sync:outbox", { area: SYNC, kind: READ, summary: "OFFLINE: local changes waiting for or sent to Production (--status PENDING|PACKAGED|SUBMITTED|ACCEPTED|REJECTED|FAILED)", run: (c) => c.svc.sync.status.outbox(c.reader, syncPage(c.opts)), show: (d, c) => `${grid(d.items, [["ID", (r) => r.id], ["Entity", (r) => r.entityType], ["Change", (r) => r.operation], ["Status", (r) => r.status], ["By", (r) => r.actor], ["Captured", (r) => at(r.capturedAt)], ["Package", (r) => dash(r.manifestId)], ["Outcome", (r) => dash(r.outcome)]], c)}\n  Page ${d.page}/${d.pages}, ${d.total} total` });
def("sync:packages", { area: SYNC, kind: READ, summary: "Packages on this side and their lifecycle status (--page)", run: (c) => c.svc.sync.status.packages(c.reader, syncPage(c.opts)), show: (d, c) => `${grid(d.items, pkgCols, c)}\n  Page ${d.page}/${d.pages}, ${d.total} total` });
def("sync:package:show", { area: SYNC, kind: READ, summary: "One package: lifecycle, entries and receipt (--manifest <id>)", run: (c) => c.svc.sync.status.packageDetail(c.reader, strArg(c.opts, "manifest", "the manifest id")) });
def("sync:submit:preview", { area: SYNC, kind: READ, summary: "OFFLINE: what the next submission would contain", run: (c) => c.svc.sync.submission.assemblePreview(c.reader) });
def("sync:submit:assemble", { area: SYNC, kind: GRANT, reason: true, summary: "OFFLINE: package all pending local changes into a signed submission", preview: async (c) => { const p = await c.svc.sync.submission.assemblePreview(c.reader); return `Package ${p.pendingEntries} pending change(s): ${counts(p.byType)}.`; }, run: (c) => c.svc.sync.submission.assemble(c.actor, { reason: c.reason }), show: (d) => `  Package: ${d.package.manifestId} (${d.package.entityCount} entries, ${d.files} image file(s))${nextLine(d)}` });
def("sync:package:export", { area: SYNC, kind: GRANT, reason: true, summary: "OFFLINE: copy a submission to the transfer medium and verify the copy (--manifest, --to <folder>)", preview: (c) => `Copy package ${strArg(c.opts, "manifest", "the manifest id")} to ${strArg(c.opts, "to", "the destination folder")} and verify the copy.`, run: (c) => c.svc.sync.submission.exportPackage(c.actor, { manifestId: strArg(c.opts, "manifest", "the manifest id"), to: strArg(c.opts, "to", "the destination folder"), reason: c.reason }) });
def("sync:package:transfer", { area: SYNC, kind: GRANT, reason: true, summary: "OFFLINE: record that the submission was handed to Production (--manifest)", preview: (c) => `Record that package ${strArg(c.opts, "manifest", "the manifest id")} was delivered to Production. After this it can no longer be abandoned.`, run: (c) => c.svc.sync.submission.transfer(c.actor, { manifestId: strArg(c.opts, "manifest", "the manifest id"), reason: c.reason }) });
def("sync:package:abandon", { area: SYNC, kind: GRANT, reason: true, summary: "OFFLINE: abandon an assembled/exported submission; its changes return to pending (--manifest)", preview: (c) => `Abandon package ${strArg(c.opts, "manifest", "the manifest id")}. Its changes go back to the pending outbox.`, run: (c) => c.svc.sync.submission.abandon(c.actor, { manifestId: strArg(c.opts, "manifest", "the manifest id"), reason: c.reason }) });
def("sync:package:receive", { area: SYNC, kind: GRANT, reason: true, summary: "PRODUCTION: verify and record an offline submission; nothing is applied yet (--path <folder>)", preview: (c) => `Verify the submission in ${strArg(c.opts, "path", "the package folder")} (signature, hashes, allowed fields). Nothing is applied by this step.`, run: (c) => c.svc.sync.submission.receive(c.actor, { path: strArg(c.opts, "path", "the package folder"), reason: c.reason }) });
def("sync:package:review", { area: SYNC, kind: READ, summary: "PRODUCTION: the entries of a received submission, before applying (--manifest)", run: (c) => c.svc.sync.submission.review(c.reader, { manifestId: strArg(c.opts, "manifest", "the manifest id") }), show: (d, c) => `${grid(d.entries, [["Entry", (r) => r.outboxEntryId], ["Entity", (r) => r.entityType], ["Change", (r) => r.operation], ["Name", (r) => dash(r.name)], ["Offline actor", (r) => dash(r.origin?.actor_label || r.origin?.actor_role)]], c)}\n  ${d.note}` });
def("sync:package:apply", { area: SYNC, kind: GRANT, reason: true, summary: "PRODUCTION: validate each entry under Production's rules, apply what passes, write the signed receipt (--manifest)", preview: (c) => `Apply submission ${strArg(c.opts, "manifest", "the manifest id")}. New businesses are created as PENDING approval and collections as drafts; anything that fails Production's rules is rejected, not forced.`, run: (c) => c.svc.sync.submission.apply(c.actor, { manifestId: strArg(c.opts, "manifest", "the manifest id"), reason: c.reason }), show: (d) => `  Package ${d.package.manifestId}: ${d.package.status}\n${table(d.receipt.entries, [["Entry", (r) => r.outbox_entry_id], ["Change", (r) => r.operation], ["Outcome", (r) => r.outcome], ["Reason", (r) => dash(r.reason_code)], ["Production id", (r) => dash(r.production_id)]])}\n  Receipt: ${d.receiptPath}${nextLine(d)}` });
def("sync:package:confirm", { area: SYNC, kind: GRANT, reason: true, summary: "OFFLINE: read Production's signed receipt and update the outbox (--receipt <folder>)", preview: (c) => `Read the receipt in ${strArg(c.opts, "receipt", "the receipt folder")} and record Production's decision for each change.`, run: (c) => c.svc.sync.submission.confirm(c.actor, { receiptPath: strArg(c.opts, "receipt", "the receipt folder"), reason: c.reason }) });
def("sync:outbox:requeue", { area: SYNC, kind: GRANT, reason: true, summary: "OFFLINE: send a REJECTED or FAILED change again after correcting it (--id)", preview: (c) => `Put outbox entry #${idArg(c.opts)} back in the pending queue.`, run: (c) => c.svc.sync.submission.requeue(c.actor, { id: idArg(c.opts), reason: c.reason }) });

// ── Operations: storage, backup, monitoring, investigations, offline, diagnostics ──
// Same registry, same safety pipeline as every other command. `guide` adds operation guidance
// shown by `help <command>` and the interactive menu; anything not given is derived (guidance()).
const OPS = { storage: "Storage & files", backup: "Backup & recovery", monitor: "Monitoring", inv: "Investigations", offline: "Offline operations", diag: "Diagnostics" };
const optArg = (o, f) => (o[f] === undefined || o[f] === true ? undefined : String(o[f]));
const opsPage = (o) => ({ page: o.page, pageSize: o["page-size"], status: o.status, q: o.q, rule: o.rule, subject: o.subject, area: o.area });
const bytes = (n) => (n == null ? NONE : n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : `${(n / 1048576).toFixed(1)} MB`);
const pageLine = (d) => `\n  Page ${d.page}/${d.pages}, ${d.total} total`;
const areaOpt = (o) => strArg(o, "area", "the storage area (PUBLIC_UPLOADS, PRIVATE_DOCUMENTS, SYNC_PACKAGES, BACKUPS, RUNTIME)").toUpperCase();

def("storage:usage", { area: OPS.storage, kind: READ, summary: "Storage use per area (public images, private documents, sync packages, backups, runtime), quotas, growth", run: (c) => c.svc.ops.storage.usage(c.reader), show: (d, c) => `  Environment: ${d.environment} · storage folder ${d.storageRoot} · total ${bytes(d.totalBytes)}${d.disk ? ` · disk free ${bytes(d.disk.freeBytes)} of ${bytes(d.disk.totalBytes)}` : ""}\n${grid(d.areas, [["Area", (r) => r.area], ["Files", (r) => r.files], ["Used", (r) => bytes(r.bytes)], ["Quota", (r) => (r.quota ? bytes(r.quota.limitBytes) : "none")], ["% used", (r) => dash(r.percentOfQuota)], ["State", (r) => r.state], ["Retention", (r) => (r.quota?.retentionDays ? `${r.quota.retentionDays} d` : NONE)], ["Added 7 d", (r) => bytes(r.growth.last7Days)]], c)}` });
def("storage:files", { area: OPS.storage, kind: READ, summary: "Files of one area and why each is kept (--area, --status REFERENCED|PROTECTED|ORPHANED|EXPIRED, --q, --page)", run: (c) => c.svc.ops.storage.files(c.reader, { ...opsPage(c.opts), area: areaOpt(c.opts) }), show: (d, c) => `  ${d.area}: ${Object.entries(d.counts).map(([k, v]) => `${k} ${v}`).join(", ") || "no files"}\n${grid(d.items, [["File", (r) => r.file], ["Size", (r) => bytes(r.bytes)], ["Modified", (r) => at(r.modifiedAt)], ["Status", (r) => r.status], ["Why", (r) => r.why]], c)}${pageLine(d)}` });
def("storage:integrity", { area: OPS.storage, kind: READ, summary: "Check files are what they claim (image/PDF signatures, synchronized image hashes, package hashes, backup checksums) (--area)", run: (c) => c.svc.ops.storage.verifyIntegrity(c.reader, { area: areaOpt(c.opts) }), show: (d) => `  ${d.area}: ${d.checked} checked, ${d.problems.length} problem(s)\n${table(d.problems, [["File", (r) => r.file], ["Problem", (r) => r.problem]])}` });
def("storage:quota:set", { area: OPS.storage, kind: GRANT, reason: true, summary: "Set an area's quota, warning level and retention (--area, --limit-mb, --warn-percent, --retention-days)", guide: { changes: "The quota of one storage area (before and after are audited).", risk: "Too low a quota refuses new uploads, packages or backups in that area until space is freed. Reversible: set it again or storage:quota:remove." }, preview: (c) => `Set the ${areaOpt(c.opts)} quota to ${strArg(c.opts, "limit-mb", "the limit in MB")} MB (warning at ${optArg(c.opts, "warn-percent") ?? 80}%, retention ${optArg(c.opts, "retention-days") ? `${c.opts["retention-days"]} days` : "none"}).`, run: (c) => c.svc.ops.storage.setQuota(c.actor, { area: areaOpt(c.opts), limitBytes: Math.round(Number(strArg(c.opts, "limit-mb", "the limit in MB")) * 1048576), warnPercent: optArg(c.opts, "warn-percent") ?? 80, retentionDays: optArg(c.opts, "retention-days") ?? null, reason: c.reason }) });
def("storage:quota:remove", { area: OPS.storage, kind: GRANT, reason: true, summary: "Remove an area's quota: no limit, no retention policy (--area)", preview: (c) => `Remove the quota of ${areaOpt(c.opts)}: no limit and no retention policy.`, run: (c) => c.svc.ops.storage.removeQuota(c.actor, { area: areaOpt(c.opts), reason: c.reason }) });
def("storage:cleanup:preview", { area: OPS.storage, kind: READ, summary: "What a cleanup of one area would move to quarantine, and what is kept and why (--area)", run: (c) => c.svc.ops.storage.cleanupPreview(c.reader, { area: areaOpt(c.opts) }), show: (d, c) => `  ${d.note ?? d.effect}\n  Kept: ${Object.entries(d.kept || {}).map(([k, v]) => `${k} ${v}`).join(", ") || NONE}\n${grid(d.candidates, [["File", (r) => r.file], ["Size", (r) => bytes(r.bytes)], ["Status", (r) => r.status], ["Why", (r) => r.why]], c)}` });
def("storage:cleanup", { area: OPS.storage, kind: GRANT, reason: true, summary: "Move orphaned / expired files of one area to quarantine; recoverable (--area)", guide: { changes: "Moves exactly the previewed files to storage/quarantine/<batch>. Files referenced by records, pending submissions, open sync errors, evidence, audit entries, active packages, protected backups or the latest verified backup are never touched.", risk: "Recoverable with storage:quarantine:restore until the batch is purged. If the set of files changed after the preview, nothing moves.", next: "Check the site, then storage:quarantine:purge the batch once sure." }, preview: async (c) => { const p = await c.svc.ops.storage.cleanupPreview(c.reader, { area: areaOpt(c.opts) }); c.cleanupToken = p.token; return `${p.note ?? p.effect}\n${p.candidates.slice(0, 20).map((f) => `  - ${f.file} (${f.status}: ${f.why})`).join("\n")}${p.candidates.length > 20 ? `\n  … and ${p.candidates.length - 20} more` : ""}`; }, run: (c) => c.svc.ops.storage.cleanup(c.actor, { area: areaOpt(c.opts), token: c.cleanupToken, reason: c.reason }) });
def("storage:quarantine", { area: OPS.storage, kind: READ, summary: "Cleanup batches waiting in quarantine", run: (c) => c.svc.ops.storage.quarantine(c.reader), show: (d) => table(d.batches, [["Batch", (r) => r.batch], ["Area", (r) => r.area], ["Files", (r) => r.files], ["Size", (r) => bytes(r.bytes)], ["Moved", (r) => at(r.movedAt)], ["By", (r) => r.by]]) });
def("storage:quarantine:restore", { area: OPS.storage, kind: GRANT, reason: true, summary: "Put a cleanup batch back where it was (--batch)", preview: (c) => `Restore quarantine batch ${strArg(c.opts, "batch", "the batch id")} to its original folder.`, run: (c) => c.svc.ops.storage.restoreQuarantine(c.actor, { batch: strArg(c.opts, "batch", "the batch id"), reason: c.reason }) });
def("storage:quarantine:purge", { area: OPS.storage, kind: GRANT, reason: true, summary: "PERMANENTLY delete a quarantine batch (--batch)", guide: { risk: "Irreversible: the files are deleted from disk." }, preview: (c) => `PERMANENTLY delete quarantine batch ${strArg(c.opts, "batch", "the batch id")}. This cannot be undone.`, run: (c) => c.svc.ops.storage.purgeQuarantine(c.actor, { batch: strArg(c.opts, "batch", "the batch id"), reason: c.reason }) });

const backupCols = [["ID", (r) => r.id], ["File", (r) => r.file], ["Kind", (r) => r.kind], ["Status", (r) => r.status], ["Size", (r) => bytes(r.sizeBytes)], ["Created", (r) => at(r.createdAt)], ["Verified", (r) => at(r.verifiedAt)], ["Protected", (r) => yes(r.protected)]];
const checksTable = (d) => table(d.checks || [], [["Check", (r) => r.check], ["Result", (r) => (r.ok ? "OK" : "FAILED")], ["Detail", (r) => r.detail]]);
def("backup:list", { area: OPS.backup, kind: READ, summary: "Backups of this database, newest first, and the latest verified one (--page)", run: (c) => c.svc.ops.backup.list(c.reader, opsPage(c.opts)), show: (d, c) => `  Environment: ${d.environment}${d.available ? "" : " (backups are for local databases only)"} · latest verified: ${d.latestVerified ? `#${d.latestVerified.id} ${at(d.latestVerified.createdAt)}` : "none"}\n${grid(d.items, backupCols, c)}${pageLine(d)}` });
def("backup:create", { area: OPS.backup, kind: GRANT, reason: true, summary: "LOCAL databases only: back up this database (pg_dump custom format) and verify it", guide: { why: "A verified backup is the way back after a mistake, a failed migration or a broken disk.", changes: "Writes <name>.dump and <name>.dump.json to storage/backups and records them. The database itself is not changed.", risk: "None to data. Uses disk space (BACKUPS quota).", next: "Keep a copy of important backups off this computer." }, preview: () => "Back up the whole database this process uses, then verify the file (checksum, readability, identity, PostgreSQL and migration compatibility).", run: (c) => c.svc.ops.backup.create(c.actor, { reason: c.reason }), show: (d) => `  Backup #${d.backup.id} ${d.backup.file}: ${d.backup.status} (${bytes(d.backup.sizeBytes)})\n${checksTable(d.verification)}` });
def("backup:verify", { area: OPS.backup, kind: GRANT, reason: true, summary: "Re-check a backup: checksum, readability, identity, PostgreSQL and migration compatibility (--id)", guide: { changes: "The backup's verification status (and an audit entry).", risk: "None." }, preview: (c) => `Verify backup #${idArg(c.opts)}; its status is updated and the check is audited.`, run: (c) => c.svc.ops.backup.verify(c.actor, { id: idArg(c.opts) }), show: (d) => `  Backup #${d.backup.id}: ${d.status}\n${checksTable(d)}` });
def("backup:protect", { area: OPS.backup, kind: GRANT, reason: true, summary: "Protect a backup from retention cleanup, or --off to unprotect (--id)", preview: (c) => `${c.opts.off ? "Unprotect" : "Protect"} backup #${idArg(c.opts)}.`, run: (c) => c.svc.ops.backup.setProtected(c.actor, { id: idArg(c.opts), protect: !c.opts.off, reason: c.reason }) });
def("backup:restore:preview", { area: OPS.backup, kind: READ, summary: "What a restore would do, compatibility, and whether it is allowed (--id)", run: (c) => c.svc.ops.backup.restorePreview(c.reader, { id: idArg(c.opts) }) });
def("backup:restore", { area: OPS.backup, kind: GRANT, reason: true, summary: "LOCAL only: replace this database with a verified backup after a safety backup (--id, --confirm-database)", guide: { why: "Return a local workspace or test database to an earlier verified state.", changes: "EVERY table of the target database is replaced by the backup in one transaction. A verified SAFETY backup is taken first; backup history is carried over.", risk: "Changes made after the backup are lost (recoverable from the safety backup). Refused for Production, unknown or remote databases, unverified or incompatible backups, cross-environment restores, and while an IsokoHub server is running on the target.", next: "Start the server again and check offline:status / system:diagnostics." }, preview: async (c) => { const p = await c.svc.ops.backup.restorePreview(c.reader, { id: idArg(c.opts) }); return [`Restore backup #${p.backup.id} (${p.backup.file}${p.source ? `, ${p.source.environment}/${p.source.database}` : ""}, ${at(p.backup.createdAt)})`, `into ${p.target ? `${p.target.environment}/${p.target.database} on ${p.target.host}:${p.target.port}` : NONE}.`, `Migrations: ${p.migrationCompatibility.explain}`, p.impact, p.recovery, p.canRestore ? "Allowed." : `REFUSED: ${p.blockers.join(" ")}`].join("\n"); }, run: (c) => c.svc.ops.backup.restore(c.actor, { id: idArg(c.opts), confirmDatabase: optArg(c.opts, "confirm-database"), reason: c.reason }) });

def("monitor:overview", { area: OPS.monitor, kind: READ, summary: "Rules by stage, open alerts, investigations, pending enforcement and appeals", run: (c) => c.svc.ops.monitoring.overview(c.reader) });
def("monitor:rules", { area: OPS.monitor, kind: READ, summary: "Monitoring rules, their stage (OBSERVATION → SHADOW → REVIEW → ACTIVE, or RETIRED) and settings", run: (c) => c.svc.ops.monitoring.rules(c.reader), show: (d, c) => `${d.initialized ? "" : "  Rules are created by the first monitor:evaluate.\n"}${grid(d.rules, [["Rule", (r) => r.key], ["Stage", (r) => r.stage], ["Severity", (r) => r.severity], ["Settings", (r) => fmt(r.params)], ["Signals", (r) => r.signals], ["Alerts", (r) => r.alerts], ["Last run", (r) => at(r.lastEvaluatedAt)]], c)}` });
def("monitor:evaluate", { area: OPS.monitor, kind: GRANT, reason: true, summary: "Run every non-retired rule now; records signals (alerts only for REVIEW/ACTIVE rules)", guide: { why: "Monitoring runs only when asked: there is no background polling.", changes: "New signals (one per subject per rule window) and, for REVIEW/ACTIVE rules, alerts. Nothing is enforced.", risk: "None: observation only." }, preview: () => "Evaluate all monitoring rules once.", run: (c) => c.svc.ops.monitoring.evaluate(c.actor, { reason: c.reason }), show: (d) => table(d.rules, [["Rule", (r) => r.rule], ["Stage", (r) => r.stage], ["Findings", (r) => r.findings], ["New signals", (r) => r.newSignals], ["New alerts", (r) => r.newAlerts]]) });
def("monitor:rule:stage", { area: OPS.monitor, kind: GRANT, reason: true, summary: "Move a rule one stage forward, demote it, or RETIRE it (--rule, --stage)", guide: { risk: "Promotion is never automatic. ACTIVE rules can lead to enforcement, but only through an investigation and the Owner's approval. Reversible: demote or retire." }, preview: (c) => `Move rule ${strArg(c.opts, "rule", "the rule key")} to ${strArg(c.opts, "stage", "the stage").toUpperCase()}.`, run: (c) => c.svc.ops.monitoring.setStage(c.actor, { key: strArg(c.opts, "rule", "the rule key"), stage: strArg(c.opts, "stage", "the stage"), reason: c.reason }) });
def("monitor:rule:params", { area: OPS.monitor, kind: GRANT, reason: true, summary: "Calibrate a rule's thresholds (--rule, --set count=3,days=30)", preview: (c) => `Change the settings of ${strArg(c.opts, "rule", "the rule key")} to ${strArg(c.opts, "set", "the settings, e.g. count=3")}.`, run: (c) => c.svc.ops.monitoring.setParams(c.actor, { key: strArg(c.opts, "rule", "the rule key"), params: Object.fromEntries(strArg(c.opts, "set", "the settings").split(",").map((kv) => kv.split("=").map((x) => x.trim()))), reason: c.reason }) });
def("monitor:signals", { area: OPS.monitor, kind: READ, summary: "Recorded signals (--rule, --subject, --page)", run: (c) => c.svc.ops.monitoring.signals(c.reader, opsPage(c.opts)), show: (d, c) => `${grid(d.items, [["ID", (r) => r.id], ["Rule", (r) => r.rule], ["Stage", (r) => r.stage], ["Subject", (r) => r.subject], ["Summary", (r) => r.summary], ["Seen", (r) => at(r.observedAt)], ["Alert", (r) => dash(r.alert?.status)]], c)}${pageLine(d)}` });
def("monitor:alerts", { area: OPS.monitor, kind: READ, summary: "Alerts (--status OPEN|ACKNOWLEDGED|DISMISSED|ESCALATED, --page)", run: (c) => c.svc.ops.monitoring.alerts(c.reader, opsPage(c.opts)), show: (d, c) => `${grid(d.items, [["ID", (r) => r.id], ["Rule", (r) => r.rule], ["Severity", (r) => r.severity], ["Status", (r) => r.status], ["Subject", (r) => r.subject], ["Summary", (r) => r.summary], ["Investigation", (r) => dash(r.investigation)]], c)}${pageLine(d)}` });
def("monitor:alert:handle", { area: OPS.monitor, kind: GRANT, reason: true, summary: "Acknowledge or dismiss an alert (--id, --action acknowledge|dismiss, --note)", preview: (c) => `${strArg(c.opts, "action", "acknowledge or dismiss")} alert #${idArg(c.opts)}.`, run: (c) => c.svc.ops.monitoring.handleAlert(c.actor, { id: idArg(c.opts), action: strArg(c.opts, "action", "the action"), note: optArg(c.opts, "note"), reason: c.reason }) });

const invArg = (o) => strArg(o, "ref", "the investigation reference (INV-YYYY-NNNN) or id");
def("investigation:list", { area: OPS.inv, kind: READ, summary: "Investigations (--status OPEN|IN_REVIEW|FINDINGS_RECORDED|CLOSED, --q, --page)", run: (c) => c.svc.ops.monitoring.listInvestigations(c.reader, opsPage(c.opts)), show: (d, c) => `${grid(d.items, [["Reference", (r) => r.reference], ["Title", (r) => r.title], ["Subject", (r) => r.subject], ["Status", (r) => r.status], ["Outcome", (r) => dash(r.outcome)], ["Evidence", (r) => r.evidence], ["Assigned", (r) => dash(r.assignedTo)], ["Opened", (r) => at(r.openedAt)]], c)}${pageLine(d)}` });
def("investigation:show", { area: OPS.inv, kind: READ, summary: "One investigation: alerts, evidence (with integrity check), enforcement, appeals (--ref, [--evidence <id>] for one evidence item in full)", run: (c) => c.svc.ops.monitoring.getInvestigation(c.reader, { investigation: invArg(c.opts) }) });
def("investigation:open", { area: OPS.inv, kind: GRANT, reason: true, summary: "Open an investigation (--title, --subject-type, --subject-id, --alerts 1,2, --assign)", guide: { changes: "A new investigation (INV-YYYY-NNNN); the listed alerts are escalated; the signals and a snapshot of the subject are preserved as evidence." }, preview: (c) => `Open investigation "${strArg(c.opts, "title", "a title")}" about ${strArg(c.opts, "subject-type", "the subject type (User, Vendor, Review, …)")} ${optArg(c.opts, "subject-id") ?? ""}${c.opts.alerts ? ` with alerts ${c.opts.alerts}` : ""}.`, run: (c) => c.svc.ops.monitoring.openInvestigation(c.actor, { title: strArg(c.opts, "title", "a title"), subjectType: strArg(c.opts, "subject-type", "the subject type"), subjectId: optArg(c.opts, "subject-id"), alertIds: list(c.opts.alerts), assignedTo: optArg(c.opts, "assign"), reason: c.reason }) });
def("investigation:note", { area: OPS.inv, kind: GRANT, reason: true, summary: "Add a note to the evidence; append-only (--ref, --note)", preview: (c) => `Add a note to ${invArg(c.opts)}. Evidence can never be edited or deleted.`, run: (c) => c.svc.ops.monitoring.addNote(c.actor, { investigation: invArg(c.opts), note: strArg(c.opts, "note", "the note"), reason: c.reason }) });
def("investigation:evidence:audit", { area: OPS.inv, kind: GRANT, reason: true, summary: "Preserve the subject's audit trail (up to 500 entries) as evidence (--ref)", preview: (c) => `Copy the audit trail of ${invArg(c.opts)}'s subject into its evidence.`, run: (c) => c.svc.ops.monitoring.collectAuditEvidence(c.actor, { investigation: invArg(c.opts), reason: c.reason }) });
def("investigation:assign", { area: OPS.inv, kind: GRANT, reason: true, summary: "Assign an investigation (--ref, --to; leave --to out to unassign)", preview: (c) => `Assign ${invArg(c.opts)} to ${optArg(c.opts, "to") ?? "nobody"}.`, run: (c) => c.svc.ops.monitoring.assign(c.actor, { investigation: invArg(c.opts), assignedTo: optArg(c.opts, "to"), reason: c.reason }) });
def("investigation:findings", { area: OPS.inv, kind: GRANT, reason: true, summary: "Record findings (--ref, --outcome CONFIRMED|NOT_CONFIRMED|FALSE_POSITIVE|INCONCLUSIVE, --finding)", guide: { risk: "CONFIRMED needs evidence and is what allows enforcement to be proposed." }, preview: (c) => `Record outcome ${strArg(c.opts, "outcome", "the outcome").toUpperCase()} for ${invArg(c.opts)}.`, run: (c) => c.svc.ops.monitoring.recordFindings(c.actor, { investigation: invArg(c.opts), outcome: strArg(c.opts, "outcome", "the outcome"), finding: strArg(c.opts, "finding", "the finding"), reason: c.reason }) });
def("investigation:close", { area: OPS.inv, kind: GRANT, reason: true, summary: "Close an investigation after findings (--ref, --resolution)", preview: (c) => `Close ${invArg(c.opts)}.`, run: (c) => c.svc.ops.monitoring.close(c.actor, { investigation: invArg(c.opts), resolution: optArg(c.opts, "resolution"), reason: c.reason }) });
def("investigation:reopen", { area: OPS.inv, kind: GRANT, reason: true, summary: "Reopen a closed investigation (--ref)", preview: (c) => `Reopen ${invArg(c.opts)}.`, run: (c) => c.svc.ops.monitoring.reopen(c.actor, { investigation: invArg(c.opts), reason: c.reason }) });
def("enforcement:propose", { area: OPS.inv, kind: GRANT, reason: true, summary: "Propose an action after CONFIRMED findings (--ref, --action WARNING|VENDOR_LOCAL_SUSPENSION|REVIEW_HIDE|ACCOUNT_SUSPENSION|OTHER, --subject-id)", guide: { changes: "A PROPOSED enforcement record. Nothing happens to the subject until the Owner approves and it is applied." }, preview: (c) => `Propose ${strArg(c.opts, "action", "the action").toUpperCase()} in ${invArg(c.opts)}.`, run: (c) => c.svc.ops.monitoring.proposeEnforcement(c.actor, { investigation: invArg(c.opts), action: strArg(c.opts, "action", "the action"), subjectId: optArg(c.opts, "subject-id"), reason: c.reason }) });
def("enforcement:decide", { area: OPS.inv, kind: GRANT, reason: true, summary: "Owner decision on a proposed action (--id, --approve or --reject)", preview: (c) => `${c.opts.approve ? "APPROVE" : c.opts.reject ? "REJECT" : "(give --approve or --reject)"} enforcement #${idArg(c.opts)}.`, run: (c) => { if (!c.opts.approve === !c.opts.reject) throw new CliError("Give exactly one of --approve or --reject. Nothing was changed."); return c.svc.ops.monitoring.decideEnforcement(c.actor, { id: idArg(c.opts), approve: !!c.opts.approve, reason: c.reason }); } });
def("enforcement:apply", { area: OPS.inv, kind: GRANT, reason: true, summary: "Apply an approved action through the normal platform service; before/after kept as evidence (--id)", guide: { risk: "Takes effect at once (for example a suspension). Reversible with enforcement:reverse or an overturned appeal." }, preview: (c) => `Apply approved enforcement #${idArg(c.opts)}.`, run: (c) => c.svc.ops.monitoring.applyEnforcement(c.actor, { id: idArg(c.opts), reason: c.reason }) });
def("enforcement:reverse", { area: OPS.inv, kind: GRANT, reason: true, summary: "Reverse an applied action (--id)", preview: (c) => `Reverse enforcement #${idArg(c.opts)}.`, run: (c) => c.svc.ops.monitoring.reverseEnforcement(c.actor, { id: idArg(c.opts), reason: c.reason }) });
def("appeal:submit", { area: OPS.inv, kind: GRANT, reason: true, summary: "Record an appeal against an enforcement action (--enforcement, --statement)", preview: (c) => `Record an appeal against enforcement #${strArg(c.opts, "enforcement", "the enforcement id")}.`, run: (c) => c.svc.ops.monitoring.submitAppeal(c.actor, { enforcement: strArg(c.opts, "enforcement", "the enforcement id"), statement: strArg(c.opts, "statement", "the statement"), reason: c.reason }) });
def("appeal:decide", { area: OPS.inv, kind: GRANT, reason: true, summary: "Decide an appeal: UNDER_REVIEW, UPHELD or OVERTURNED; overturned reverses the action (--id, --decision)", preview: (c) => `Decide appeal #${idArg(c.opts)}: ${strArg(c.opts, "decision", "the decision").toUpperCase()}.`, run: (c) => c.svc.ops.monitoring.decideAppeal(c.actor, { id: idArg(c.opts), decision: strArg(c.opts, "decision", "the decision"), reason: c.reason }) });

def("offline:status", { area: OPS.offline, kind: READ, summary: "The offline workspace: last Production import, local drafts, pending changes, session, backup, migrations", run: (c) => c.svc.ops.offline.status(c.reader) });
def("offline:sessions", { area: OPS.offline, kind: READ, summary: "Offline working sessions with the sync state at start and end (--page)", run: (c) => c.svc.ops.offline.sessions(c.reader, opsPage(c.opts)), show: (d, c) => `${grid(d.items, [["ID", (r) => r.id], ["Started", (r) => at(r.startedAt)], ["Ended", (r) => at(r.endedAt)], ["Operator", (r) => dash(r.operator)], ["Pending at end", (r) => dash(r.atEnd?.outbox?.PENDING)], ["Notes", (r) => dash(r.notes)]], c)}${pageLine(d)}` });
def("offline:session:start", { area: OPS.offline, kind: GRANT, reason: true, summary: "OFFLINE: open a working session; records the sync state now (--notes)", preview: () => "Open an offline working session.", run: (c) => c.svc.ops.offline.startSession(c.actor, { notes: optArg(c.opts, "notes"), reason: c.reason }) });
def("offline:session:end", { area: OPS.offline, kind: GRANT, reason: true, summary: "OFFLINE: close the working session; records the sync state now (--notes)", preview: () => "Close the open offline working session.", run: (c) => c.svc.ops.offline.endSession(c.actor, { notes: optArg(c.opts, "notes"), reason: c.reason }) });
def("system:diagnostics", { area: OPS.diag, kind: READ, summary: "Environment, database, migrations with checksums, process, running servers, sync keys and health checks", run: (c) => c.svc.ops.diagnostics.report(c.reader), show: (d) => `  ${d.environment} · ${d.database.type} ${d.database.name} on ${d.database.host}:${d.database.port} · PostgreSQL ${d.database.serverVersion} · ${d.database.latencyMs} ms · read-only connection: ${yes(d.database.readOnlyConnection)}\n  Node ${d.process.node} · memory ${d.process.rssMB} MB · migrations ${d.migrations.applied}/${d.migrations.code}\n${table(d.checks, [["Check", (r) => r.check], ["Result", (r) => (r.ok ? "OK" : "PROBLEM")], ["Detail", (r) => r.detail]])}\n  Running servers: ${d.runningServers.filter((s) => s.alive).map((s) => `${s.environment}/${s.database} pid ${s.pid} port ${s.port}`).join("; ") || "none"}` });

// ── Layouts for important records and operational screens ──
// Each sets `show` on the registry entry above (the registry stays the source of truth). They
// receive data that is already masked and redacted. Values that aren't in the data are shown as
// "Not available" or "—", never as a success.
const ITEM_STATUS = { headers: ["Item", "Status"] };
const unavailable = "Not available";
const state = (b, on, off) => (b === null || b === undefined ? unavailable : b ? on : off);
const masked_ = (c, v) => (v ? `${v}${c.reveal ? "" : " (masked)"}` : NONE);
const who = (x) => (x === null || x === undefined ? NONE : typeof x === "object" ? x.name ?? x.label ?? fmt(x) : String(x));
const omit = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !keys.includes(k)));
const sizeOfContent = (v) => (v === null || v === undefined ? NONE : Array.isArray(v) ? `${v.length} entr${v.length === 1 ? "y" : "ies"}` : typeof v === "object" ? `${Object.keys(v).length} field(s)` : `${String(v).length} characters`);
const rwf = (n) => (n === null || n === undefined ? NONE : `${Number(n).toLocaleString("en-US")} RWF`);
/** Values named "value" or "...Value" become money in the given currency. */
const moneyFields = (v, currency) => {
  if (Array.isArray(v)) return v.map((x) => moneyFields(x, currency));
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === "number" && /(^value$|Value$|^total$)/.test(k) ? `${x.toLocaleString("en-US")} ${currency || "RWF"}` : moneyFields(x, currency)]));
  return v;
};
const pageFooter = (d) => `  Page ${d.page}/${d.pages}, ${d.total} total`;

// Platform owner
const LOGIN_EVENTS = { "platform.login.success": "Sign-in successful", "platform.login.failed": "Sign-in failed", "platform.logout": "Signed out", "owner.sessions_ended": "Every session ended" };
const LOGIN_METHODS = { totp: "Authenticator code (TOTP)", recovery_code: "Recovery code", webauthn: "Security key", password: "Password" };
const sessionsView = (s, c) => join(
  section("Security sessions", record([
    ["Session length", s?.lengthHours ? `${s.lengthHours} hours` : unavailable],
    ["Open sessions", "Not listed: sessions are signed tokens. owner:sessions:revoke ends all of them at once."],
  ], c, ITEM_STATUS)),
  section("Recent sign-in activity (latest 10)", grid(s?.recent ?? [], [
    ["Date (UTC)", (r) => dateTime(r.at)], ["Event", (r) => LOGIN_EVENTS[r.action] ?? r.action],
    ["Authentication", (r) => (r.method ? LOGIN_METHODS[r.method] ?? r.method : NONE)], [c.reveal ? "IP address" : "IP address (masked)", (r) => dash(r.ip)],
  ], c, { title: (r) => dateTime(r.at), empty: "  No sign-in activity recorded." })),
);
COMMANDS["owner:status"].show = (d, c) => {
  const o = d.owner || {};
  const attention = [
    o.suspended && "The owner account is suspended.",
    o.twoFactorEnabled === false && "Two-factor authentication is not enabled for the owner.",
    o.emailVerified === false && "The owner's email address is not verified.",
    typeof o.recoveryCodesLeft === "number" && o.recoveryCodesLeft <= 3 && `Only ${o.recoveryCodesLeft} recovery code(s) left: owner:recovery-codes:regenerate.`,
    o.codesLocked && "Code entry is locked after too many wrong codes.",
  ].filter(Boolean);
  return join(
    section("Platform owner", record([
      ["Name", dash(o.name)], ["Owner ID", o.id ? `#${o.id}` : NONE], ["Email", masked_(c, o.email)],
      ["Account status", state(o.suspended === undefined ? undefined : !o.suspended, "Active", "SUSPENDED")],
      ["Email verification", state(o.emailVerified, "Verified", "Not verified")],
      ["Password", state(o.hasPassword, "Set", "Not set")],
      ["Two-factor authentication", o.twoFactorEnabled ? `Enabled since ${dateTime(o.twoFactorEnabledAt)}` : state(o.twoFactorEnabled, "Enabled", "NOT enabled")],
      ["Recovery codes remaining", fmt(o.recoveryCodesLeft)], ["Security keys", fmt(o.securityKeys)],
      ["2FA enrolment PIN pending", state(o.enrollmentPinPending, "Yes", "No")],
      ["Code entry locked", state(o.codesLocked, "Locked (too many wrong codes)", "No")],
      ["Account created", dateTime(o.createdAt)],
    ], c)),
    sessionsView(d.sessions, c),
    section("Needs attention", bullets(attention)),
  );
};
COMMANDS["owner:sessions"].show = (d, c) => sessionsView(d, c);
const securityView = (d, c) => {
  const attention = [
    ...(d.database?.problems ?? []).map((p) => `Database: ${p}`),
    d.keysConfigured === false && "Platform keys are not configured: owner-approved actions are unavailable.",
    d.owner && !d.owner.exists && "This database has no platform owner (owner:bootstrap).",
    d.owner?.exists && d.owner.twoFactorEnabled === false && "The platform owner has not enabled two-factor authentication.",
    d.activeAdminsWithout2fa > 0 && `${d.activeAdminsWithout2fa} active administrator(s) without two-factor authentication.`,
    d.accountsLockedNow > 0 && `${d.accountsLockedNow} account(s) locked out right now.`,
  ].filter(Boolean);
  const week = omit(d.last7Days, ["windowDays"]);
  return join(
    section("Platform security", record([
      ["Database protections", d.database ? (d.database.ok ? "OK: migrations applied, audit protections on" : `${d.database.problems.length} problem(s)`) : unavailable],
      ["Platform keys", state(d.keysConfigured, "Configured", "NOT configured")],
      ["Platform owner", d.owner ? (d.owner.exists ? "Exists" : "MISSING") : unavailable],
      ["Owner two-factor", d.owner?.exists ? state(d.owner.twoFactorEnabled, "Enabled", "NOT enabled") : NONE],
      ["Administrators by status", counts(d.admins)],
      ["Active administrators without 2FA", fmt(d.activeAdminsWithout2fa)],
      ["Accounts locked now", fmt(d.accountsLockedNow)],
    ], c, ITEM_STATUS)),
    section(`Security events, last ${d.last7Days?.windowDays ?? 7} days`, record(Object.entries(week).map(([k, v]) => [humanize(k), fmt(v)]), c, { headers: ["Event", "Count"] })),
    section("Needs attention", bullets(attention)),
  );
};
COMMANDS["owner:security-status"].show = securityView;
COMMANDS["platform:security-status"].show = securityView;
COMMANDS["platform:overview"].show = (d, c) => detail({ ...d, payments: d.payments && moneyFields(d.payments, d.payments.currency) }, c, { title: "Platform overview" });

// Administrators
const adminView = (a, c) => join(
  section(`Administrator #${a.id}`, record([
    ["Name", dash(a.name)], ["Account ID", dash(a.userRef)], ["Email", masked_(c, a.email)], ["Sign-in email", masked_(c, a.signinEmail)],
    ["Pending sign-in email", masked_(c, a.pendingSigninEmail)], ["Work email", masked_(c, a.workEmail)], ["Signs in with", a.signInWith === "accountId" ? "Account ID" : dash(a.signInWith)],
    ["Appointment status", dash(a.status)], ["Account", state(a.accountSuspended === undefined ? undefined : !a.accountSuspended, "Active", "SUSPENDED")],
    ["Email verification", state(a.emailVerified, "Verified", "Not verified")], ["Joined", dateTime(a.joinedAt)], ["Last sign-in", a.lastSignInAt ? dateTime(a.lastSignInAt) : "Never"],
  ], c)),
  section("Employment", a.employment ? record([["Type", dash(a.employment.type)], ["Title", dash(a.employment.title)], ["Start date", dateTime(a.employment.startDate)], ["End date", dateTime(a.employment.endDate)], ["Status", dash(a.employment.status)]], c) : "  No employment record."),
  section("Appointment", record([
    ["Source", dash(a.appointment?.source)], ["Reason", dash(a.appointment?.reason)], ["Appointed", dateTime(a.appointment?.appointedAt)], ["Appointed by", who(a.appointment?.appointedBy)],
    ["Application", a.appointment?.applicationId ? `#${a.appointment.applicationId}` : NONE],
    ["Linked marketplace account", a.appointment?.linkedAccount ? `#${a.appointment.linkedAccount.id} ${a.appointment.linkedAccount.name} (${a.appointment.linkedAccount.role}) ${a.appointment.linkedAccount.email ?? ""}`.trim() : NONE],
  ], c)),
  section("Onboarding", record([
    ["Invitation accepted", state(a.onboarding?.invitationAccepted, "Yes", "No")], ["Two-factor enrolled", state(a.onboarding?.twoFactorEnrolled, "Yes", "No")],
    ["Recovery codes confirmed", state(a.onboarding?.recoveryCodesAcknowledged, "Yes", "No")], ["Ready for activation", state(a.onboarding?.readyForActivation, "Yes", "No")],
    ["Activated", dateTime(a.onboarding?.activatedAt)], ["Activated by", who(a.onboarding?.activatedBy)],
  ], c)),
  section("Latest invitation", a.invitation ? record(Object.entries(a.invitation).map(([k, v]) => [humanize(k), fmt(v, k)]), c) : "  No invitation."),
  section("Security", record([
    ["Two-factor authentication", a.security?.twoFactorEnabled ? `Enabled since ${dateTime(a.security.twoFactorEnabledAt)}` : state(a.security?.twoFactorEnabled, "Enabled", "NOT enabled")],
    ["2FA required for sensitive actions", state(a.security?.actionTwoFactorRequired, "Yes", "No")],
    ["Recovery codes remaining", fmt(a.security?.recoveryCodesLeft)], ["Security keys", fmt(a.security?.securityKeys)],
    ["2FA enrolment PIN pending", state(a.security?.enrollmentPinPending, "Yes", "No")], ["Code entry locked", state(a.security?.codesLocked, "Locked", "No")],
  ], c)),
  permissionsView(a, c),
);
const permissionsView = (a, c) => join(
  section("Responsibilities", grid(a.responsibilities ?? [], [["Key", (r) => r.key], ["Name", (r) => r.name], ["Permissions", (r) => (r.permissions ?? []).join(", ") || NONE], ["Assigned", (r) => dateTime(r.assignedAt)]], c, { title: (r) => r.name ?? r.key, empty: "  No responsibilities." })),
  section("Permissions", record([
    ["Granted individually", (a.grants ?? []).join(", ") || "None"],
    [`Effective (${(a.permissions ?? []).length})`, (a.permissions ?? []).join(", ") || "None"],
  ], c)),
);
COMMANDS["admin:show"].show = (d, c) => adminView(d.admin || {}, c);
COMMANDS["admin:permissions"].show = (d, c) => join(section(`Administrator #${d.admin?.id} · ${d.admin?.name ?? ""}`, record([["Appointment status", dash(d.admin?.status)]], c, ITEM_STATUS)), permissionsView(d.admin || {}, c));
COMMANDS["admin:audit"].show = (d) => auditTable(d);

// Customers and businesses
const ordersTable = (rows, c) => grid(rows ?? [], [
  ["Order", (r) => r.code], ["Shop / customer", (r) => r.vendor?.shop_name ?? r.customer?.name ?? NONE], ["Status", (r) => r.status], ["Total", (r) => rwf(r.total_amount)],
  ["Payment", (r) => [r.payment_method, r.payment_status].filter(Boolean).join(" / ") || NONE], ["Placed (UTC)", (r) => dateTime(r.created_at)],
], c, { title: (r) => `Order ${r.code}`, empty: "  No orders." });
const casesTable = (rows, c) => (rows === null || rows === undefined ? "  Not shown: needs the support.view permission." : grid(rows, [
  ["Ref", (r) => r.reference], ["Subject", (r) => r.subject], ["Category", (r) => r.category], ["Status", (r) => r.status], ["Opened (UTC)", (r) => dateTime(r.created_at)], ["Resolved", (r) => dateTime(r.resolved_at)],
], c, { title: (r) => r.reference, empty: "  No support cases." }));
COMMANDS["customer:show"].show = (d, c) => {
  const u = d.customer || {};
  return join(
    detail({ customer: omit(u, ["recentOrders", "supportCaseList", "ordersByStatus", "completedOrderValue", "security"]) }, c, { title: "Customer" }),
    section("Security", record([["Password set", state(u.security?.hasPassword, "Yes", "No")], ["Two-factor", state(u.security?.twoFactor, "Enabled", "Not enabled")], ["Email change pending", state(u.security?.emailChangePending, "Yes", "No")]], c)),
    section("Orders", record([["By status", counts(u.ordersByStatus)], ["Completed order value", rwf(u.completedOrderValue)]], c)),
    section("Recent orders (latest 10)", ordersTable(u.recentOrders, c)),
    section("Support cases", casesTable(u.supportCaseList, c)),
  );
};
COMMANDS["vendor:show"].show = (d, c) => {
  const b = d.business || {};
  const hidden = ["recentOrders", "listings", "recentReviews", "supportCases", "staff", "representatives", "ordersByStatus", "reviews", "hours", "images"];
  return join(
    detail({ business: omit(b, hidden) }, c, { title: "Business" }),
    section("Hours and images", record([["Opens", dash(b.hours?.opens)], ["Closes", dash(b.hours?.closes)], ["Preparation (minutes)", dash(b.hours?.prepMinutes)], ["Logo", dash(b.images?.logo)], ["Cover", dash(b.images?.cover)]], c)),
    section("Owner and representatives", grid(b.representatives ?? [], [["Account", (r) => `#${r.userId}`], ["Name", (r) => r.name], ["Email", (r) => dash(r.email)], ["Role", (r) => r.role]], c, { title: (r) => r.name })),
    section("Staff", grid(b.staff ?? [], [["ID", (r) => r.id], ["Name", (r) => dash(r.name)], ["Email", (r) => dash(r.email)], ["Title", (r) => dash(r.title)], ["Status", (r) => r.status], ["Permissions", (r) => (r.permissions ?? []).join(", ") || NONE], ["Accepted", (r) => dateTime(r.acceptedAt)]], c, { title: (r) => r.name ?? `Member #${r.id}`, empty: "  No staff." })),
    section("Orders", record([["By status", counts(b.ordersByStatus)]], c)),
    section("Recent orders (latest 10)", ordersTable(b.recentOrders, c)),
    section("Listings", record(Object.entries(b.listings?.counts ?? {}).map(([k, v]) => [humanize(k), fmt(v)]), c, { headers: ["Listings", "Count"] })),
    section("Listing items (latest 50)", grid(b.listings?.items ?? [], [["ID", (r) => r.id], ["Name", (r) => r.name], ["Kind", (r) => r.kind], ["Category", (r) => dash(r.category)], ["Price", (r) => rwf(r.price)], ["Available", (r) => yes(r.is_available)], ["Removed by IsokoHub", (r) => (r.removed_at ? `${dateTime(r.removed_at)}${r.removed_reason ? ` (${r.removed_reason})` : ""}` : NONE)]], c, { title: (r) => r.name, empty: "  No listings." })),
    section("Reviews", record([["Visible", fmt(b.reviews?.visible)], ["Hidden", fmt(b.reviews?.hidden)]], c, { headers: ["Reviews", "Count"] })),
    section("Recent reviews", b.recentReviews === null || b.recentReviews === undefined ? "  Not shown: needs the reviews.moderate or marketplace.view permission." : grid(b.recentReviews, [["ID", (r) => r.id], ["Customer", (r) => r.user?.name ?? NONE], ["Rating", (r) => r.rating], ["Comment", (r) => dash(r.comment)], ["Reply", (r) => dash(r.vendor_reply)], ["Hidden", (r) => (r.hidden_at ? `Yes${r.hidden_reason ? ` (${r.hidden_reason})` : ""}` : "No")], ["Created", (r) => dateTime(r.created_at)]], c, { title: (r) => `Review #${r.id}`, empty: "  No reviews." })),
    section("Support cases", casesTable(b.supportCases, c)),
  );
};

// Settings
COMMANDS["settings:show"].show = (d, c) => {
  const groups = {};
  for (const s of d.settings ?? []) (groups[s.group || "Other"] ||= []).push(s);
  const value = (v) => (v === "" ? "(empty)" : fmt(v));
  const parts = Object.entries(groups).map(([g, rows]) => section(`${g} settings`, grid(rows, [
    ["Setting", (r) => r.label ?? r.key], ["Key", (r) => r.key], ["Value", (r) => value(r.value)], ["Default", (r) => value(r.default)],
    ["Editable", (r) => (r.locked ? "No (locked)" : yes(r.editable))], ["Last changed", (r) => dateTime(r.changed_at)], ["Description", (r) => dash(r.description)],
  ], c, { title: (r) => r.label ?? r.key })));
  return parts.length ? join(...parts, "\n  Change one with: settings:update --key <key> --value <value>") : "  No settings found.";
};

// Synchronization
const keyState = (keys, ownership, purpose, ok) => {
  const k = (keys ?? []).find((x) => x.ownership === ownership && x.purpose === purpose);
  return k ? `${ok} (fingerprint ${k.fingerprint})` : ownership === "SELF" ? "Not configured" : "Not installed";
};
COMMANDS["sync:status"].show = (d, c) => join(
  section("Synchronization status", record([
    ["Environment", c.environment ?? "Not identified"], ["Database", dash(c.host)], ["Database connection", "Read-only (verified)"],
    ["Sync role", d.syncRole ?? "None: synchronization is disabled here"],
    ["Outbox", `${d.outbox?.PENDING ?? 0} pending${Object.keys(omit(d.outbox, ["PENDING"])).length ? ` · ${counts(omit(d.outbox, ["PENDING"]))}` : ""}`],
    ["Packages", counts(d.packages, "0")], ["Open import issues", counts(d.openImportErrors, "None")],
    ["Checkpoints", d.checkpoints?.length ? `${d.checkpoints.length}` : "None"],
    ["This side's signing key", keyState(d.activeKeys, "SELF", "SIGNING", "Active")],
    ["Other side's signing key", keyState(d.activeKeys, "PEER", "SIGNING", "Installed")],
    ["This side's sealing key (offline)", keyState(d.activeKeys, "SELF", "SEALING", "Active")],
    ["Offline sealing key (on Production)", keyState(d.activeKeys, "PEER", "SEALING", "Installed")],
  ], c, ITEM_STATUS)),
  section("Checkpoints", grid(d.checkpoints ?? [], [["Entity", (r) => r.entity], ["Direction", (r) => r.direction], ["Synced up to", (r) => dateTime(r.lastSyncedAt)], ["Package", (r) => dash(r.manifestId)]], c, { title: (r) => `${r.entity} ${r.direction}`, empty: "  None yet." })),
  section("Recent runs (latest 5)", grid(d.lastRuns ?? [], [["ID", (r) => r.id], ["Kind", (r) => r.kind], ["Status", (r) => r.status], ["Package", (r) => dash(r.manifestId)], ["Started", (r) => dateTime(r.startedAt)], ["Finished", (r) => dateTime(r.finishedAt)]], c, { title: (r) => `Run #${r.id}`, empty: "  No runs yet." })),
  section("Needs attention", bullets(d.needsAttention)),
);
COMMANDS["sync:package:show"].show = (d, c) => join(
  detail({ package: d.package }, c, { title: "Package" }),
  section("Entries", grid(d.entries ?? [], [["ID", (r) => r.id], ["Entity", (r) => r.entityType], ["Change", (r) => r.operation], ["Status", (r) => r.status], ["Outcome", (r) => dash(r.outcome)]], c, { title: (r) => `Entry #${r.id}`, empty: "  No entries." })),
  d.receipt ? detail({ receipt: d.receipt }, c, { title: "Receipt" }) : section("Receipt", "  No receipt yet."),
);
const keyLine = (k) => (k ? `${k.environment} ${k.purpose} key, fingerprint ${k.fingerprint} (${k.status})` : NONE);
COMMANDS["sync:key:install"].show = (d, c) => section("What changed", record([["Now trusted", keyLine(d.installed)], ["Replaced key", d.retiredFingerprint ? `fingerprint ${d.retiredFingerprint} (retired)` : "None"]], c));
COMMANDS["sync:key:revoke"].show = (d, c) => join(section("What changed", record([["Revoked", keyLine(d.revoked)]], c)), nextLine(d).trim() && `  ${nextLine(d).trim()}`);
COMMANDS["sync:import:preview"].show = (d, c) => detail(d, c, { title: "Package to import (verified, not imported)" });
COMMANDS["sync:submit:preview"].show = (d, c) => detail(d, c, { title: "Next submission (preview)" });

// Investigations
COMMANDS["investigation:show"].show = (d, c) => {
  const i = d.investigation || {};
  const wanted = c.opts?.evidence;
  const item = wanted !== undefined && wanted !== true ? (d.evidence ?? []).find((e) => String(e.id) === String(wanted)) : null;
  return join(
    section(`Investigation ${i.reference ?? ""}`, record([
      ["Title", dash(i.title)], ["Subject", i.subject ? `${i.subject.type ?? "?"}${i.subject.id ? ` #${i.subject.id}` : ""}` : NONE], ["Status", dash(i.status)],
      ["Outcome", dash(i.outcome)], ["Finding", dash(i.finding)], ["Resolution", dash(i.resolution)], ["Assigned to", dash(i.assignedTo)],
      ["Opened", `${dateTime(i.openedAt)}${i.openedBy ? ` by ${i.openedBy}` : ""}`], ["Closed", i.closedAt ? `${dateTime(i.closedAt)}${i.closedBy ? ` by ${i.closedBy}` : ""}` : NONE],
    ], c)),
    section("Alerts", grid(d.alerts ?? [], [["ID", (r) => r.id], ["Rule", (r) => r.rule], ["Summary", (r) => dash(r.summary)]], c, { title: (r) => `Alert #${r.id}`, empty: "  No alerts." })),
    section("Evidence", grid(d.evidence ?? [], [
      ["ID", (r) => r.id], ["Kind", (r) => r.kind], ["Description", (r) => dash(r.description)], ["Captured", (r) => `${dateTime(r.capturedAt)}${r.capturedBy ? ` by ${r.capturedBy}` : ""}`],
      ["Integrity", (r) => (r.intact === true ? "Intact (hash matches)" : r.intact === false ? "ALTERED: hash mismatch" : unavailable)], ["Content", (r) => sizeOfContent(r.content)],
    ], c, { title: (r) => `Evidence #${r.id}`, empty: "  No evidence." })),
    (d.evidence ?? []).length && !item ? "  Full content of one item: add --evidence <id>." : null,
    wanted !== undefined && wanted !== true && !item ? `  No evidence #${wanted} in this investigation.` : null,
    item ? detail(item.content, c, { title: `Evidence #${item.id} content (SHA-256 ${item.sha256 ?? "?"})` }) : null,
    section("Enforcement actions", grid(d.enforcement ?? [], [
      ["ID", (r) => r.id], ["Action", (r) => r.action], ["Subject", (r) => (r.subject ? `${r.subject.type ?? "?"}${r.subject.id ? ` #${r.subject.id}` : ""}` : NONE)], ["Status", (r) => r.status], ["Reason", (r) => dash(r.reason)],
      ["Proposed", (r) => `${dateTime(r.proposedAt)}${r.proposedBy ? ` by ${r.proposedBy}` : ""}`], ["Approved", (r) => (r.approvedAt ? `${dateTime(r.approvedAt)}${r.approvedBy ? ` by ${r.approvedBy}` : ""}` : NONE)],
      ["Applied", (r) => dateTime(r.appliedAt)], ["Reversed", (r) => (r.reversedAt ? `${dateTime(r.reversedAt)}${r.reversedReason ? ` (${r.reversedReason})` : ""}` : NONE)],
      ["Appeals", (r) => ((r.appeals ?? []).length ? r.appeals.map((a) => `#${a.id} ${a.status}`).join(", ") : "None")],
    ], c, { title: (r) => `Enforcement #${r.id}`, empty: "  No enforcement actions." })),
    ...(d.enforcement ?? []).filter((e) => (e.appeals ?? []).length).map((e) => section(`Appeals against enforcement #${e.id}`, grid(e.appeals, [
      ["ID", (r) => r.id], ["Status", (r) => r.status], ["Statement", (r) => dash(r.statement)], ["Submitted", (r) => dateTime(r.submittedAt)], ["Decided", (r) => (r.decidedAt ? `${dateTime(r.decidedAt)}${r.decidedBy ? ` by ${r.decidedBy}` : ""}` : NONE)], ["Decision reason", (r) => dash(r.decisionReason)],
    ], c, { title: (r) => `Appeal #${r.id}` }))),
    section("History", grid(d.history ?? [], [["When (UTC)", (r) => dateTime(r.created_at)], ["Action", (r) => r.action], ["By", (r) => dash(r.actor_label ?? r.actor_role)], ["Reason", (r) => dash(r.reason)]], c, { title: (r) => r.action, empty: "  No history." })),
  );
};

// Monitoring, offline workspace, backup, diagnostics
COMMANDS["monitor:overview"].show = (d, c) => section("Monitoring overview", record([
  ["Rules by stage", counts(d.rulesByStage, "No rules yet (they are created by the first monitor:evaluate)")],
  ["Open alerts (open or acknowledged)", fmt(d.openAlerts)], ["Investigations by status", counts(d.investigations, "None")],
  ["Enforcement awaiting decision or application", fmt(d.pendingEnforcement)], ["Open appeals", fmt(d.openAppeals)],
  ["Last evaluated", d.lastEvaluatedAt ? dateTime(d.lastEvaluatedAt) : "Never"],
], c, ITEM_STATUS));
COMMANDS["offline:status"].show = (d, c) => join(
  section("Offline workspace", record([
    ["Environment", dash(d.environment)], ["Database", dash(d.database)], ["Database connection", "Read-only (verified)"], ["Sync role", d.syncRole ?? "None"],
    ["Working session", d.session ? `#${d.session.id} open since ${dateTime(d.session.startedAt)}${d.session.operator ? ` (${d.session.operator})` : ""}` : "None open"],
    ["Mirrored Production businesses", fmt(d.production?.mirroredBusinesses)], ["Last Production import", d.production?.lastImport ? fmt(d.production.lastImport) : "Never"],
    ["Local draft businesses", fmt(d.local?.draftBusinesses)], ["Outbox", counts(d.local?.outbox, "Empty")],
    ["Last submission", d.local?.lastSubmission ? fmt(d.local.lastSubmission) : "None"],
    ["Latest verified backup", d.latestVerifiedBackup ? `#${d.latestVerifiedBackup.id} ${d.latestVerifiedBackup.file_name ?? ""} (${dateTime(d.latestVerifiedBackup.created_at)})` : "None"],
    ["Migrations", d.migrations ? `${d.migrations.status}: ${d.migrations.applied} of ${d.migrations.expected} applied, ${d.migrations.pending} pending` : unavailable],
  ], c, ITEM_STATUS)),
  section("Needs attention", bullets(d.attention)),
);
COMMANDS["backup:restore:preview"].show = (d, c) => join(
  section("Restore preview (nothing has changed)", record([
    ["Backup", d.backup ? `#${d.backup.id} ${d.backup.file ?? ""} (${d.backup.status ?? "?"}, ${dateTime(d.backup.createdAt)})` : NONE],
    ["Backup taken from", d.source ? `${d.source.environment}/${d.source.database} · ${d.source.migrations} migration(s) · ${dateTime(d.source.createdAt)}` : "Not available (no metadata file)"],
    ["Would replace", d.target ? `${d.target.environment}/${d.target.database} on ${d.target.host}:${d.target.port} · ${d.target.currentMigrations} migration(s) · ${bytes(d.target.currentSizeBytes)}` : NONE],
    ["PostgreSQL", d.postgresCompatibility ? `backup from PostgreSQL ${d.postgresCompatibility.backupServerMajor}, pg_restore ${d.postgresCompatibility.pgRestoreMajor ?? "not found"}` : unavailable],
    ["Migrations", dash(d.migrationCompatibility?.explain)], ["What happens", dash(d.impact)], ["Recovery", dash(d.recovery)],
    ["Restore allowed", d.canRestore === true ? "Yes" : d.canRestore === false ? "NO" : unavailable],
  ], c, ITEM_STATUS)),
  section("Blockers", bullets(d.blockers, "  None.")),
);
COMMANDS["system:diagnostics"].show = (d, c) => join(
  section("System", record([
    ["Environment", dash(d.environment)], ["Configuration source", dash(d.configurationSource)],
    ["Database", d.database ? `${d.database.type} ${d.database.name} on ${d.database.host}:${d.database.port}` : unavailable],
    ["PostgreSQL version", dash(d.database?.serverVersion)], ["Database latency", d.database?.latencyMs !== undefined ? `${d.database.latencyMs} ms` : unavailable],
    ["Read-only connection", state(d.database?.readOnlyConnection, "Yes", "No")],
    ["Node.js", dash(d.process?.node)], ["Platform", dash(d.process?.platform)], ["Memory", d.process?.rssMB !== undefined ? `${d.process.rssMB} MB (heap ${d.process.heapUsedMB} MB)` : unavailable],
    ["Storage folder", dash(d.storageRoot)], ["Ignored offline settings", (d.offlineIgnoredSettings ?? []).join(", ") || "None"],
  ], c, ITEM_STATUS)),
  section("Migrations", record([
    ["Applied / in code", d.migrations ? `${d.migrations.applied} / ${d.migrations.code}` : unavailable],
    ["Pending", (d.migrations?.pending ?? []).join(", ") || "None"], ["Changed after applying", (d.migrations?.changed ?? []).join(", ") || "None"], ["Unknown to this code", (d.migrations?.unknown ?? []).join(", ") || "None"],
  ], c, ITEM_STATUS)),
  section("Health checks", grid(d.checks ?? [], [["Check", (r) => r.check], ["Result", (r) => (r.ok ? "OK" : "PROBLEM")], ["Detail", (r) => dash(r.detail)]], c, { title: (r) => r.check, empty: "  No checks ran." })),
  section("IsokoHub servers seen", grid(d.runningServers ?? [], [["PID", (r) => r.pid], ["Environment", (r) => r.environment], ["Database", (r) => r.database], ["Port", (r) => r.port], ["Since", (r) => dateTime(r.since)], ["Running now", (r) => (r.alive ? "Yes" : "No (stale record)")]], c, { title: (r) => `PID ${r.pid}`, empty: "  None recorded." })),
  section("Synchronization keys", listBody(d.syncKeys ?? [], c, { empty: "  None." })),
  section("Needs attention", bullets((d.checks ?? []).filter((x) => !x.ok).map((x) => `${x.check}: ${x.detail ?? "problem"}`))),
);
COMMANDS["storage:usage"].show = (d, c) => join(
  section("Storage", record([
    ["Environment", dash(d.environment)], ["Storage folder", dash(d.storageRoot)], ["Total used", bytes(d.totalBytes)],
    ["Disk free", d.disk ? `${bytes(d.disk.freeBytes)} of ${bytes(d.disk.totalBytes)}` : unavailable],
  ], c, ITEM_STATUS)),
  section("Areas", grid(d.areas ?? [], [["Area", (r) => r.area], ["Files", (r) => r.files], ["Used", (r) => bytes(r.bytes)], ["Quota", (r) => (r.quota ? bytes(r.quota.limitBytes) : "None")], ["% used", (r) => dash(r.percentOfQuota)], ["State", (r) => r.state], ["Retention", (r) => (r.quota?.retentionDays ? `${r.quota.retentionDays} days` : NONE)], ["Added last 7 days", (r) => bytes(r.growth?.last7Days)]], c, { title: (r) => r.area, empty: "  No storage areas." })),
);

// ── The 12 areas of the interactive menu (every command belongs to exactly one) ──
export const MENU = [
  { key: "overview", title: "Platform Overview", about: "What is happening on the platform right now.", match: (n) => ["platform:overview", "platform:security-status", "sync:status", "monitor:overview"].includes(n) },
  { key: "offline", title: "Offline Operations", about: "The offline workspace: its state and working sessions.", match: (n) => n.startsWith("offline:") || n === "vendor:note" },
  { key: "sync", title: "Synchronization", about: "Keys, Production → Offline packages, Offline → Production submissions, receipts and recovery.", match: (n) => n.startsWith("sync:") },
  { key: "marketplace", title: "Marketplace Management", about: "Customers, businesses, business staff, reviews and categories.", match: (n) => /^(customer|vendor|business|staff|review|category):/.test(n) },
  { key: "admins", title: "Platform Administration", about: "Administrators: appointment, responsibilities, access.", match: (n) => n.startsWith("admin:") },
  { key: "people", title: "Support & Recruitment", about: "Support cases, vacancies, applications, interviews and offers.", match: (n) => /^(support|recruitment|vacancy|application|interview|offer):/.test(n) },
  { key: "monitoring", title: "Monitoring & Investigations", about: "Rules, signals, alerts, investigations, evidence, enforcement and appeals.", match: (n) => /^(monitor|investigation|enforcement|appeal):/.test(n) },
  { key: "storage", title: "Storage & File Management", about: "Usage, quotas, protected files, cleanup, quarantine and integrity.", match: (n) => n.startsWith("storage:") },
  { key: "backup", title: "Backup & Recovery", about: "Local database backups, verification, restore preview and restore.", match: (n) => n.startsWith("backup:") },
  { key: "security", title: "Security & Access Control", about: "The Owner account, two-factor, sign-in two-factor policies, sessions, recovery and account lookup.", match: (n) => n.startsWith("owner:") || n.startsWith("security:") || n === "user:find" },
  { key: "audit", title: "Audit & Reports", about: "The platform audit log and reports.", match: (n) => n === "platform:audit:list" || n.endsWith(":audit") || n === "investigation:evidence:audit" },
  { key: "system", title: "System Configuration & Diagnostics", about: "Platform settings and system health.", match: (n) => /^(settings|system):/.test(n) },
];
export const menuOf = (name) => MENU.find((m) => m.match(name)) ?? null;

const FLAG_HELP = {
  id: "the record's numeric id", reason: "why (kept in the audit log)", q: "search text", page: "page number", "page-size": "rows per page", status: "a status filter", layout: "table | cards",
  area: "PUBLIC_UPLOADS | PRIVATE_DOCUMENTS | SYNC_PACKAGES | BACKUPS | RUNTIME", "limit-mb": "the limit in MB", "warn-percent": "warning level, % of the quota", "retention-days": "keep files this many days",
  evidence: "an evidence item id, to show its full content", rule: "a monitoring rule key", stage: "OBSERVATION | SHADOW | REVIEW | ACTIVE | RETIRED", ref: "INV-YYYY-NNNN", outcome: "CONFIRMED | NOT_CONFIRMED | FALSE_POSITIVE | INCONCLUSIVE", decision: "UNDER_REVIEW | UPHELD | OVERTURNED", batch: "a quarantine batch id", "confirm-database": "the target database name, typed in full",
};
const EXAMPLE_VALUE = { id: "12", area: "PUBLIC_UPLOADS", stage: "SHADOW", outcome: "CONFIRMED", decision: "UPHELD", ref: "INV-2026-0001", "limit-mb": "2048", rule: "reviews.burst", action: "acknowledge" };

/** Guidance for one command: its explicit `guide` where given, otherwise derived from its definition. */
export function guidance(cmd) {
  const g = cmd.guide || {};
  const env = /^(OFFLINE|PRODUCTION|LOCAL[a-z ]*)\b[^:]*:/.exec(cmd.summary);
  const flags = [...new Set([...cmd.summary.matchAll(/--([a-z][a-z0-9-]*)/g)].map((m) => m[1]))];
  const ownerCode = cmd.kind === GRANT || !!cmd.ownerAuthorization;
  const menu = menuOf(cmd.name);
  const rw = typeof cmd.kind === "function" ? "write" : cmd.kind;
  return {
    name: cmd.name, area: menu?.title ?? cmd.area, what: cmd.summary,
    why: g.why ?? menu?.about ?? "",
    environment: g.environment ?? (env ? `${env[1].trim()} only (refused elsewhere)` : "Any: it acts on the database this process is connected to (shown first when it runs)"),
    permission: rw === READ ? "Platform owner at the server terminal; read-only database connection; personal data masked (--show-private needs the Owner code)." : rw === "external" ? "Its own guided script." : `An interactive terminal, typed confirmation, your name and a reason${ownerCode ? ", and the platform owner's current authenticator code" : ""}. Audited. Cannot be piped or scripted.`,
    inputs: flags.map((f) => ({ flag: `--${f}`, meaning: FLAG_HELP[f] ?? "" })),
    example: `npm run ops -- ${cmd.name}${flags.filter((f) => !["page", "page-size", "layout", "q", "status"].includes(f)).slice(0, 3).map((f) => ` --${f} ${EXAMPLE_VALUE[f] ?? "<value>"}`).join("")}`,
    changes: g.changes ?? (rw === READ ? "Nothing." : "What the preview shows, saved with an audit entry."),
    outcome: g.outcome ?? (rw === READ ? "A table (JSON with --json)." : "\"✓ Done.\" and the stored result, printed only after it is saved. Cancelling says \"Nothing was changed.\""),
    risk: g.risk ?? (rw === READ ? "None." : rw === REMOVE ? "Takes access away at once; reversible with the matching reinstate/restore command." : "Check the preview. Reversible only where a matching command exists."),
    next: g.next ?? "",
  };
}

export function commandHelp(name) {
  const cmd = COMMANDS[name];
  if (!cmd) return null;
  const g = guidance(cmd);
  return [
    `${g.name}  (${g.area})`, "",
    `  What it does   ${g.what}`, g.why && `  Why            ${g.why}`, `  Environment    ${g.environment}`, `  Permission     ${g.permission}`,
    `  Inputs         ${g.inputs.length ? g.inputs.map((i) => `${i.flag}${i.meaning ? ` (${i.meaning})` : ""}`).join(", ") : "none"}`,
    `  Example        ${g.example}`, `  What changes   ${g.changes}`, `  Result         ${g.outcome}`, `  Risk           ${g.risk}`, g.next && `  Next           ${g.next}`,
  ].filter(Boolean).join("\n");
}

export function searchCommands(text) {
  const words = String(text || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return Object.values(COMMANDS).filter((c) => { const hay = `${c.name} ${c.summary} ${c.area} ${menuOf(c.name)?.title ?? ""}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
}

const kindTag = (c) => (typeof c.kind === "function" ? "write" : c.kind === READ ? "read " : c.kind === "external" ? "ext. " : "write");
export function catalogue(cmds = Object.values(COMMANDS)) {
  return MENU.map((m, i) => { const mine = cmds.filter((c) => menuOf(c.name)?.key === m.key); return mine.length ? [`${i + 1}. ${m.title}`, ...mine.map((c) => `   ${c.name.padEnd(32)} ${kindTag(c)}  ${c.summary}`), ""].join("\n") : null; }).filter(Boolean).join("\n");
}

/**
 * The interactive menu (npm run ops with no command, in a terminal). Every command it starts goes
 * through run(): the same checks, confirmations, reasons and Owner code as when typed directly.
 */
export async function interactive(io, deps) {
  const say = (s) => io.print(s);
  say(`\nIsokoHub Operations  ·  ${deps.environment ?? "environment unknown"}  ·  database: ${deps.hostLabel ? deps.hostLabel() : "?"}\n  Numbers choose · B back · H help · S search · L list all · Q quit`);
  let area = null;
  for (;;) {
    // An area lists its own commands and shortcuts to related ones (e.g. every *:audit under Audit).
    const items = area ? Object.values(COMMANDS).filter((c) => area.match(c.name)) : MENU;
    say(area ? `\n${area.title}: ${area.about}` : "\nMain menu");
    items.forEach((it, i) => say(`  ${String(i + 1).padStart(2)}. ${area ? `${it.name.padEnd(30)} ${kindTag(it)}  ${it.summary.slice(0, 90)}` : it.title}`));
    const answer = (await io.ask(area ? "\nNumber (H <n> help, B back, S search, Q quit): " : "\nArea number (S search, L list, H help, Q quit): ")).trim();
    const key = answer.toLowerCase();
    if (key === "" ) continue;
    if (key === "q" || key === "quit") { say("Goodbye."); return 0; }
    if (key === "b") { area = null; continue; }
    if (key === "l") { say(catalogue()); continue; }
    if (key === "s" || key.startsWith("s ")) {
      const q = key === "s" ? (await io.ask("Search for: ")).trim() : answer.slice(2).trim();
      const found = searchCommands(q);
      say(found.length ? catalogue(found) : `No command matches "${q}".`);
      continue;
    }
    if (key === "h" || key.startsWith("h ")) {
      const n = Number(key.slice(1).trim());
      const named = COMMANDS[answer.slice(2).trim()];
      say(named ? commandHelp(named.name) : area && items[n - 1] ? commandHelp(items[n - 1].name) : area ? catalogue(items) : catalogue());
      continue;
    }
    const n = Number(key);
    if (!Number.isInteger(n) || n < 1 || n > items.length) { say("Choose a number from the list."); continue; }
    if (!area) { area = items[n - 1]; continue; }
    const cmd = items[n - 1];
    say(`\n${commandHelp(cmd.name)}\n`);
    const argv = [cmd.name];
    for (const input of guidance(cmd).inputs) {
      if (input.flag === "--reason") continue; // asked by the safety steps of run()
      const v = (await io.ask(`  ${input.flag}${input.meaning ? ` (${input.meaning})` : ""}; Enter to skip: `)).trim();
      if (v) argv.push(input.flag, v);
    }
    if ((await io.ask(`Run: ${argv.join(" ")} ? [y/N] `)).trim().toLowerCase() !== "y") { say("Not run. Nothing was changed."); continue; }
    if (deps.runCommand) deps.runCommand(argv);
    else await run(argv, io, deps);
  }
}

export function helpText(areaFilter = "") {
  const areas = {};
  for (const cmd of Object.values(COMMANDS)) (areas[cmd.area] ||= []).push(cmd);
  const wanted = String(areaFilter || "").trim().toLowerCase();
  const visible = Object.entries(areas).filter(([area]) => !wanted || area.toLowerCase().includes(wanted));
  if (wanted && visible.length === 0) return `Unknown help area "${areaFilter}". Run: npm run ops -- help`;
  const tag = (k) => (typeof k === "function" ? "write" : k === READ ? "read " : k === "external" ? "ext. " : "write");
  return [
    "IsokoHub terminal management",
    "",
    "  npm run <command> -- [flags]              npm run ops -- help [area]",
    "  npm run ops -- <command> [--flags]        npm run ops:help",
    "",
    "Read commands run on a read-only database connection. Write commands need an interactive",
    "terminal, show the target, ask for typed confirmation, your name and a reason, and are audited.",
    "[Owner code] = the platform owner's current authenticator code is also required.",
    "Personal data (emails, phones, addresses, IPs) is masked. The platform owner can add --show-private to a",
    "read command to see it: needs the owner's current authenticator code; every reveal is audited.",
    "Secrets (passwords, tokens, 2FA secrets, recovery codes, keys) are never shown. --json selects JSON output;",
    "--layout table|cards chooses the layout (default: a table when it fits the terminal, cards otherwise).",
    "",
    ...visible.flatMap(([area, cmds]) => [`${area}:`, ...cmds.map((c) => {
      const ownerCodeRequired = c.kind === GRANT || c.ownerAuthorization;
      const summary = ownerCodeRequired && !c.summary.includes("[Owner code]") ? `${c.summary} [Owner code]` : c.summary;
      return `  ${c.name.padEnd(32)} ${tag(c.kind)}  ${summary}`;
    }), ""]),
  ].join("\n");
}

/**
 * Reveal of personal data in one read result. Refused (nothing shown) without an interactive
 * terminal, a ready owner and the owner's CURRENT authenticator code. The audit record (command,
 * categories, record ids; never values) is written by deps.authorizeReveal before returning.
 */
async function authorizeReveal(data, { name, io, deps, status }) {
  const scope = revealScope(data);
  if (!scope.categories.length) {
    status("No personal data in this result: nothing to reveal.");
    return;
  }
  if (!deps.authorizeReveal) throw new CliError("Revealing personal data isn't available here. Nothing was shown.");
  if (!io.isTTY) throw new CliError("Revealing personal data needs an interactive terminal and the platform owner's current authenticator code. Nothing was shown.");
  await deps.assertOwnerReady();
  status(`\nReveal ${scope.categories.join(", ")} for ${scope.recordCount} record(s). Only the platform owner may do this; it is recorded in the audit log (which records and categories, never the values).\n`);
  const operator = (await io.ask("Your full name (recorded in the audit log): ")).trim();
  if (operator.length < 3) throw new CliError("A name is required. Nothing was shown.");
  const ownerCode = (await io.askHidden("Platform owner's current authenticator code: ")).trim();
  await deps.authorizeReveal({ operator, ownerCode, host: deps.hostLabel(), command: name, scope });
  status("✓ Reveal authorized by the platform owner and recorded in the audit log.\n");
}

// ── Rendering of results ──
// Every result is human-readable unless --json is given: a command's own layout (show) where it
// has one, otherwise the shared generic renderer (render.js detail()). Nothing falls back to JSON.
const RESULT_TITLES = {
  customer: "Customer", vendor: "Business", admin: "Administrator", owner: "Platform owner", platform: "Platform", user: "Account",
  recruitment: "Recruitment", support: "Support case", review: "Review", category: "Category", settings: "Platform settings",
  staff: "Team member", sync: "Synchronization", storage: "Storage", backup: "Backup", monitor: "Monitoring",
  investigation: "Investigation", enforcement: "Enforcement action", appeal: "Appeal", offline: "Offline workspace", system: "System",
};
function render(cmd, data, ctx, title) {
  if (cmd.show) return cmd.show(data, ctx);
  return detail(data, ctx, { title: cmd.title ?? title ?? RESULT_TITLES[cmd.name.split(":")[0]] ?? "Result" });
}

// What a finished change acted on, from the flags given (personal data masked).
const TARGET_FLAGS = [
  ["id", "Record ID"], ["business-id", "Business ID"], ["ref", "Investigation"], ["manifest", "Package"], ["batch", "Quarantine batch"],
  ["area", "Storage area"], ["rule", "Monitoring rule"], ["key", "Setting"], ["enforcement", "Enforcement action"], ["purpose", "Key purpose"],
  ["environment", "Key environment"], ["type", "Package type"], ["path", "Package folder"], ["receipt", "Receipt folder"], ["to", "To"],
  ["application", "Application"], ["role", "Sign-in policy"], ["duration", "Duration"], ["from", "From account"], ["action", "Action"], ["decision", "Decision"], ["outcome", "Outcome"], ["stage", "Stage"],
];
export function writeSummary(cmd, ctx, operator) {
  const o = ctx.opts;
  const targets = TARGET_FLAGS
    // --key of sync:key:install is the peer's public key: never echoed.
    .filter(([f]) => typeof o[f] === "string" && !(f === "key" && cmd.name.startsWith("sync:")))
    .map(([f, label]) => [label, o[f].includes("@") ? maskEmail(o[f]) : o[f]]);
  if (o.id === undefined && typeof o._?.[0] === "string") targets.unshift(["Record ID", o._[0]]);
  return section("Result", record([
    ["Outcome", "Completed and saved"],
    ["Command", cmd.name],
    ["Environment", ctx.environment ?? "Not identified"],
    ["Database", ctx.host ?? NONE],
    ...targets,
    ["Operator", `${operator} (recorded with your reason in the audit log)`],
  ], ctx, { headers: ["Item", "Detail"] }));
}

/**
 * Runs one command. `io` = { print, error, isTTY, ask(q), askHidden(q) }. `deps` = { svc, preflight,
 * assertOwnerReady, ownerTerminalActor, hostLabel, verifyReadOnly, runExternal }. Returns an exit code.
 */
export async function run(argv, io, deps) {
  const opts = parseArgs(argv);
  const name = opts._.shift();
  // No command in a real terminal: the interactive 12-area menu (same safety steps as below).
  if (!name && io.isTTY && !opts.json && opts.help === undefined) return interactive(io, deps);
  if (name === "list") { io.print(catalogue()); return 0; }
  if (name === "search") {
    const words = [...opts._, typeof opts.q === "string" ? opts.q : ""].join(" ").trim();
    const found = searchCommands(words);
    io.print(found.length ? catalogue(found) : `No command matches "${words}". Run: npm run ops -- list`);
    return found.length ? 0 : 1;
  }
  if (name === "help" && COMMANDS[opts._[0]]) { io.print(commandHelp(opts._[0])); return 0; }
  if (name && name !== "help" && opts.help === true && COMMANDS[name]) { io.print(commandHelp(name)); return 0; }
  if (!name || name === "help" || opts.help) {
    io.print(helpText(opts.help === true ? "" : opts._[0] || ""));
    return name ? 0 : 1;
  }
  const cmd = COMMANDS[name];
  if (!cmd) {
    io.error(`Unknown command "${name}". Run: npm run ops -- help`);
    return 1;
  }
  if (cmd.kind === "external") return deps.runExternal(cmd.external, argv.slice(1));
  if (cmd.oneTimeSecret && opts.json) {
    io.error("This command returns one-time recovery codes and cannot use --json. Nothing was changed.");
    return 1;
  }
  const kind = typeof cmd.kind === "function" ? cmd.kind(opts) : cmd.kind;
  // --show-private (or the older --show-email): reveal personal data, read commands only.
  const reveal = opts["show-private"] === true || opts["show-email"] === true;
  const status = (message) => {
    if (opts.json) io.progress?.(message);
    else io.print(message);
  };
  try {
    // An invalid --layout is refused before anything runs (never after a change was saved).
    if (!opts.json) layoutOf({ opts });
    // 1. Target and 2. preflight, before anything else.
    status(`Database: ${deps.hostLabel()}`);
    const needsOwnerAuthorization = kind === GRANT || !!cmd.ownerAuthorization;
    await deps.preflight({ needKeys: !!cmd.needKeys || needsOwnerAuthorization });
    const reader = terminalActor("read-only", { host: deps.hostLabel() });
    // Previews of write commands always mask: their target is shown before any check.
    const ctx = { opts, io, svc: deps.svc, reader, show: false, command: name, width: io.columns, environment: deps.environment, host: deps.hostLabel() };

    if (kind === READ) {
      // 3. Read-only connection, proven before running.
      if (!(await deps.verifyReadOnly())) throw new CliError("Couldn't open a read-only database connection. Nothing was run.");
      status("Connection: read-only");
      const data = await cmd.run(ctx);
      // 3b. Reveal: the owner's code and an audit record BEFORE anything unmasked is printed.
      if (reveal) await authorizeReveal(data, { name, io, deps, status, opts });
      const safe = masked(data, reveal, !!opts.json);
      ctx.reveal = reveal;
      io.print(opts.json ? JSON.stringify(safe, null, 2) : render(cmd, safe, ctx));
      return 0;
    }

    if (reveal) throw new CliError("--show-private works with read commands only (for example customer:show). This command was not run.");
    // 4. Owner-code commands: the owner must be ready (D2) — checked before the terminal
    //    requirement and before any prompt, so nobody types a reason for a doomed command.
    if (needsOwnerAuthorization) await deps.assertOwnerReady();
    // 5. Write: a person at a real terminal, before any prompt.
    if (!io.isTTY) throw new CliError("This command changes data and needs an interactive terminal. Run it directly in a terminal; it can't be piped or scripted. Nothing was changed.");
    const summary = cmd.preview ? await cmd.preview(ctx) : name;
    status(`\n${summary}\n`);
    const word = name.split(":").slice(1).join(" ").toUpperCase() || "CONFIRM";
    const typed = (await io.ask(`Type "${word}" to confirm, or press Enter to cancel: `)).trim();
    if (typed !== word) throw new CliError("Cancelled. Nothing was changed.");
    const operator = (await io.ask("Your full name (recorded in the audit log): ")).trim();
    if (operator.length < 3) throw new CliError("A name is required. Nothing was changed.");
    ctx.reason = typeof opts.reason === "string" ? opts.reason : (await io.ask("Reason (recorded in the audit log): ")).trim();
    if (cmd.reason && ctx.reason.length < 5) throw new CliError("Give a reason of at least 5 characters. Nothing was changed.");
    // 6. Granting/restoring: the Owner's current authenticator code.
    if (needsOwnerAuthorization) {
      const code = (await io.askHidden("Platform owner's current authenticator code: ")).trim();
      ctx.actor = await deps.ownerTerminalActor({ operator, ownerCode: code, host: deps.hostLabel() });
    } else {
      ctx.actor = terminalActor(operator.slice(0, 100), { host: deps.hostLabel() });
    }
    const data = await cmd.run(ctx);
    status("\n✓ Done.");
    const safe = cmd.oneTimeSecret ? data : masked(data, false, !!opts.json);
    if (opts.json) io.print(JSON.stringify(safe, null, 2));
    // One-time secrets (recovery codes, a 2FA-reset PIN): their own display, exactly as before.
    else if (cmd.oneTimeSecret || cmd.secretDisplay) io.print(cmd.show(safe, ctx));
    else { const body = render(cmd, safe, ctx, "What changed"); io.print(`${writeSummary(cmd, ctx, operator)}\n${body.startsWith("\n") ? body : `\n${body}`}`); }
    return 0;
  } catch (caught) {
    const err = syncRefusal(caught) ?? caught;
    const msg = err instanceof CliError || err?.cliError || err?.name === "Refused" || err?.constructor?.name === "Refused" ? err.message : err?.statusCode || err?.status ? err.message : `Unexpected error (${err?.code || err?.name || "error"}). Nothing more was changed.`;
    io.error(`✗ ${msg}`);
    return 1;
  }
}
