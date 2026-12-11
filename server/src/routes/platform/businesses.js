// /api/v1/platform/businesses: businesses (Vendor) and their owners' accounts.
import { Router } from "express";
import * as vendors from "../../platform/vendors/service.js";
import { handle, signedIn, change, body, changeAs } from "./util.js";

const router = Router();
router.get("/businesses", ...signedIn, handle((req) => vendors.list(req.actor, req.query)));
router.get("/businesses/applications", ...signedIn, handle((req) => vendors.applications(req.actor, req.query)));
router.get("/businesses/:id", ...signedIn, handle((req) => vendors.get(req.actor, req.params.id)));
router.get("/businesses/:id/audit", ...signedIn, handle((req) => vendors.auditHistory(req.actor, req.params.id, req.query)));
router.post("/businesses/:id/review", ...changeAs("businesses.review"), handle((req) => vendors.review(req.actor, req.params.id, body(req), req)));
router.post("/businesses/:id/verify", ...changeAs("businesses.review"), handle((req) => vendors.markVerified(req.actor, req.params.id, body(req), req)));
router.post("/businesses/:id/suspend", ...changeAs("businesses.suspend"), handle((req) => vendors.suspendBusiness(req.actor, req.params.id, body(req).reason, req)));
router.post("/businesses/:id/reinstate", ...changeAs("businesses.suspend"), handle((req) => vendors.reinstateBusiness(req.actor, req.params.id, body(req).reason, req)));
router.post("/businesses/:id/account/suspend", ...changeAs("businesses.owner_account"), handle((req) => vendors.suspendAccount(req.actor, req.params.id, body(req).reason, req)));
router.post("/businesses/:id/account/reinstate", ...changeAs("businesses.owner_account"), handle((req) => vendors.reinstateAccount(req.actor, req.params.id, body(req).reason, req)));
router.post("/businesses/:id/sessions/end", ...changeAs("businesses.owner_account"), handle((req) => vendors.endSessions(req.actor, req.params.id, body(req).reason, req)));
router.post("/businesses/:id/password-reset", ...changeAs("businesses.owner_account"), handle((req) => vendors.passwordReset(req.actor, req.params.id, body(req).reason, req)));
export default router;
