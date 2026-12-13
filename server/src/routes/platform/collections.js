// /api/v1/platform/collections: Owner-curated product collections (owner only; see
// platform/marketplace/collections.js). Changes need a fresh two-factor check like every
// other Owner change.
import { Router } from "express";
import * as collections from "../../platform/marketplace/collections.js";
import { upload, validateImageFiles } from "../../middleware/upload.js";
import { storeImage } from "../../services/imageKit.js";
import { AppError } from "../../utils/errors.js";
import { handle, ownerOnly, ownerChange, body, ownerChangeAs } from "./util.js";

const router = Router();
router.get("/collections", ...ownerOnly, handle((req) => collections.list(req.actor, req.query)));
router.post("/collections", ...ownerChangeAs("collections.manage"), handle((req) => collections.create(req.actor, body(req), req), 201));
router.get("/collections/:id", ...ownerOnly, handle((req) => collections.get(req.actor, req.params.id)));
router.patch("/collections/:id", ...ownerChangeAs("collections.manage"), handle((req) => collections.update(req.actor, req.params.id, body(req), req)));
router.post("/collections/:id/cover", ...ownerChangeAs("collections.manage"), upload.single("cover"), handle(async (req) => {
  if (!req.file) throw new AppError("Choose an image (JPG, PNG or WebP, up to 4 MB).", 400, "VALIDATION");
  await validateImageFiles([req.file]);
  const image = await storeImage(req.file, "banners");
  return collections.update(req.actor, req.params.id, { coverUrl: image.url, coverFileId: image.fileId, coverStorageProvider: image.provider }, req);
}));
router.post("/collections/:id/status", ...ownerChangeAs("collections.manage"), handle((req) => collections.setStatus(req.actor, req.params.id, body(req).action, req)));
router.post("/collections/:id/items", ...ownerChangeAs("collections.manage"), handle((req) => collections.addItems(req.actor, req.params.id, body(req), req)));
router.put("/collections/:id/items/order", ...ownerChangeAs("collections.manage"), handle((req) => collections.reorder(req.actor, req.params.id, body(req), req)));
router.delete("/collections/:id/items/:itemId", ...ownerChangeAs("collections.manage"), handle((req) => collections.removeItem(req.actor, req.params.id, req.params.itemId, req)));
router.post("/collections/:id/delete", ...ownerChangeAs("collections.manage"), handle((req) => collections.remove(req.actor, req.params.id, body(req), req)));
export default router;
