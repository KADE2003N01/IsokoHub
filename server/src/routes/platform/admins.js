// /api/v1/platform/admins: OWNER ONLY (the services refuse admins with PLATFORM_OWNER_ONLY).
// Every change needs a fresh two-factor code (10 minutes) and a reason.
// There is no individual permission editor (deferred), no owner change and no ownership transfer.
import { Router } from "express";
import * as admins from "../../platform/admins/adminService.js";
import { handle, body, ownerChange, ownerOnly as owner, ownerChangeAs } from "./util.js";

const router = Router();

router.get("/admins", ...owner, handle((req) => admins.list(req.actor, req.query)));
router.get("/admins/responsibilities", ...owner, handle((req) => admins.responsibilities(req.actor)));
router.get("/admins/invitations", ...owner, handle((req) => admins.invitations(req.actor)));
router.post("/admins/appointments", ...ownerChangeAs("admins.appoint"), handle((req) => admins.appoint(req.actor, body(req), req), 201));
router.get("/admins/:id", ...owner, handle((req) => admins.get(req.actor, req.params.id)));
router.get("/admins/:id/audit", ...owner, handle((req) => admins.auditHistory(req.actor, req.params.id, req.query)));

router.post("/admins/:id/suspend", ...ownerChangeAs("admins.access"), handle((req) => admins.suspend(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/restore", ...ownerChangeAs("admins.access"), handle((req) => admins.restore(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/revoke", ...ownerChangeAs("always.admins.revoke"), handle((req) => admins.revoke(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/sessions/end", ...ownerChangeAs("admins.access"), handle((req) => admins.endSessions(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/security/action-2fa/require", ...ownerChangeAs("always.admins.enforce_action_2fa"), handle((req) => admins.requireActionTwoFactor(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/2fa/reset", ...ownerChangeAs("always.admins.reset_2fa"), handle((req) => admins.resetTwoFactor(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/email/confirm", ...ownerChangeAs("admins.appoint"), handle((req) => admins.confirmEmail(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/signin-email/approve", ...ownerChangeAs("admins.appoint"), handle((req) => admins.approveSigninEmail(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/signin-email/reject", ...ownerChangeAs("admins.appoint"), handle((req) => admins.rejectSigninEmail(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/password-reset", ...ownerChangeAs("admins.access"), handle((req) => admins.passwordReset(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/activate", ...ownerChangeAs("admins.appoint"), handle((req) => admins.activate(req.actor, req.params.id, body(req), req)));
router.post("/admins/:id/invitation/resend", ...ownerChangeAs("admins.appoint"), handle((req) => admins.resendInvitation(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/responsibilities", ...ownerChangeAs("admins.responsibilities"), handle((req) => admins.addResponsibility(req.actor, req.params.id, body(req).key, body(req).reason, req)));
router.delete("/admins/:id/responsibilities/:key", ...ownerChangeAs("admins.responsibilities"), handle((req) => admins.removeResponsibility(req.actor, req.params.id, req.params.key, body(req).reason, req)));
export default router;
