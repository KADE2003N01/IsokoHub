// Platform (Admin Portal) permissions: fixed strings defined here.
//
// An administrator's EFFECTIVE permissions are worked out on the server on every request:
//   union( permissions of each assigned Responsibility )  ∪  individual grants (PlatformAdmin.permissions)
// filtered to the keys below. Removing a responsibility therefore removes only what no other
// responsibility or grant still provides. Nothing is ever trusted from the session token.
//
// The platform owner holds all of them implicitly, plus the owner-only powers, which can never
// be given to an administrator. Platform permissions are separate from business (vendor/staff)
// permissions (src/business/permissions.js): none of these lets anyone act inside a business.

export const PERMISSIONS = {
  "customers.view": "See customer accounts and their orders",
  "customers.suspend": "Suspend or reinstate customer accounts",
  "customers.sessions": "End a customer's sessions",
  "customers.password_reset": "Send a customer a password-reset email",
  "businesses.view": "See businesses and vendors",
  "businesses.review": "Review vendor applications (approve / reject)",
  "businesses.suspend": "Suspend or reinstate businesses and vendor accounts",
  "businesses.sessions": "End a vendor's sessions",
  "orders.view": "See orders",
  "payments.view": "See payment records and financial summaries",
  "marketplace.view": "See shops, items and categories",
  "marketplace.manage": "Manage marketplace categories",
  "reviews.moderate": "Hide or restore reviews",
  "website.manage": "Change the website's photos, videos and page content",
  "support.view": "See support cases",
  "support.manage": "Reply to, assign, escalate and resolve support cases",
  "analytics.view": "See analytics and reports",
  "audit.view": "See the audit log (except administrator and owner activity)",
  "recruitment.view": "See vacancies and applications",
  "recruitment.assist": "Shortlist, request information, schedule interviews, add notes",
  "candidates.suspend": "Suspend or reinstate candidate accounts",
};

/**
 * Owner-only powers. Never stored as grants and never assignable.
 * personal_data.reveal: show unmasked personal data (emails, phones, addresses, IPs) in the
 * terminal. Each use needs the owner's current authenticator code and is audited.
 */
export const OWNER_ONLY = ["admins.manage", "recruitment.decide", "settings.manage", "audit.admin_activity", "personal_data.reveal"];

/**
 * Starting sets used by the terminal's --preset (legacy admin:add). The same bundles exist as
 * Responsibility rows (migration 7), which is what new appointments use.
 */
export const PRESETS = {
  support: ["customers.view", "orders.view", "support.view"],
  verification: ["businesses.view", "marketplace.view"],
  orders: ["orders.view", "customers.view", "businesses.view"],
  finance: ["payments.view", "orders.view", "analytics.view"],
  marketplace: ["marketplace.view", "reviews.moderate", "businesses.view"],
};

/** Clean, sorted list of known, assignable permission keys (throws on anything else). */
export function resolvePermissions({ list = "", preset = "" } = {}) {
  const out = new Set();
  if (preset) {
    const p = PRESETS[preset];
    if (!p) throw new Error(`Unknown preset "${preset}". Choose one of: ${Object.keys(PRESETS).join(", ")}`);
    p.forEach((x) => out.add(x));
  }
  const items = Array.isArray(list) ? list : String(list).split(",");
  for (const raw of items) {
    const name = String(raw).trim();
    if (!name) continue;
    if (OWNER_ONLY.includes(name)) throw new Error(`"${name}" belongs to the platform owner only and can't be given to an administrator.`);
    if (!PERMISSIONS[name]) throw new Error(`Unknown permission "${name}". Known permissions: ${Object.keys(PERMISSIONS).join(", ")}`);
    out.add(name);
  }
  return [...out].sort();
}

/**
 * Effective permissions of a loaded user. `user.platform_admin` may include
 * `responsibilities: [{ responsibility: { permissions } }]`.
 */
export function effectivePermissions(user) {
  if (user?.role === "PLATFORM_OWNER") return Object.keys(PERMISSIONS);
  const admin = user?.platform_admin;
  if (!admin) return [];
  const out = new Set(admin.permissions || []);
  for (const r of admin.responsibilities || []) for (const p of r.responsibility?.permissions || []) out.add(p);
  return [...out].filter((p) => PERMISSIONS[p]).sort();
}

/** Prisma include that loads what effectivePermissions needs. */
export const ADMIN_WITH_PERMISSIONS = {
  select: {
    status: true,
    permissions: true,
    activated_at: true,
    invitation_accepted_at: true,
    recovery_codes_acknowledged_at: true,
    responsibilities: { select: { responsibility_key: true, responsibility: { select: { name: true, permissions: true } } } },
  },
};
