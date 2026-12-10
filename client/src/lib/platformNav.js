// Admin Portal sections (12). `any`: an admin sees the section if they hold at least one of
// these permissions. `ownerOnly`: never shown to admins. This only decides what the menu
// shows; the server checks every request itself and returns only what the account may see.
export const SECTIONS = [
  { key: "overview", path: "", label: "Overview", icon: "overview" },
  { key: "customers", path: "customers", label: "Customers", icon: "customers", any: ["customers.view"] },
  { key: "businesses", path: "businesses", label: "Businesses & vendors", icon: "businesses", any: ["businesses.view", "businesses.review"] },
  { key: "administrators", path: "administrators", label: "Administrators", icon: "admins", ownerOnly: true },
  { key: "recruitment", path: "recruitment", label: "Recruitment", icon: "recruitment", any: ["recruitment.view"] },
  { key: "marketplace", path: "marketplace", label: "Marketplace", icon: "marketplace", any: ["marketplace.view", "reviews.moderate"] },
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

export const sectionByKey = (key) => SECTIONS.find((s) => s.key === key);
