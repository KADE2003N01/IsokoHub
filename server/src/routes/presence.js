// /api/v1/presence: heartbeats from signed-in marketplace accounts (customers, vendors, candidates),
// and the tab-close "leave" beacon for every channel. Online status is decided by the server
// (services/presence.js); nothing here reveals anyone else's status.
import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { authenticate } from "../middleware/auth.js";
import { readSessionToken } from "../utils/session.js";
import prisma from "../utils/prisma.js";
import { AppError } from "../utils/errors.js";
import * as presence from "../services/presence.js";

const router = Router();

/** 6 beats a minute per account and device (a beat is due every 30 s; tabs may race). */
export const beatLimiter = (who) => rateLimit({
  windowMs: 60 * 1000,
  max: 6,
  keyGenerator: (req) => `${who(req)}:${String(req.body?.deviceId || "").slice(0, 64)}`,
  message: { error: "Too many presence updates", code: "PRESENCE_RATE_LIMITED" },
  standardHeaders: true,
  legacyHeaders: false,
});

export function hashFrom(req, channel) {
  const hash = presence.deviceHash(req.body?.deviceId, channel);
  if (!hash) throw new AppError("Invalid device", 400, "PRESENCE_BAD_DEVICE");
  return hash;
}

const bearer = (req) => (req.headers.authorization || "").replace(/^Bearer /, "");

router.post("/presence/beat", authenticate, beatLimiter((req) => `m${req.user.id}`), async (req, res, next) => {
  try {
    const hash = hashFrom(req, "MARKETPLACE");
    const token = readSessionToken(bearer(req)); // already verified by authenticate
    const result = await presence.beat(req.user.id, { hash, channel: "MARKETPLACE", tokenVersion: token.tv ?? 0, sessionExp: token.exp });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post("/presence/end", authenticate, async (req, res, next) => {
  try {
    await presence.end(req.user.id, hashFrom(req, "MARKETPLACE"), "LOGOUT");
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// navigator.sendBeacon from the last open tab: no Authorization header, so it carries the signed
// ticket from the latest beat (valid 10 minutes, for that one device only). Sent as text/plain so
// no CORS preflight is needed. Always 204: the answer reveals nothing.
const leaveLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });
router.post("/presence/leave", leaveLimiter, express.text({ type: "*/*", limit: "1kb" }), async (req, res) => {
  try {
    const raw = typeof req.body === "string" ? req.body : req.body?.ticket;
    const t = presence.readLeaveTicket(String(raw || "").trim());
    if (t) {
      const u = await prisma.user.findUnique({ where: { id: t.userId }, select: { id: true } });
      if (u) await presence.end(u.id, t.hash, "LOGOUT");
    }
  } catch { /* never fails loudly: the device simply times out instead */ }
  res.status(204).end();
});

export default router;
