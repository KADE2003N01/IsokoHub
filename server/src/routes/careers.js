// /api/v1/careers: public vacancies + the Candidate Portal (ordinary customer/vendor session).
// Candidate access is by ownership of a CandidateProfile; it never touches platform access.
import { Router } from "express";
import fs from "node:fs";
import { authenticate } from "../middleware/auth.js";
import { privateUpload } from "../middleware/privateUpload.js";
import * as candidate from "../recruitment/candidate.js";

const router = Router();
const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json(await fn(req));
  } catch (err) {
    for (const f of req.files || []) fs.unlink(f.path, () => {});
    next(err);
  }
};

router.get("/careers/vacancies", handle(() => candidate.publicVacancies()));
router.get("/careers/vacancies/:id", handle((req) => candidate.publicVacancy(req.params.id, req.query.invite)));

router.get("/careers/me/profile", authenticate, handle((req) => candidate.getProfile(req.user)));
router.put("/careers/me/profile", authenticate, handle((req) => candidate.saveProfile(req.user, req.body)));
router.post("/careers/vacancies/:id/apply", authenticate, handle((req) => candidate.apply(req.user, req.params.id, req.body, req), 201));
router.get("/careers/me/applications", authenticate, handle((req) => candidate.myApplications(req.user)));
router.get("/careers/me/applications/:id", authenticate, handle((req) => candidate.myApplication(req.user, req.params.id)));
router.post("/careers/me/applications/:id/read", authenticate, handle((req) => candidate.markRead(req.user, req.params.id)));
router.post("/careers/me/applications/:id/withdraw", authenticate, handle((req) => candidate.withdraw(req.user, req.params.id, req)));
router.post("/careers/me/applications/:id/requests/:rid", authenticate, privateUpload.array("documents", 3), handle((req) => candidate.respondToRequest(req.user, req.params.id, req.params.rid, req.body, req.files || [], req)));
router.post("/careers/me/applications/:id/assessments/:iid", authenticate, handle((req) => candidate.submitAssessment(req.user, req.params.id, req.params.iid, req.body, req)));
router.post("/careers/me/applications/:id/offers/:oid", authenticate, handle((req) => candidate.respondToOffer(req.user, req.params.id, req.params.oid, req.body, req)));
router.get("/careers/me/applications/:id/documents/:did", authenticate, async (req, res, next) => {
  try {
    const d = await candidate.myDocument(req.user, req.params.id, req.params.did);
    res.set("Cache-Control", "no-store");
    res.set("Content-Disposition", `attachment; filename="${d.name.replace(/[^\w.\- ]/g, "_")}"`);
    res.type(d.mime).sendFile(d.file);
  } catch (err) {
    next(err);
  }
});
export default router;
