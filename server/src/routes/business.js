// /api/v1/business: business staff (the employee's side): accept an invitation, list the
// businesses I work for. Acting inside a business uses /api/v1/vendor with X-Business-Id.
import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import { requireRole } from "../middleware/roleGuard.js";
import * as staff from "../business/staff.js";

const router = Router();
const handle = (fn) => async (req, res, next) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    next(err);
  }
};
router.use("/business", authenticate, requireRole("CUSTOMER", "VENDOR"));
router.get("/business/mine", handle((req) => staff.myBusinesses(req)));
router.post("/business/invitations/accept", handle((req) => staff.accept(req, req.body?.token)));
export default router;
