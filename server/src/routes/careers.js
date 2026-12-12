// /api/v1/careers: public vacancies + the Candidate Portal (restricted candidate or
// existing customer/vendor session). Access is by ownership of a CandidateProfile.
import { Router } from "express";
import fs from "node:fs";
import { authenticate, optionalAuth } from "../middleware/auth.js";
import { privateUpload, validatePrivateFiles } from "../middleware/privateUpload.js";
import * as candidate from "../recruitment/candidate.js";
import { sendStored } from "../utils/sendStored.js";

const router = Router();
const filesIn = (req) => (Array.isArray(req.files) ? req.files : Object.values(req.files || {}).flat());
const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json(await fn(req));
  } catch (err) {
    for (const f of filesIn(req)) fs.unlink(f.path, () => {});
    next(err);
  }
};
const handlePrivateUpload = (fn) => async (req, res, next) => {
  try {
    await validatePrivateFiles(filesIn(req));
    res.json(await fn(req));
  } catch (err) {
    for (const f of filesIn(req)) fs.unlink(f.path, () => {});
    next(err);
  }
};

router.get("/careers/vacancies", handle(() => candidate.publicVacancies()));
router.get("/careers/vacancies/:id", handle((req) => candidate.publicVacancy(req.params.id, req.query.invite)));
// Public vacancy documents (only ones the Owner marked public, of a publicly listed vacancy).
router.get("/careers/vacancies/:id/attachments/:aid", async (req, res, next) => {
  try {
    const d = await candidate.publicAttachment(req.params.id, req.params.aid, req.query.invite);
    await sendStored(req, res, d, { cache: "private, max-age=0, must-revalidate" });
  } catch (err) {
    next(err);
  }
});
// Vacancy notices for the site header; signed-in dismissals follow the account across devices.
router.get("/careers/notices", optionalAuth, handle((req) => candidate.notices(req.user)));
router.post("/careers/notices/:id/dismiss", authenticate, handle((req) => candidate.dismissNotice(req.user, req.params.id)));

router.get("/careers/me/profile", authenticate, handle((req) => candidate.getProfile(req.user)));
router.put("/careers/me/profile", authenticate, handle((req) => candidate.saveProfile(req.user, req.body)));
router.post(
  "/careers/vacancies/:id/apply",
  authenticate,
  privateUpload.any(),
  async (req, res, next) => {
    try {
      await validatePrivateFiles(filesIn(req));
      res.status(201).json(await candidate.apply(req.user, req.params.id, req.body, req, filesIn(req)));
    } catch (err) {
      for (const f of filesIn(req)) fs.unlink(f.path, () => {});
      next(err);
    }
  },
);
router.get("/careers/me/notifications", authenticate, handle((req) => candidate.myNotifications(req.user)));
router.post("/careers/me/notifications/read", authenticate, handle((req) => candidate.markAllRead(req.user)));
router.get("/careers/me/applications", authenticate, handle((req) => candidate.myApplications(req.user)));
router.get("/careers/me/applications/:id", authenticate, handle((req) => candidate.myApplication(req.user, req.params.id)));
router.post("/careers/me/applications/:id/read", authenticate, handle((req) => candidate.markRead(req.user, req.params.id)));
router.post("/careers/me/applications/:id/admin-onboarding", authenticate, handle((req) => candidate.openAdminOnboarding(req.user, req.params.id, req)));
router.post("/careers/me/applications/:id/withdraw", authenticate, handle((req) => candidate.withdraw(req.user, req.params.id, req)));
router.post("/careers/me/applications/:id/requests/:rid", authenticate, privateUpload.array("documents", 3), handlePrivateUpload((req) => candidate.respondToRequest(req.user, req.params.id, req.params.rid, req.body, req.files || [], req)));
router.post("/careers/me/applications/:id/assessments/:iid", authenticate, handle((req) => candidate.submitAssessment(req.user, req.params.id, req.params.iid, req.body, req)));
router.post("/careers/me/applications/:id/offers/:oid", authenticate, handle((req) => candidate.respondToOffer(req.user, req.params.id, req.params.oid, req.body, req)));
router.get("/careers/me/applications/:id/documents/:did", authenticate, async (req, res, next) => {
  try {
    const d = await candidate.myDocument(req.user, req.params.id, req.params.did);
    await sendStored(req, res, d);
  } catch (err) {
    next(err);
  }
});
export default router;
