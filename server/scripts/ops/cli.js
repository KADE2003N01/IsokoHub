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
import { PRIVATE_KEYS, maskValue, revealScope } from "../../src/platform/privacy.js";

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
const harmless = (k, v) => typeof v === "boolean" || v === null || (typeof v === "number" && /(left|count|keys)$/i.test(k));
export function masked(value, show, redactEnrollmentPin = false) {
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

/**
 * A bordered table: every row and column has visible lines.
 *   ┌────┬──────────┐
 *   │ ID │ Name     │
 *   ├────┼──────────┤
 *   │  7 │ Jane Doe │
 *   └────┴──────────┘
 * Cells longer than 40 characters end in "…". Number-only columns are right-aligned.
 */
const MAX_CELL = 40;
export function table(rows, cols) {
  if (!rows.length) return "  (none)";
  const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
  const cells = rows.map((r) => cols.map(([, f]) => clean(f(r))));
  const widths = cols.map(([h], i) => Math.min(MAX_CELL, Math.max(h.length, ...cells.map((c) => c[i].length))));
  const numeric = cols.map((_, i) => cells.every((c) => c[i] === "" || /^-?\d+(\.\d+)?$/.test(c[i])));
  const fit = (v, i) => {
    const text = v.length > widths[i] ? `${v.slice(0, widths[i] - 1)}…` : v;
    return numeric[i] ? text.padStart(widths[i]) : text.padEnd(widths[i]);
  };
  const row = (vals) => `  │ ${vals.map(fit).join(" │ ")} │`;
  const rule = (left, mid, right) => `  ${left}${widths.map((w) => "─".repeat(w + 2)).join(mid)}${right}`;
  const header = `  │ ${cols.map(([h], i) => h.padEnd(widths[i])).join(" │ ")} │`;
  const body = cells.map(row);
  // A line between rows keeps long tables easy to follow across the screen.
  const between = rule("├", "┼", "┤");
  return [rule("┌", "┬", "┐"), header, rule("╞", "╪", "╡").replace(/─/g, "═"), body.join(`\n${between}\n`), rule("└", "┴", "┘")].join("\n");
}

/**
 * The same records as boxed cards, one per record, every field on its own line and nothing cut
 * off. Used when a table would be wider than the terminal (or with --layout cards).
 */
export function cards(rows, cols, title = (r, i) => `Record ${i + 1}`) {
  if (!rows.length) return "  (none)";
  const label = Math.max(...cols.map(([h]) => h.length));
  return rows
    .map((r, i) => {
      const head = `  ┌─ ${title(r, i)} `;
      const lines = cols.map(([h, f]) => `  │ ${h.padEnd(label)}  ${String(f(r) ?? "").replace(/\s+/g, " ").trim()}`);
      return [head + "─".repeat(Math.max(4, 60 - head.length)), ...lines, `  └${"─".repeat(58)}`].join("\n");
    })
    .join("\n");
}

/**
 * Table or cards: --layout table|cards, or by default a table when it fits the terminal and
 * cards when it doesn't (a wrapped table is unreadable). Output to a file or pipe: a table.
 */
export function grid(rows, cols, ctx = {}, { title } = {}) {
  const wanted = String(ctx.opts?.layout || "auto").toLowerCase();
  if (!["auto", "table", "cards"].includes(wanted)) throw new CliError('--layout must be "table", "cards" or "auto".');
  const t = table(rows, cols);
  const width = t.split("\n")[0].length;
  if (wanted === "table" || (wanted === "auto" && (!ctx.width || width <= ctx.width))) return t;
  const why = wanted === "auto" ? `\n  (Shown as cards: the table is ${width} characters wide, this terminal ${ctx.width}. Use --layout table to force a table, e.g. in a maximised window.)` : "";
  return `${cards(rows, cols, title)}${why}`;
}

// Cell helpers. "—" = empty / doesn't apply; "Not recorded" = IsokoHub doesn't store it.
const NONE = "—";
const dash = (v) => (v === null || v === undefined || v === "" ? NONE : v);
const yes = (b) => (b === null || b === undefined ? NONE : b ? "Yes" : "No");
const at = (d) => (d ? when(d) : NONE);
const money = (n) => (n === null || n === undefined ? NONE : `${Number(n).toLocaleString("en-US")} RWF`);
const since = (d, reason) => (d ? `${when(d)}${reason ? ` (${reason})` : ""}` : NONE);
const LEGEND = "  — = empty or not applicable · Not recorded = IsokoHub doesn't store this · times in UTC";

const pageTable = (data, cols) => `${table(data.items, cols)}\n  Page ${data.page}/${data.pages}, ${data.total} total`;
const when = (d) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") : "");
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
  ["ID", (r) => r.id], ["User Reference", (r) => dash(r.userRef)], ["Name", (r) => r.name], ["Email", (r) => r.email], ["Phone", (r) => dash(r.phone)], ["Address", (r) => dash(r.address)],
  ["Pending email", (r) => dash(r.pendingEmail)], ["Status", (r) => r.status], ["Email verified", (r) => (r.emailVerifiedAt ? at(r.emailVerifiedAt) : "No")],
  ["Sign-in", (r) => r.signInMethods], ["Orders", (r) => r.orders], ["Spent (completed)", (r) => money(r.totalSpent)], ["Last order", (r) => at(r.lastOrderAt)],
  ["Reviews", (r) => r.reviews], ["Favourites", (r) => r.favorites],
  ["Business", (r) => [r.relationships.ownsBusiness && "owner", r.relationships.businessMemberships && `staff in ${r.relationships.businessMemberships}`].filter(Boolean).join(", ") || NONE],
  ["Admin appointment", (r) => (r.relationships.adminAppointments ? "Yes" : "No")], ["Applications", (r) => r.relationships.applications],
  ["Joined", (r) => at(r.createdAt)], ["Suspended", (r) => since(r.suspendedAt, r.suspendedReason)], ["Last sign-in", () => "Not recorded"],
];
const customerPage = (d, c) => `${grid(d.items, CUSTOMER_COLUMNS, c, { title: (r) => `Customer #${r.id} · ${r.name}` })}\n  Page ${d.page}/${d.pages}, ${d.total} total\n${LEGEND}`;
def("customer:list", { area: "Customers", kind: READ, summary: "List customers with every recorded detail (--status active|suspended|unverified, --page, --layout)", run: async (c) => c.svc.reports.enrichCustomers(c.reader, await c.svc.customers.list(c.reader, pageQuery(c.opts))), show: customerPage });
def("customer:search", { area: "Customers", kind: READ, summary: "Search customers by name, email, phone, id or 8-digit User Reference (--q <text>)", run: async (c) => { if (!c.opts.q && !c.opts._[0]) throw new CliError("Give --q <text>"); return c.svc.reports.enrichCustomers(c.reader, await c.svc.customers.list(c.reader, { ...pageQuery(c.opts), q: c.opts.q ?? c.opts._[0] })); }, show: customerPage });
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
  ["Cuisine", (r) => dash(r.cuisineIfFood)], ["Owner", (r) => r.owner.name], ["Owner User Reference", (r) => dash(r.owner.userRef)], ["Owner email", (r) => r.owner.email], ["Owner phone", (r) => dash(r.owner.phone)],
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
def("vendor:search", { area: "Vendors and businesses", kind: READ, summary: "Search businesses by shop, owner, location, id or the owner's 8-digit User Reference (--q)", run: async (c) => { if (!c.opts.q && !c.opts._[0]) throw new CliError("Give --q <text>"); return c.svc.reports.enrichVendors(c.reader, await c.svc.vendors.list(c.reader, { ...pageQuery(c.opts), q: c.opts.q ?? c.opts._[0] })); }, show: vendorPage });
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
def("vendor:sessions:revoke", { area: "Vendors and businesses", kind: REMOVE, reason: true, summary: "End every session of the business owner (--id)", preview: (c) => describeBusiness(c), run: (c) => c.svc.vendors.endSessions(c.actor, idArg(c.opts), c.reason) });
def("vendor:password-reset", { area: "Vendors and businesses", kind: REMOVE, reason: true, summary: "Email the business owner a password-reset code (--id)", preview: (c) => describeBusiness(c), run: (c) => c.svc.vendors.passwordReset(c.actor, idArg(c.opts), c.reason) });

