// What the public marketplace may show and sell. One definition, used by the catalogue, order
// creation and favourites, so a pending, rejected or suspended business (or one whose owner's
// login is suspended) is hidden everywhere and can't receive new orders. Nothing is deleted:
// the shop, its menu, orders and reviews stay and reappear when it is approved/reinstated.

/** Prisma `where` for a Vendor the public may see and order from. */
// In the offline workspace a Production business can also be suspended LOCALLY, through its
// overlay row (VendorLocalOverlay; the mirrored row itself is read-only). Production has no
// overlay rows, so there the extra condition is always true.
export const VISIBLE_VENDOR = Object.freeze({ approval_status: "APPROVED", suspended_at: null, user: { suspended_at: null }, NOT: { local_overlay: { is: { suspended_at: { not: null } } } } });

/** Same rule for a loaded vendor (with `user.suspended_at` loaded). */
export function isVendorVisible(v) {
  return !!v && v.approval_status === "APPROVED" && !v.suspended_at && !v.user?.suspended_at && !v.local_overlay?.suspended_at;
}

/** Reviews shown publicly (moderation hides, never deletes). */
export const VISIBLE_REVIEW = Object.freeze({ hidden_at: null });

/**
 * Prisma `where` for a listing (MenuItem) the public may see: not archived by its business, not
 * removed by IsokoHub, and its business visible. Availability ("sold out") is separate: an
 * unavailable item is still shown, just not orderable.
 */
export const VISIBLE_ITEM = Object.freeze({ is_archived: false, removed_at: null, vendor: VISIBLE_VENDOR });

/**
 * The permanent public business identifier, e.g. SHOP-000124. Derived from the Vendor's
 * database id, which is assigned by the database, unique, never reused and never editable,
 * so every business (existing or new) has exactly one, with nothing to backfill.
 */
export const businessCode = (id) => `SHOP-${String(id).padStart(6, "0")}`;

/** The Vendor id in "SHOP-000124" / "shop-124" (null if it isn't one). */
export function parseBusinessCode(text) {
  const m = /^\s*shop-0*(\d{1,9})\s*$/i.exec(String(text || ""));
  return m ? Number(m[1]) : null;
}
