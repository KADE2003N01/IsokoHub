// /api/v1/platform/marketplace: listings, promotions, categories, review moderation.
import { Router } from "express";
import * as market from "../../platform/marketplace/service.js";
import * as siteImages from "../../platform/marketplace/siteImages.js";
import { authorize } from "../../platform/actors.js";
import { upload, validateImageFiles } from "../../middleware/upload.js";
import { handle, signedIn, change, ownerChange, body, changeAs, ownerChangeAs } from "./util.js";

const router = Router();
router.get("/marketplace/listings", ...signedIn, handle((req) => market.listings(req.actor, req.query)));
router.get("/marketplace/promotions", ...signedIn, handle((req) => market.promotions(req.actor, req.query)));
router.get("/marketplace/categories", ...signedIn, handle((req) => market.categories(req.actor)));
router.post("/marketplace/categories", ...changeAs("marketplace.categories"), handle((req) => market.createCategory(req.actor, body(req), req), 201));
router.patch("/marketplace/categories/:id", ...changeAs("marketplace.categories"), handle((req) => market.updateCategory(req.actor, req.params.id, body(req), req)));
// Listing moderation (owner only; checked in the service as well).
router.post("/marketplace/listings/:id/remove", ...ownerChangeAs("marketplace.listings"), handle((req) => market.removeListing(req.actor, req.params.id, body(req).reason, req)));
router.post("/marketplace/listings/:id/restore", ...ownerChangeAs("marketplace.listings"), handle((req) => market.restoreListing(req.actor, req.params.id, body(req).reason, req)));
router.get("/marketplace/reviews", ...signedIn, handle((req) => market.reviews(req.actor, req.query)));
router.post("/marketplace/reviews/:id/hide", ...changeAs("marketplace.reviews"), handle((req) => market.hideReview(req.actor, req.params.id, body(req).reason, req)));
router.post("/marketplace/reviews/:id/restore", ...changeAs("marketplace.reviews"), handle((req) => market.restoreReview(req.actor, req.params.id, body(req).reason, req)));

// Site images (platform pictures, not business photos). Permission is checked BEFORE the upload
// is accepted, so a refused request never writes a file.
const canManageSiteImages = (req, res, next) => {
  try {
    authorize(req.actor, { permission: "website.manage", kind: "change" });
    next();
  } catch (err) {
    next(err);
  }
};
router.get("/marketplace/site-images", ...signedIn, handle((req) => siteImages.list(req.actor)));
router.post("/marketplace/site-images/:slot", ...changeAs("marketplace.site_images"), canManageSiteImages, upload.single("image"), handle(async (req) => {
  if (req.file) await validateImageFiles([req.file]);
  return siteImages.replace(req.actor, req.params.slot, req.file, body(req).reason, req);
}));
router.post("/marketplace/site-images/:slot/reset", ...changeAs("marketplace.site_images"), canManageSiteImages, handle((req) => siteImages.reset(req.actor, req.params.slot, body(req).reason, req)));
export default router;
