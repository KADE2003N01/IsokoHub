// IsokoHub demo marketplace: accounts, shops and items that are demonstration data, not genuine
// businesses or customers.
//
// Which accounts are demo: the Owner-only setting `demo.account_ids` (platform/settings.js), and
// only those of them whose email ends in @example.com (a reserved domain that never receives
// mail). Both must hold, so a mistyped id can never turn a genuine account into a demo one.
// A demo shop is a shop whose owner account is a demo account.
//
// What that changes (enforced on the server; the client only labels):
//   - Shops and items are labelled Demo (GET /marketplace/demo lists the demo shop ids).
//   - Genuine customers can't order from demo shops; demo customers can't order from genuine
//     shops (routes/customer.js).
//   - Demo accounts never see genuine customers' details (routes/vendor.js), never act inside a
//     genuine business (business/context.js), and are never sent email (services/authService.js).
//   - demoRefusal() (demoRules.js): what a signed-in demo account may change (middleware/auth.js).
import prisma from "./prisma.js";
import * as settings from "../platform/settings.js";
import { DEMO_EMAIL_DOMAIN } from "./demoRules.js";

export { DEMO_EMAIL_DOMAIN, isDemoEmail } from "./demoRules.js";
import { createDemoDirectory, DemoStatusUnavailable } from "./demoDirectory.js";

export { DemoStatusUnavailable };

// Fail-safe (demoDirectory.js): a failed read keeps the last-known-good list; with none, callers
// get DemoStatusUnavailable (a 503) instead of "no demo accounts".
const directory = createDemoDirectory({
  readIds: () => settings.getStrict("demo.account_ids"),
  readEdits: () => settings.getStrict("demo.edits_enabled"),
  findDemoUsers: async (ids) =>
    (
      await prisma.user.findMany({
        where: { id: { in: ids }, role: { in: ["VENDOR", "CUSTOMER"] }, email: { endsWith: DEMO_EMAIL_DOMAIN, mode: "insensitive" } },
        select: { id: true },
      })
    ).map((r) => r.id),
  findShops: (userIds) => prisma.vendor.findMany({ where: { user_id: { in: userIds } }, select: { id: true, user_id: true } }),
  onStale: (error) => console.warn(`Demo accounts: refresh failed, using the last-known-good list (${error?.code || error?.name || "error"})`),
});

/** Ids of the demo accounts (listed AND @example.com). Throws DemoStatusUnavailable if unknown. */
export const demoAccountIds = () => directory.accountIds();
/** Ids of the demo shops (owned by a demo account). Throws DemoStatusUnavailable if unknown. */
export const demoVendorIds = () => directory.vendorIds();
export const isDemoUser = (userId) => directory.isDemoUser(userId);
/** A shop is demo when its owner account is a demo account. Pass the shop's owner user id. */
export const isDemoShopOwner = (ownerUserId) => directory.isDemoUser(ownerUserId);
/** Unknown → false (read-only). */
export const demoEditsEnabled = () => directory.editsEnabled();
/** For tests: forget the cached lists. */
export const resetDemoCache = () => directory.reset();

// The pure rules (no database) live in demoRules.js so they can be unit-tested on their own.
export { demoRefusal, DEMO_LOCKED_SHOP_FIELDS } from "./demoRules.js";