// Platform administrators
const ADMIN_COLUMNS = [
  ["ID", (r) => r.id], ["User Reference", (r) => dash(r.userRef)], ["Name", (r) => r.name], ["Email", (r) => r.email], ["Phone", (r) => dash(r.phone)], ["Status", (r) => r.status],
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
def("admin:search", { area: "Platform administrators", kind: READ, summary: "Search administrators by name, email, id or 8-digit User Reference (--q, --page, --page-size)", run: async (c) => c.svc.reports.enrichAdmins(c.reader, await c.svc.admins.list(c.reader, { ...pageQuery(c.opts), q: c.opts.q ?? c.opts._[0] })), show: adminPageRows });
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
      d.candidate && `  Candidate:     ${d.candidate.name} <${d.candidate.email}> (account #${d.candidate.id}, User Reference: ${dash(d.candidate.userRef)})`,
      d.application && `  Application:   #${d.application.id} for "${d.application.vacancy}", status ${d.application.status}`,
      d.administrator ? `  Administrator: #${d.administrator.id} ${d.administrator.name} <${d.administrator.email}> (User Reference: ${dash(d.administrator.userRef)}), status ${d.administrator.status} (${d.administrator.source.toLowerCase()} appointment)` : "  Administrator: not appointed yet",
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
def("admin:reset-2fa", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, summary: "Reset an administrator's 2FA; prints a one-time PIN once [Owner code] (--id)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.resetTwoFactor(c.actor, idArg(c.opts), c.reason), show: (d) => `\n  One-time enrolment PIN (valid ${d.pinValidMinutes} minutes, shown once, give it over a trusted channel):\n\n      ${d.enrollmentPin}\n` });
def("admin:password-reset", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, summary: "Email an administrator a password-reset code; 2FA still required [Owner code] (--id)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.passwordReset(c.actor, idArg(c.opts), c.reason) });
def("admin:invitation:resend", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, summary: "New onboarding link (old one stops working) [Owner code] (--id)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.resendInvitation(c.actor, idArg(c.opts), c.reason) });
def("admin:responsibility:add", { area: "Platform administrators", kind: GRANT, reason: true, needKeys: true, summary: "Add a responsibility [Owner code] (--id, --key)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.addResponsibility(c.actor, idArg(c.opts), c.opts.key, c.reason) });
def("admin:responsibility:remove", { area: "Platform administrators", kind: REMOVE, ownerAuthorization: true, reason: true, summary: "Remove a responsibility (permissions another source still gives stay) (--id, --key)", preview: (c) => describeAdmin(c), run: (c) => c.svc.admins.removeResponsibility(c.actor, idArg(c.opts), c.opts.key, c.reason) });

// Owner
def("owner:status", { area: "Platform owner", kind: READ, summary: "Owner account and security state", run: (c) => c.svc.owner.status(c.reader) });
const PEOPLE_COLUMNS = [
  ["Role", (r) => r.role], ["ID", (r) => r.id], ["User Reference", (r) => dash(r.userRef)], ["Name", (r) => r.name], ["Email", (r) => r.email], ["Phone", (r) => dash(r.phone)],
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
  summary: "Find any account (customer, vendor, candidate, administrator, owner) by its 8-digit User Reference (--ref)",
  run: (c) => c.svc.reports.findByUserRef(c.reader, c.opts.ref ?? c.opts._[0]),
  show: (d) => [
    `  User Reference: ${d.userRef}`,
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
    ["App", (r) => r.applicationId], ["User Reference", (r) => dash(r.userRef)], ["Applicant", (r) => r.name], ["Email", (r) => r.email], ["Position", (r) => r.vacancy], ["Applied", (r) => at(r.submittedAt)],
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

/**
 * Runs one command. `io` = { print, error, isTTY, ask(q), askHidden(q) }. `deps` = { svc, preflight,
 * assertOwnerReady, ownerTerminalActor, hostLabel, verifyReadOnly, runExternal }. Returns an exit code.
 */
export async function run(argv, io, deps) {
  const opts = parseArgs(argv);
  const name = opts._.shift();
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
    // 1. Target and 2. preflight, before anything else.
    status(`Database: ${deps.hostLabel()}`);
    const needsOwnerAuthorization = kind === GRANT || !!cmd.ownerAuthorization;
    await deps.preflight({ needKeys: !!cmd.needKeys || needsOwnerAuthorization });
    const reader = terminalActor("read-only", { host: deps.hostLabel() });
    // Previews of write commands always mask: their target is shown before any check.
    const ctx = { opts, io, svc: deps.svc, reader, show: false, command: name, width: io.columns };

    if (kind === READ) {
      // 3. Read-only connection, proven before running.
      if (!(await deps.verifyReadOnly())) throw new CliError("Couldn't open a read-only database connection. Nothing was run.");
      status("Connection: read-only");
      const data = await cmd.run(ctx);
      // 3b. Reveal: the owner's code and an audit record BEFORE anything unmasked is printed.
      if (reveal) await authorizeReveal(data, { name, io, deps, status, opts });
      const safe = masked(data, reveal, !!opts.json);
      io.print(opts.json || !cmd.show ? JSON.stringify(safe, null, 2) : cmd.show(safe, ctx));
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
    io.print(opts.json || !cmd.show ? JSON.stringify(safe, null, 2) : cmd.show(safe, ctx));
    return 0;
  } catch (err) {
    const msg = err instanceof CliError || err?.name === "Refused" || err?.constructor?.name === "Refused" ? err.message : err?.statusCode || err?.status ? err.message : `Unexpected error (${err?.code || err?.name || "error"}). Nothing more was changed.`;
    io.error(`✗ ${msg}`);
    return 1;
  }
}
