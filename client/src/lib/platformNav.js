// Admin Portal sections (13). `any`: an admin sees the section if they hold at least one of
// these permissions. `ownerOnly`: never shown to admins. This only decides what the menu
// shows; the server checks every request itself and returns only what the account may see.
export const SECTIONS = [
  { key: "overview", path: "", label: "Overview", icon: "overview" },
  // People: every account type in one place, one tab per type (each tab has its own permission).
  { key: "people", path: "people", label: "People", icon: "customers", any: ["customers.view", "businesses.view", "recruitment.view"], alsoActive: ["customers"] },
  // `menu: false`: reached through People (tabs) and record pages, not listed in the menu.
  { key: "customers", path: "customers", label: "Customers", icon: "customers", any: ["customers.view"], menu: false },
  { key: "businesses", path: "businesses", label: "Businesses & vendors", icon: "businesses", any: ["businesses.view", "businesses.review"] },
  { key: "administrators", path: "administrators", label: "Administrators", icon: "admins", ownerOnly: true, menu: false },
  { key: "recruitment", path: "recruitment", label: "Recruitment", icon: "recruitment", any: ["recruitment.view"] },
  { key: "marketplace", path: "marketplace", label: "Marketplace", icon: "marketplace", any: ["marketplace.view", "reviews.moderate"] },
  // Website: the site's own photos (Site images) and the blocks placed on its pages (Page content).
  { key: "website", path: "website", label: "Website", icon: "website", any: ["website.manage"] },
  { key: "collections", path: "collections", label: "Collections", icon: "collections", ownerOnly: true },
  { key: "orders", path: "orders", label: "Orders & payments", icon: "orders", any: ["orders.view", "payments.view"] },
  { key: "support", path: "support", label: "Support & disputes", icon: "support", any: ["support.view"] },
  { key: "analytics", path: "analytics", label: "Analytics & reports", icon: "analytics", any: ["analytics.view"] },
  { key: "settings", path: "settings", label: "Platform settings", icon: "settings", ownerOnly: true },
  { key: "security", path: "security", label: "Security & audit log", icon: "security" },
];

export function visibleSections(me) {
  if (!me) return [];
  if (me.isOwner) return SECTIONS;
  const perms = me.permissions || [];
  return SECTIONS.filter((s) => !s.ownerOnly && (!s.any || s.any.some((p) => perms.includes(p))));
}

/** The sections listed in the menu. */
export const menuSections = (me) => visibleSections(me).filter((s) => s.menu !== false);

/** People tabs this account may see (the owner sees all four). */
export function peopleTabs(me) {
  if (!me) return [];
  const can = (p) => me.isOwner || (me.permissions || []).includes(p);
  return [
    can("customers.view") && { key: "customers", label: "Customers" },
    can("businesses.view") && { key: "vendors", label: "Vendors" },
    can("recruitment.view") && { key: "candidates", label: "Candidates" },
    me.isOwner && { key: "administrators", label: "Administrators" },
  ].filter(Boolean);
}

export const sectionByKey = (key) => SECTIONS.find((s) => s.key === key);
