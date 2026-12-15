// One rule for every People table: each row shows the SAME set of action icons and a tick box.
// When an action can't be used on a row it is shown greyed out with the reason (never hidden),
// so no row looks like it is "missing" something. The one row that is different is your own
// account (the one signed in now): you can't tick it or act on it from these lists.
// The server still enforces every rule; this only decides what the screen offers.

export const HINT = {
  self: "This is your own account; you can't act on it from here",
  deleted: "This account was already deleted",
  revoked: "Access was already revoked permanently",
  owner: "Only the platform owner can do this",
  perm: "Your responsibilities don't include this",
};

/** Is `userId` the account signed in to the platform right now? */
export const isSelf = (platform, userId) => userId != null && platform?.me?.user?.id === userId;

/**
 * Why an action is not available on a row ("" when it is).
 * `block`: the row's own reason (self / deleted / revoked), checked first.
 * `need`: "owner" for owner-only, a permission key, or nothing.
 */
export function whyNot(platform, block, need) {
  if (block) return block;
  if (need === "owner") return platform?.isOwner ? "" : HINT.owner;
  if (need && !platform?.can?.(need)) return HINT.perm;
  return "";
}

/** `{ disabled, hint }` to spread into a RowActions action. */
export function guard(platform, block, need) {
  const hint = whyNot(platform, block, need);
  return { disabled: !!hint, hint };
}
