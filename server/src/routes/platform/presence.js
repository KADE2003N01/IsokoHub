// /api/v1/platform/presence: Owner and Admin heartbeats, and online status for the accounts the
// signed-in person may already see. Status is filtered per account role by the same view
// permissions as the lists that show it; anything else is left out of the answer.
import { Router } from "express";
import prisma from "../../utils/prisma.js";
import { AppError } from "../../utils/errors.js";
import * as presence from "../../services/presence.js";
import { beatLimiter, hashFrom } from "../presence.js";
import { handle, signedIn } from "./util.js";

const router = Router();

router.post("/presence/beat", ...signedIn, beatLimiter((req) => `p${req.platform.id}`), handle(async (req) => {
  const hash = hashFrom(req, "PLATFORM");
  return presence.beat(req.platform.id, { hash, channel: "PLATFORM", tokenVersion: req.platform.user.token_version, sessionExp: req.platform.sessionExp });
}));

router.post("/presence/end", ...signedIn, handle(async (req) => {
  await presence.end(req.platform.id, hashFrom(req, "PLATFORM"), "LOGOUT");
  return { ok: true };
}));

/** Which account roles the signed-in person may see the status of. */
function visibleRoles(p) {
  if (p.isOwner) return ["CUSTOMER", "VENDOR", "CANDIDATE", "PLATFORM_ADMIN", "PLATFORM_OWNER"];
  const has = (k) => p.permissions.includes(k);
  return [
    ...(has("customers.view") ? ["CUSTOMER"] : []),
    ...(has("businesses.view") ? ["VENDOR"] : []),
    ...(has("recruitment.view") ? ["CANDIDATE"] : []),
  ];
}

// GET /presence?ids=1,2,3  (at most 100). Used to refresh the dots on an open page.
router.get("/presence", ...signedIn, handle(async (req) => {
  const ids = String(req.query.ids || "").split(",").filter(Boolean).map(Number);
  if (ids.length > presence.MAX_LOOKUP || ids.some((n) => !Number.isInteger(n) || n < 1 || n > 2147483647)) {
    throw new AppError(`Give up to ${presence.MAX_LOOKUP} account ids`, 400, "PRESENCE_BAD_IDS");
  }
  const roles = visibleRoles(req.platform);
  const allowed = ids.length && roles.length
    ? (await prisma.user.findMany({ where: { id: { in: ids }, role: { in: roles } }, select: { id: true } })).map((u) => u.id)
    : [];
  return { presence: await presence.statusOf(allowed), offlineAfterSeconds: presence.OFFLINE_AFTER_SECONDS };
}));

export default router;
