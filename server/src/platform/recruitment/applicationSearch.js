// Search box of the recruitment applications list (Admin Portal → Recruitment → Applications).
// Pure: builds a Prisma `where` fragment and touches no database, so it is unit-tested on its own.
//
// One box matches any of:
//   - the applicant's name or the email of the account that applied (partial, any case);
//     the account is Application → CandidateProfile → User, whatever its role
//     (CANDIDATE, CUSTOMER or VENDOR), never the email snapshot inside application_data;
//   - the applicant's eight-digit Account ID (exact);
//   - the application ID: "APP-000123" as the portal displays it, or the bare number (exact);
//   - the vacancy title (partial, any case).
import { userRefClauses } from "../userRef.js";

export const SEARCH_MAX = 100;
const INT_MAX = 2147483647; // Application.id is a PostgreSQL integer

/** Trimmed search text, at most SEARCH_MAX characters, or null when there is nothing to search. */
export function searchTerm(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim().slice(0, SEARCH_MAX).trim();
  return s || null;
}

/** "APP-000123", "app-123", "APP 123" or "123" → 123; anything else → null. */
export function parseApplicationId(s) {
  const m = /^(?:app[\s-]?)?0*(\d{1,10})$/i.exec(String(s).trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= INT_MAX ? n : null;
}

/** `{ OR: [...] }` for Application.findMany / count, or `{}` when the box is empty. */
export function applicationSearchWhere(raw) {
  const s = searchTerm(raw);
  if (!s) return {};
  const text = { contains: s, mode: "insensitive" };
  const or = [
    { candidate: { user: { name: text } } },
    { candidate: { user: { email: text } } },
    { vacancy: { title: text } },
    ...userRefClauses(s, (ref) => ({ candidate: { user: { user_ref: ref } } })),
  ];
  const id = parseApplicationId(s);
  if (id) or.push({ id });
  return { OR: or };
}
