// /api/v1/platform/recruitment: vacancies and applications (staff side). Final decisions,
// offers and appointment are owner-only inside the service.
import { Router } from "express";
import * as rec from "../../platform/recruitment/service.js";
import { handle, signedIn, change, body } from "./util.js";

const router = Router();
router.get("/recruitment/vacancies", ...signedIn, handle((req) => rec.vacancies(req.actor, req.query)));
router.post("/recruitment/vacancies", ...change, handle((req) => rec.createVacancy(req.actor, body(req), req), 201));
router.get("/recruitment/vacancies/:id", ...signedIn, handle((req) => rec.vacancy(req.actor, req.params.id)));
router.patch("/recruitment/vacancies/:id", ...change, handle((req) => rec.updateVacancy(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/vacancies/:id/publish", ...change, handle((req) => rec.publishVacancy(req.actor, req.params.id, req)));
router.post("/recruitment/vacancies/:id/close", ...change, handle((req) => rec.closeVacancy(req.actor, req.params.id, req)));
router.post("/recruitment/vacancies/:id/invitations", ...change, handle((req) => rec.inviteCandidate(req.actor, req.params.id, body(req), req), 201));

router.get("/recruitment/applications", ...signedIn, handle((req) => rec.applications(req.actor, req.query)));
router.get("/recruitment/applications/:id", ...signedIn, handle((req) => rec.application(req.actor, req.params.id)));
router.post("/recruitment/applications/:id/shortlist", ...signedIn, handle((req) => rec.shortlist(req.actor, req.params.id, req)));
router.post("/recruitment/applications/:id/requests", ...signedIn, handle((req) => rec.requestInformation(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/interviews", ...signedIn, handle((req) => rec.scheduleInterview(req.actor, req.params.id, body(req), req)));
router.patch("/recruitment/applications/:id/interviews/:iid", ...signedIn, handle((req) => rec.updateInterview(req.actor, req.params.id, req.params.iid, body(req), req)));
router.post("/recruitment/applications/:id/notes", ...signedIn, handle((req) => rec.addNote(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/verification", ...signedIn, handle((req) => rec.recordVerification(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/reject", ...change, handle((req) => rec.reject(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/approve", ...change, handle((req) => rec.approve(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/offers", ...change, handle((req) => rec.issueOffer(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/offers/withdraw", ...change, handle((req) => rec.withdrawOffer(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/offers/accepted", ...change, handle((req) => rec.recordAcceptance(req.actor, req.params.id, body(req), req)));
router.post("/recruitment/applications/:id/onboarding", ...change, handle((req) => rec.startOnboarding(req.actor, req.params.id, body(req), req), 201));
router.get("/recruitment/applications/:id/documents/:did", ...signedIn, async (req, res, next) => {
  try {
    const d = await rec.document(req.actor, req.params.id, req.params.did);
    res.set("Content-Disposition", `attachment; filename="${d.name.replace(/[^\w.\- ]/g, "_")}"`);
    res.type(d.mime).sendFile(d.file);
  } catch (err) {
    next(err);
  }
});
export default router;
