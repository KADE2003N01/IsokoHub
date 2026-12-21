// /api/v1/platform: overview, orders, payments, analytics, audit log, settings.
import { Router } from "express";
import * as insights from "../../platform/insights/service.js";
import * as auditQuery from "../../platform/auditQuery.js";
import * as settings from "../../platform/settings.js";
import { authorize } from "../../platform/actors.js";
import { handle, signedIn, body, ownerChange, ownerOnly, ownerChangeAs } from "./util.js";

const router = Router();
router.get("/overview", ...signedIn, handle((req) => insights.overview(req.actor, req.query)));
router.get("/orders", ...signedIn, handle((req) => insights.orders(req.actor, req.query)));
router.get("/orders/:id", ...signedIn, handle((req) => insights.order(req.actor, req.params.id)));
router.get("/payments/summary", ...signedIn, handle((req) => insights.payments(req.actor, req.query)));
router.get("/payments/transactions", ...signedIn, handle((req) => insights.transactions(req.actor, req.query)));
router.get("/analytics", ...signedIn, handle((req) => insights.analytics(req.actor, req.query)));
router.get("/audit", ...signedIn, handle((req) => auditQuery.list(req.actor, req.query)));
router.get("/settings", ...ownerOnly, handle(async (req) => (authorize(req.actor, { ownerOnly: true }), settings.list())));
router.put("/settings/:key", ...ownerChangeAs("settings.change"), handle((req) => settings.update(req.actor, req.params.key, body(req).value, body(req).reason, req)));
export default router;
