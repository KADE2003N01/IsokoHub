// Admin Portal sections. `any`: an admin sees the section if they hold at least one of
// these permissions. `ownerOnly`: never shown to admins. This only decides what the menu
// shows; the server checks every request itself.
//
// `available: false` = the section's backend isn't built yet: the page says so plainly
// and shows no invented data.
export const SECTIONS = [
  { key: "overview", path: "", label: "Overview", icon: "overview", available: true },
  { key: "customers", path: "customers", label: "Customers", icon: "customers", any: ["customers.view", "customers.suspend"], stage: "B" },
  { key: "businesses", path: "businesses", label: "Businesses & vendors", icon: "businesses", any: ["businesses.view", "businesses.suspend"], stage: "B" },
  { key: "administrators", path: "administrators", label: "Administrators", icon: "admins", ownerOnly: true, stage: "C" },
  { key: "marketplace", path: "marketplace", label: "Marketplace", icon: "marketplace", any: ["marketplace.view", "reviews.moderate"], stage: "B" },
  { key: "orders", path: "orders", label: "Orders & payments", icon: "orders", any: ["orders.view", "payments.view"], stage: "B" },
  { key: "support", path: "support", label: "Support & disputes", icon: "support", any: ["support.view"], stage: "D", note: "Support cases and disputes need their own data model, which hasn't been approved yet." },
  { key: "analytics", path: "analytics", label: "Analytics & reports", icon: "analytics", any: ["analytics.view"], stage: "B" },
  { key: "settings", path: "settings", label: "Platform settings", icon: "settings", ownerOnly: true, stage: "D", note: "Platform settings need their own data model, which hasn't been approved yet." },
  { key: "security", path: "security", label: "Security & audit log", icon: "security", any: ["audit.view"], stage: "B" },
];

export function visibleSections(me) {
  if (!me) return [];
  if (me.isOwner) return SECTIONS;
  const perms = me.permissions || [];
  return SECTIONS.filter((s) => !s.ownerOnly && (!s.any || s.any.some((p) => perms.includes(p))));
}

export const sectionByKey = (key) => SECTIONS.find((s) => s.key === key);
