// Unresolved platform work items visible to this account's permissions.
import { Router } from "express";
import * as notifications from "../../platform/notifications/service.js";
import { handle, signedIn } from "./util.js";

const router = Router();
router.get("/notifications", ...signedIn, handle((req) => notifications.list(req.actor)));
export default router;
