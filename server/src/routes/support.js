// /api/v1/support: customers and vendors open support cases / disputes and follow them.
import { Router } from "express";
import { authenticate } from "../middleware/auth.js";
import * as support from "../platform/support/service.js";

const router = Router();
const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json(await fn(req));
  } catch (err) {
    next(err);
  }
};
router.get("/support/cases", authenticate, handle((req) => support.myCases(req.user)));
router.post("/support/cases", authenticate, handle((req) => support.openCase(req.user, req.body, req), 201));
router.get("/support/cases/:id", authenticate, handle((req) => support.myCase(req.user, req.params.id)));
router.post("/support/cases/:id/messages", authenticate, handle((req) => support.requesterReply(req.user, req.params.id, req.body)));
export default router;
