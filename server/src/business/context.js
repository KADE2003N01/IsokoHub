// Who is acting inside a business, and with which business permissions.
//
//   OWNER  the VENDOR account that owns the shop: every business permission, plus staff
//          management and the marketplace application. (No X-Business-Id header.)
//   STAFF  an ACTIVE BusinessMember of the business named in the X-Business-Id header:
//          exactly the business permissions the owner gave them, nothing else.
// Platform accounts never get here (authenticate() refuses them). The platform's own
// administrators act on businesses only through the Admin Portal, never as staff.
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import { BUSINESS_PERMISSIONS } from "./permissions.js";
import { isDemoShopOwner, isDemoUser } from "../utils/demo.js";

const ALL = Object.keys(BUSINESS_PERMISSIONS);
const FORBIDDEN = () => new AppError("You don't have permission to do this in this business.", 403, "BUSINESS_FORBIDDEN");

export async function businessContext(req, res, next) {
  try {
    if (req.user.role === "CANDIDATE") throw new AppError("Candidate accounts can't access business workspaces.", 403);
    const header = req.headers["x-business-id"];
    if (header !== undefined && header !== "") {
      const vendorId = Number(header);
      if (!Number.isSafeInteger(vendorId) || vendorId <= 0) throw FORBIDDEN();
      const m = await prisma.businessMember.findFirst({ where: { vendor_id: vendorId, user_id: req.user.id, status: "ACTIVE" }, include: { vendor: true } });
      if (!m) throw FORBIDDEN();
      const demo = await isDemoShopOwner(m.vendor.user_id);
      // Demo and genuine never mix: a demo account never works inside a genuine business (it would
      // see genuine customers), and a genuine account never works inside a demo shop (the demo
      // limits apply to demo accounts, so a genuine member could change demo data freely).
      const demoUser = await isDemoUser(req.user.id);
      if (demoUser && !demo) throw new AppError("Demo accounts can't work inside a genuine business.", 403, "DEMO_LOCKED");
      if (!demoUser && demo) throw new AppError("This is an IsokoHub demo shop. Only its demo account can work in it.", 403, "DEMO_LOCKED");
      req.business = { vendor: m.vendor, role: "STAFF", memberId: m.id, permissions: m.permissions.filter((p) => BUSINESS_PERMISSIONS[p]), demo };
      return next();
    }
    if (req.user.role !== "VENDOR") throw new AppError("Forbidden", 403);
    const vendor = await prisma.vendor.findUnique({ where: { user_id: req.user.id } });
    req.business = { vendor, role: "OWNER", permissions: ALL, demo: await isDemoUser(req.user.id) };
    next();
  } catch (err) {
    next(err);
  }
}

/** Route guard: the owner, or staff holding at least one of these business permissions. */
export const allow = (...perms) => (req, res, next) => {
  const b = req.business;
  if (b?.role === "OWNER" || (b && perms.some((p) => b.permissions.includes(p)))) return next();
  next(FORBIDDEN());
};

/** Owner-only route (staff management, marketplace application, creating the shop). */
export function ownerOnly(req, res, next) {
  if (req.business?.role === "OWNER") return next();
  next(new AppError("Only the business owner can do this.", 403, "BUSINESS_OWNER_ONLY"));
}

/** The business's shop, or 404 if the owner hasn't created it yet. */
export function currentVendor(req) {
  if (!req.business?.vendor) throw new AppError("Set up your shop first", 404);
  return req.business.vendor;
}
