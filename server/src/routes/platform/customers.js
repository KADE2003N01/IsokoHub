// /api/v1/platform/customers: customer management (customers.* permissions; services check).
import { Router } from "express";
import * as customers from "../../platform/customers/service.js";
import { handle, signedIn, change, body, changeAs } from "./util.js";

const router = Router();
router.get("/customers", ...signedIn, handle((req) => customers.list(req.actor, req.query)));
router.get("/customers/:id", ...signedIn, handle((req) => customers.get(req.actor, req.params.id)));
router.get("/customers/:id/orders", ...signedIn, handle((req) => customers.orders(req.actor, req.params.id, req.query)));
router.get("/customers/:id/audit", ...signedIn, handle((req) => customers.auditHistory(req.actor, req.params.id, req.query)));
router.post("/customers/:id/suspend", ...changeAs("customers.account"), handle((req) => customers.suspend(req.actor, req.params.id, body(req).reason, req)));
router.post("/customers/:id/reinstate", ...changeAs("customers.account"), handle((req) => customers.reinstate(req.actor, req.params.id, body(req).reason, req)));
router.post("/customers/:id/sessions/end", ...changeAs("customers.account"), handle((req) => customers.endSessions(req.actor, req.params.id, body(req).reason, req)));
router.post("/customers/:id/password-reset", ...changeAs("customers.account"), handle((req) => customers.sendPasswordReset(req.actor, req.params.id, body(req).reason, req)));
export default router;
