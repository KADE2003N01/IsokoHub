// /api/v1/platform/marketplace: listings, promotions, categories, review moderation.
import { Router } from "express";
import * as market from "../../platform/marketplace/service.js";
import { handle, signedIn, change, ownerChange, body } from "./util.js";

const router = Router();
router.get("/marketplace/listings", ...signedIn, handle((req) => market.listings(req.actor, req.query)));
router.get("/marketplace/promotions", ...signedIn, handle((req) => market.promotions(req.actor, req.query)));
router.get("/marketplace/categories", ...signedIn, handle((req) => market.categories(req.actor)));
router.post("/marketplace/categories", ...change, handle((req) => market.createCategory(req.actor, body(req), req), 201));
router.patch("/marketplace/categories/:id", ...change, handle((req) => market.updateCategory(req.actor, req.params.id, body(req), req)));
// Listing moderation (owner only; checked in the service as well).
router.post("/marketplace/listings/:id/remove", ...ownerChange, handle((req) => market.removeListing(req.actor, req.params.id, body(req).reason, req)));
router.post("/marketplace/listings/:id/restore", ...ownerChange, handle((req) => market.restoreListing(req.actor, req.params.id, body(req).reason, req)));
router.get("/marketplace/reviews", ...signedIn, handle((req) => market.reviews(req.actor, req.query)));
router.post("/marketplace/reviews/:id/hide", ...change, handle((req) => market.hideReview(req.actor, req.params.id, body(req).reason, req)));
router.post("/marketplace/reviews/:id/restore", ...change, handle((req) => market.restoreReview(req.actor, req.params.id, body(req).reason, req)));
export default router;
