// /api/v1/platform/admins: OWNER ONLY (the services refuse admins with PLATFORM_OWNER_ONLY).
// Every change needs a fresh two-factor code (10 minutes) and a reason.
// There is no individual permission editor (deferred), no owner change and no ownership transfer.
import { Router } from "express";
import * as admins from "../../platform/admins/adminService.js";
import { handle, body, ownerChange, ownerOnly as owner } from "./util.js";

const router = Router();

router.get("/admins", ...owner, handle((req) => admins.list(req.actor, req.query)));
router.get("/admins/responsibilities", ...owner, handle((req) => admins.responsibilities(req.actor)));
router.get("/admins/invitations", ...owner, handle((req) => admins.invitations(req.actor)));
router.post("/admins/appointments", ...ownerChange, handle((req) => admins.appoint(req.actor, body(req), req), 201));
router.get("/admins/:id", ...owner, handle((req) => admins.get(req.actor, req.params.id)));
router.get("/admins/:id/audit", ...owner, handle((req) => admins.auditHistory(req.actor, req.params.id, req.query)));

router.post("/admins/:id/suspend", ...ownerChange, handle((req) => admins.suspend(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/restore", ...ownerChange, handle((req) => admins.restore(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/revoke", ...ownerChange, handle((req) => admins.revoke(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/sessions/end", ...ownerChange, handle((req) => admins.endSessions(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/2fa/reset", ...ownerChange, handle((req) => admins.resetTwoFactor(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/email/confirm", ...ownerChange, handle((req) => admins.confirmEmail(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/password-reset", ...ownerChange, handle((req) => admins.passwordReset(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/activate", ...ownerChange, handle((req) => admins.activate(req.actor, req.params.id, body(req), req)));
router.post("/admins/:id/invitation/resend", ...ownerChange, handle((req) => admins.resendInvitation(req.actor, req.params.id, body(req).reason, req)));
router.post("/admins/:id/responsibilities", ...ownerChange, handle((req) => admins.addResponsibility(req.actor, req.params.id, body(req).key, body(req).reason, req)));
router.delete("/admins/:id/responsibilities/:key", ...ownerChange, handle((req) => admins.removeResponsibility(req.actor, req.params.id, req.params.key, body(req).reason, req)));
export default router;
