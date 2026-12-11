// /api/v1/platform/support: support cases and disputes (staff side).
import { Router } from "express";
import * as support from "../../platform/support/service.js";
import { handle, signedIn, change, body, changeAs } from "./util.js";

const router = Router();
router.get("/support/cases", ...signedIn, handle((req) => support.list(req.actor, req.query)));
router.get("/support/cases/:id", ...signedIn, handle((req) => support.get(req.actor, req.params.id)));
// Replies and notes are routine work: signed in is enough. Status changes need fresh 2FA.
router.post("/support/cases/:id/messages", ...signedIn, handle((req) => support.reply(req.actor, req.params.id, body(req), req)));
router.post("/support/cases/:id/notes", ...signedIn, handle((req) => support.addNote(req.actor, req.params.id, body(req), req)));
router.post("/support/cases/:id/assign", ...signedIn, handle((req) => support.assign(req.actor, req.params.id, body(req), req)));
router.post("/support/cases/:id/escalate", ...changeAs("support.cases"), handle((req) => support.escalate(req.actor, req.params.id, body(req), req)));
router.post("/support/cases/:id/resolve", ...changeAs("support.cases"), handle((req) => support.resolve(req.actor, req.params.id, body(req), req)));
router.post("/support/cases/:id/close", ...changeAs("support.cases"), handle((req) => support.close(req.actor, req.params.id, body(req), req)));
router.post("/support/cases/:id/reopen", ...changeAs("support.cases"), handle((req) => support.reopen(req.actor, req.params.id, body(req), req)));
export default router;
