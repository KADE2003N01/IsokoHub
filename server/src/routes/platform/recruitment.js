// /api/v1/platform/recruitment: vacancies and applications (staff side). Final decisions,
// offers and appointment are owner-only inside the service.
import { Router } from "express";
import * as rec from "../../platform/recruitment/service.js";
import fs from "node:fs";
import { privateUpload, validatePrivateFiles } from "../../middleware/privateUpload.js";
import { handle, signedIn, change, ownerChange, body, changeAs, ownerChangeAs } from "./util.js";
import { sendStored } from "../../utils/sendStored.js";

const router = Router();
router.get("/recruitment/vacancies", ...signedIn, handle((req) => rec.vacancies(req.actor, req.query)));
router.post("/recruitment/vacancies", ...changeAs("recruitment.vacancies"), handle((req) => rec.createVacancy(req.actor, body(req), req), 201));
router.get("/recruitment/vacancies/:id", ...signedIn, handle((req) => rec.vacancy(req.actor, req.params.id)));
router.patch("/recruitment/vacancies/:id", ...changeAs("recruitment.vacancies"), handle((req) => rec.updateVacancy(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/vacancies/:id/archive", ...ownerChangeAs("recruitment.vacancies"), handle((req) => rec.archiveVacancy(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/vacancies/:id/unarchive", ...ownerChangeAs("recruitment.vacancies"), handle((req) => rec.unarchiveVacancy(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/vacancies/:id/announce", ...ownerChangeAs("recruitment.vacancies"), handle((req) => rec.announceVacancy(req.actor, req.params.id, body(req), req)));
// Vacancy documents: private storage; the file's real type is checked before anything is recorded.
router.post("/recruitment/vacancies/:id/attachments", ...ownerChangeAs("recruitment.vacancies"), privateUpload.single("file"), async (req, res, next) => {
  try {
    await validatePrivateFiles(req.file ? [req.file] : []);
    res.status(201).json(await rec.addAttachment(req.actor, req.params.id, body(req), req.file, req));
  } catch (err) {
    if (req.file) fs.unlink(req.file.path, () => {});
    next(err);
  }
});
router.patch("/recruitment/vacancies/:id/attachments/:aid", ...ownerChangeAs("recruitment.vacancies"), handle((req) => rec.updateAttachment(req.actor, req.params.id, req.params.aid, body(req), req)));
router.post("/recruitment/vacancies/:id/attachments/:aid/remove", ...ownerChangeAs("recruitment.vacancies"), handle((req) => rec.removeAttachment(req.actor, req.params.id, req.params.aid, body(req), req)));
router.get("/recruitment/vacancies/:id/attachments/:aid", ...signedIn, async (req, res, next) => {
  try {
    const d = await rec.attachmentFile(req.actor, req.params.id, req.params.aid);
    await sendStored(req, res, d);
  } catch (err) {
    next(err);
  }
});
router.post("/recruitment/vacancies/:id/publish", ...changeAs("recruitment.vacancies"), handle((req) => rec.publishVacancy(req.actor, req.params.id, req)));
router.post("/recruitment/vacancies/:id/close", ...changeAs("recruitment.vacancies"), handle((req) => rec.closeVacancy(req.actor, req.params.id, req)));
router.post("/recruitment/vacancies/:id/delete", ...ownerChangeAs("always.recruitment.vacancy_delete"), handle((req) => rec.deleteVacancy(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/vacancies/:id/invitations", ...changeAs("recruitment.vacancies"), handle((req) => rec.inviteCandidate(req.actor, req.params.id, body(req), req), 201));

router.get("/recruitment/candidates", ...signedIn, handle((req) => rec.candidates(req.actor, req.query)));
router.post("/recruitment/candidates/:id/suspend", ...changeAs("always.people.suspend"), handle((req) => rec.suspendCandidateAccount(req.actor, req.params.id, body(req).reason, req)));
router.post("/recruitment/candidates/:id/reinstate", ...changeAs("always.people.suspend"), handle((req) => rec.reinstateCandidateAccount(req.actor, req.params.id, body(req).reason, req)));
router.get("/recruitment/applications", ...signedIn, handle((req) => rec.applications(req.actor, req.query)));
router.get("/recruitment/applications/:id", ...signedIn, handle((req) => rec.application(req.actor, req.params.id, req)));
router.post("/recruitment/applications/:id/shortlist", ...signedIn, handle((req) => rec.shortlist(req.actor, req.params.id, req)));
router.post("/recruitment/applications/:id/requests", ...signedIn, handle((req) => rec.requestInformation(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/interviews", ...signedIn, handle((req) => rec.scheduleInterview(req.actor, req.params.id, body(req), req)));
router.patch("/recruitment/applications/:id/interviews/:iid", ...signedIn, handle((req) => rec.updateInterview(req.actor, req.params.id, req.params.iid, body(req), req)));
router.post("/recruitment/applications/:id/notes", ...signedIn, handle((req) => rec.addNote(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/verification", ...signedIn, handle((req) => rec.recordVerification(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/reject", ...changeAs("recruitment.applications"), handle((req) => rec.reject(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/approve", ...changeAs("recruitment.applications"), handle((req) => rec.approve(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/offers", ...changeAs("recruitment.applications"), handle((req) => rec.issueOffer(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/offers/withdraw", ...changeAs("recruitment.applications"), handle((req) => rec.withdrawOffer(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/offers/accepted", ...changeAs("recruitment.applications"), handle((req) => rec.recordAcceptance(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/onboarding", ...changeAs("recruitment.applications"), handle((req) => rec.startOnboarding(req.actor, req.params.id, body(req), req), 201));
// Appointment decided without a work email yet (pending onboarding): same Owner-only unlock as onboarding.
router.put("/recruitment/applications/:id/appointment-decision", ...changeAs("recruitment.applications"), handle((req) => rec.saveAppointmentDecision(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/appointment-decision/cancel", ...changeAs("recruitment.applications"), handle((req) => rec.cancelAppointmentDecision(req.actor, req.params.id, body(req), req)));
router.get("/recruitment/applications/:id/documents/:did", ...signedIn, async (req, res, next) => {
  try {
    const d = await rec.document(req.actor, req.params.id, req.params.did, req);
    await sendStored(req, res, d);
  } catch (err) {
    next(err);
  }
});
export default router;
