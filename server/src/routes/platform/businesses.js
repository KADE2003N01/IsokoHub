// /api/v1/platform/businesses: businesses (Vendor) and their owners' accounts.
import { Router } from "express";
import * as vendors from "../../platform/vendors/service.js";
import { handle, signedIn, change, body } from "./util.js";

const router = Router();
router.get("/businesses", ...signedIn, handle((req) => vendors.list(req.actor, req.query)));
router.get("/businesses/applications", ...signedIn, handle((req) => vendors.applications(req.actor, req.query)));
router.get("/businesses/:id", ...signedIn, handle((req) => vendors.get(req.actor, req.params.id)));
router.get("/businesses/:id/audit", ...signedIn, handle((req) => vendors.auditHistory(req.actor, req.params.id, req.query)));
router.post("/businesses/:id/review", ...change, handle((req) => vendors.review(req.actor, req.params.id, body(req), req)));
router.post("/businesses/:id/verify", ...change, handle((req) => vendors.markVerified(req.actor, req.params.id, body(req), req)));
router.post("/businesses/:id/suspend", ...change, handle((req) => vendors.suspendBusiness(req.actor, req.params.id, body(req).reason, req)));
router.post("/businesses/:id/reinstate", ...change, handle((req) => vendors.reinstateBusiness(req.actor, req.params.id, body(req).reason, req)));
router.post("/businesses/:id/account/suspend", ...change, handle((req) => vendors.suspendAccount(req.actor, req.params.id, body(req).reason, req)));
router.post("/businesses/:id/account/reinstate", ...change, handle((req) => vendors.reinstateAccount(req.actor, req.params.id, body(req).reason, req)));
router.post("/businesses/:id/sessions/end", ...change, handle((req) => vendors.endSessions(req.actor, req.params.id, body(req).reason, req)));
router.post("/businesses/:id/password-reset", ...change, handle((req) => vendors.passwordReset(req.actor, req.params.id, body(req).reason, req)));
export default router;
