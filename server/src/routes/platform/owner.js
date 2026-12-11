// /api/v1/platform/owner: the owner's own status (read) and "end all my sessions".
// Password reset, recovery and recovery-code regeneration by terminal are CLI-only; the portal
// already has its own recovery-code regeneration (/auth/recovery-codes, current code required).
import { Router } from "express";
import * as owner from "../../platform/owner/service.js";
import { deleteAccount } from "../../platform/accounts/deleteService.js";
import { handle, body, ownerChange, ownerOnly, ownerChangeAs } from "./util.js";

const router = Router();
router.get("/owner/status", ...ownerOnly, handle((req) => owner.status(req.actor)));
router.get("/owner/security", ...ownerOnly, handle((req) => owner.securityStatus(req.actor)));
router.post("/owner/sessions/end", ...ownerChangeAs("owner.sessions"), handle((req) => owner.revokeSessions(req.actor, body(req).reason, req)));
// People → Delete (owner only, fresh 2FA, reason). Safe delete: see platform/accounts/deleteService.js.
router.post("/people/:id/delete", ...ownerChangeAs("always.people.delete"), handle((req) => deleteAccount(req.actor, req.params.id, body(req).reason, req)));
export default router;
