// Synchronization history: one SyncRun row per extract / import / apply / confirm run.
import crypto from "node:crypto";
import prisma from "../utils/prisma.js";

/** Identifies this running process in audit details (G.7 application identity). */
export const processInstanceId = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

export const startRun = ({ kind, direction = null, manifestId = null, actorLabel = null }) =>
  prisma.syncRun.create({ data: { kind, direction, manifest_id: manifestId, actor_label: actorLabel } });

export const finishRun = (id, { status, manifestId, counts, error } = {}) =>
  prisma.syncRun.update({ where: { id }, data: { status, finished_at: new Date(), ...(manifestId ? { manifest_id: manifestId } : {}), ...(counts ? { counts } : {}), ...(error ? { error: String(error).slice(0, 500) } : {}) } }).catch(() => null);
