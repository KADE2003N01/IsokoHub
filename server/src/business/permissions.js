// Business (vendor-side) permissions for staff of ONE business. Completely separate from
// platform permissions (src/platform/permissions.js): none of these reaches outside the business,
// and no platform account can be business staff. The business owner (the vendor account that
// created the shop) holds all of them implicitly and is the only one who manages staff.
export const BUSINESS_PERMISSIONS = {
  "orders.view": "See the shop's orders",
  "orders.manage": "Accept, prepare, complete or cancel orders",
  "menu.manage": "Add and change items (products and services)",
  "promos.manage": "Create and change promo codes",
  "reviews.reply": "Reply to customer reviews",
  "stats.view": "See shop statistics",
  "profile.manage": "Change the shop profile, hours and open/closed status",
};

export const OWNER_ONLY_BUSINESS = ["staff.manage", "application.manage"];

export function cleanBusinessPermissions(list) {
  const items = Array.isArray(list) ? list : String(list || "").split(",");
  const out = new Set();
  for (const raw of items) {
    const p = String(raw).trim();
    if (!p) continue;
    if (!BUSINESS_PERMISSIONS[p]) {
      const e = new Error(`Unknown business permission "${p}".`);
      e.status = 400;
      throw e;
    }
    out.add(p);
  }
  return [...out].sort();
}
