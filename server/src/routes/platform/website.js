// /api/v1/platform/website: Admin Portal → Website (page content blocks and their media library).
// Site images keep their own routes under /marketplace/site-images (unchanged addresses).
import { Router } from "express";
import * as content from "../../platform/website/content.js";
import * as adminPortal from "../../platform/website/adminPortal.js";
import { mediaUpload, validateMediaFiles } from "../../middleware/upload.js";
import { handle, signedIn, body } from "./util.js";
import { requireUnlock } from "../../platform/auth/unlocks.js";

const router = Router();
// Permission is checked BEFORE an upload is accepted, so a refused request never writes a file.
const canManage = (req, res, next) => {
  try {
    content.assertCanManage(req.actor);
    next();
  } catch (err) {
    next(err);
  }
};
const KIND = "website.content";
// Signed in → may manage the website → "website.content" unlocked. Permission first, so an
// administrator without it is refused straight away instead of being asked for a code.
const change = [...signedIn, canManage, requireUnlock(KIND)];

router.get("/website/content", ...signedIn, handle((req) => content.overview(req.actor)));
router.get("/website/admin-portal/public", handle(() => adminPortal.publicContent()));
router.get("/website/admin-portal", ...signedIn, handle((req) => adminPortal.get(req.actor)));
// A tiny request the page sends before a large upload: it asks for the two-factor code (or
// confirms the unlock) while nothing big is on the wire. Changes nothing.
router.post("/website/check", ...change, handle(() => ({ ok: true })));
router.post(
  "/website/media",
  ...change,
  mediaUpload.fields([{ name: "file", maxCount: 1 }, { name: "poster", maxCount: 1 }]),
  handle(async (req) => {
    const files = req.files || {};
    await validateMediaFiles([files.file?.[0], files.poster?.[0]]);
    return content.addMedia(req.actor, files, body(req).name, req);
  }, 201),
);
router.post("/website/media/:id/delete", ...change, handle((req) => content.deleteMedia(req.actor, req.params.id, body(req), req)));
router.put("/website/pages/:page", ...change, handle((req) => content.publishPage(req.actor, req.params.page, body(req), req)));
router.put("/website/admin-portal", ...change, handle((req) => adminPortal.update(req.actor, body(req), req)));
export default router;
