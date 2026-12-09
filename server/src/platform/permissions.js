// Platform (Admin Portal) permissions: fixed strings defined here, assigned per admin in
// PlatformAdmin.permissions. The platform owner holds all of them implicitly, plus the
// owner-only powers below, which can never be given to an administrator.
//
// Platform permissions are separate from business (vendor) permissions: none of these
// lets anyone act inside a business, and vendor accounts never hold any of them.

export const PERMISSIONS = {
  "customers.view": "See customer accounts",
  "customers.suspend": "Suspend or reinstate customer accounts",
  "businesses.view": "See businesses and vendors",
  "businesses.suspend": "Suspend or reinstate businesses",
  "orders.view": "See orders",
  "payments.view": "See payment records",
  "marketplace.view": "See shops, items and categories",
  "reviews.moderate": "Hide or restore reviews",
  "support.view": "See support cases",
  "analytics.view": "See analytics and reports",
  "audit.view": "See the audit log (except administrator activity)",
};

/** Owner-only powers. Listed for clarity; never stored as grants and never assignable. */
export const OWNER_ONLY = ["admins.manage", "settings.manage", "audit.admin_activity"];

/** Starting sets for common jobs. A preset is only a shortcut for a list of permissions. */
export const PRESETS = {
  support: ["customers.view", "orders.view", "support.view"],
  verification: ["businesses.view", "marketplace.view"],
  orders: ["orders.view", "customers.view", "businesses.view"],
  finance: ["payments.view", "orders.view", "analytics.view"],
  marketplace: ["marketplace.view", "reviews.moderate", "businesses.view"],
};

/**
 * Turns "a,b" and/or a preset name into a clean, de-duplicated list.
 * Throws with a readable message on anything unknown or owner-only.
 */
export function resolvePermissions({ list = "", preset = "" } = {}) {
  const out = new Set();
  if (preset) {
    const p = PRESETS[preset];
    if (!p) throw new Error(`Unknown preset "${preset}". Choose one of: ${Object.keys(PRESETS).join(", ")}`);
    p.forEach((x) => out.add(x));
  }
  for (const raw of String(list).split(",")) {
    const name = raw.trim();
    if (!name) continue;
    if (OWNER_ONLY.includes(name)) throw new Error(`"${name}" belongs to the platform owner only and can't be given to an administrator.`);
    if (!PERMISSIONS[name]) throw new Error(`Unknown permission "${name}". Known permissions: ${Object.keys(PERMISSIONS).join(", ")}`);
    out.add(name);
  }
  return [...out].sort();
}
