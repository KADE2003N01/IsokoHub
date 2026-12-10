// User Reference numbers: permanent eight-digit identifiers, one scope for every role.
// They are generated and protected by the database (migration h_user_reference_numbers);
// this module only recognises them in search input. Never shown on public pages.

export const USER_REF_PATTERN = /^[1-9][0-9]{7}$/;

/** "4827 1639", "4827-1639" or "48271639" → "48271639"; anything else → null. */
export function parseUserRef(input) {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const s = String(input).trim().replace(/[\s-]/g, "");
  return USER_REF_PATTERN.test(s) ? s : null;
}

/** Prisma OR-clause additions for a search box: matches a User Reference exactly. */
export function userRefClauses(q, path = (ref) => ({ user_ref: ref })) {
  const ref = parseUserRef(q);
  return ref ? [path(ref)] : [];
}
