// Editable copy shared by the Admin Portal sign-in and recovery pages.
import prisma from "../../utils/prisma.js";
import * as audit from "../audit.js";
import { authorize, auditActor, auditDetails, parseReason } from "../actors.js";
import { routineReason } from "../reasons.js";

const KEY = "site.admin-portal";
const PERMISSION = "website.manage";
export const DEFAULT_CONTENT = Object.freeze({
  eyebrow: "Platform management",
  title: "Admin Portal",
  description: "The private workspace for running the IsokoHub marketplace.",
  points: [
    "Accounts are appointed by the Platform Owner; there is no public sign-up.",
    "Two-factor authentication is required for every account.",
    "Sensitive actions are recorded in an audit log.",
  ],
});

function clean(input = {}) {
  const limit = (v, fallback, max) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) || fallback : fallback;
  return {
    eyebrow: limit(input.eyebrow, DEFAULT_CONTENT.eyebrow, 48),
    title: limit(input.title, DEFAULT_CONTENT.title, 70),
    description: limit(input.description, DEFAULT_CONTENT.description, 180),
    points: DEFAULT_CONTENT.points.map((fallback, i) => limit(input.points?.[i], fallback, 150)),
  };
}

async function read() {
  const row = await prisma.platformSetting.findUnique({ where: { key: KEY } });
  return { ...clean(row?.value), changedAt: row?.updated_at ?? null };
}

export async function publicContent() {
  try { return await read(); } catch { return { ...DEFAULT_CONTENT, changedAt: null }; }
}

export async function get(actor) {
  authorize(actor, { permission: PERMISSION });
  return read();
}

export async function update(actor, input, req = null) {
  authorize(actor, { permission: PERMISSION, kind: "change" });
  const reason = await routineReason(input?.reason);
  const before = await read();
  const after = clean(input);
  const by = auditActor(actor).id;
  await prisma.$transaction(async (tx) => {
    await tx.platformSetting.upsert({
      where: { key: KEY },
      create: { key: KEY, value: after, updated_by_id: by },
      update: { value: after, updated_by_id: by },
    });
    await audit.record({
      actor: auditActor(actor), action: "admin_portal.content_updated",
      target: { type: "WebsiteContent", id: "admin-portal" }, reason,
      details: auditDetails(actor, { before: clean(before), after }), req,
    }, tx);
  });
  return { ...after, changedAt: new Date() };
}
