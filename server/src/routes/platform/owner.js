// /api/v1/platform/owner: the owner's own status (read) and "end all my sessions".
// Password reset, recovery and recovery-code regeneration by terminal are CLI-only; the portal
// already has its own recovery-code regeneration (/auth/recovery-codes, current code required).
import { Router } from "express";
import * as owner from "../../platform/owner/service.js";
import { handle, body, ownerChange, ownerOnly } from "./util.js";

const router = Router();
router.get("/owner/status", ...ownerOnly, handle((req) => owner.status(req.actor)));
router.get("/owner/security", ...ownerOnly, handle((req) => owner.securityStatus(req.actor)));
router.post("/owner/sessions/end", ...ownerChange, handle((req) => owner.revokeSessions(req.actor, body(req).reason, req)));
export default router;
