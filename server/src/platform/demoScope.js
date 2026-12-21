// Demo marketplace data in the Admin Portal (see utils/demo.js for what is demo).
//
// Figures and reports leave demo shops, demo accounts and their orders OUT by default, so
// genuine marketplace activity is never mixed with demonstration data. The Owner may include
// them on purpose (?includeDemo=1) when reviewing a demonstration; for anyone else the flag is
// ignored. Lists of businesses still show demo shops, always labelled Demo.
//
// Fail-safe: if demo status can't be established, utils/demo.js throws DemoStatusUnavailable and
// the request answers 503. It never falls back to "no demo data" (which would mix demo into the
// genuine figures).
import { AppError } from "../utils/errors.js";
import { demoAccountIds, demoVendorIds } from "../utils/demo.js";

const isOwner = (actor) => actor?.kind === "terminal" ? !!actor.isOwner : !!actor?.isOwner;
const wantsDemo = (query) => ["1", "true", "yes"].includes(String(query?.includeDemo ?? "").toLowerCase());

/**
 * { included, users: Set, vendors: Set, summary } for this actor and request.
 * `included` is true only when the Owner asked for demo data.
 */
export async function demoScope(actor, query = {}) {
  const [users, vendors] = await Promise.all([demoAccountIds(), demoVendorIds()]);
  const included = wantsDemo(query) && isOwner(actor);
  return {
    included,
    users,
    vendors,
    summary: { included, canInclude: isOwner(actor), shops: vendors.size, accounts: users.size },
  };
}

/** Prisma `where` fragments that leave demo data out (empty when it is included). */
export const genuineVendorWhere = (scope) => (scope.included || !scope.vendors.size ? {} : { id: { notIn: [...scope.vendors] } });
export const genuineOrderWhere = (scope) => (scope.included || !scope.vendors.size ? {} : { vendor_id: { notIn: [...scope.vendors] } });
export const genuineUserWhere = (scope) => (scope.included || !scope.users.size ? {} : { id: { notIn: [...scope.users] } });

/** Ids to leave out of raw SQL (an empty array when demo data is included). */
export const excludedVendorIds = (scope) => (scope.included ? [] : [...scope.vendors]);
export const excludedUserIds = (scope) => (scope.included ? [] : [...scope.users]);

/** Refuses an Admin Portal action that must never apply to a demo shop or account. */
export function refuseForDemo(isDemo, message) {
  if (isDemo) throw new AppError(message, 403, "DEMO_SHOP");
}
