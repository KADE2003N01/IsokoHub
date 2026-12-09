// What the public marketplace may show and sell. One definition, used by the catalogue, order
// creation and favourites, so a pending, rejected or suspended business (or one whose owner's
// login is suspended) is hidden everywhere and can't receive new orders. Nothing is deleted:
// the shop, its menu, orders and reviews stay and reappear when it is approved/reinstated.

/** Prisma `where` for a Vendor the public may see and order from. */
export const VISIBLE_VENDOR = Object.freeze({ approval_status: "APPROVED", suspended_at: null, user: { suspended_at: null } });

/** Same rule for a loaded vendor (with `user.suspended_at` loaded). */
export function isVendorVisible(v) {
  return !!v && v.approval_status === "APPROVED" && !v.suspended_at && !v.user?.suspended_at;
}

/** Reviews shown publicly (moderation hides, never deletes). */
export const VISIBLE_REVIEW = Object.freeze({ hidden_at: null });
