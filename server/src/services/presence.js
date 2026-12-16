// Online status and last seen, for every role (migration x_presence).
//
// The server decides who is online; the browser only reports that it is still there.
//   - Each browser profile keeps a random device id (localStorage). Only an HMAC of it is stored.
//   - One tab per device sends a heartbeat every BEAT_SECONDS. A device is online while its last
//     beat is under OFFLINE_AFTER_SECONDS old, its session hasn't expired, its token_version is
//     still the account's, and the account isn't suspended (administrators: status ACTIVE).
//   - An account is online when at least one of its devices is.
//   - Last seen (UserPresence) only ever moves forward and is never removed by cleanup.
// Every time comparison uses the database clock, so several API instances always agree.
import crypto from "node:crypto";
import prisma from "../utils/prisma.js";
import { config } from "../config/env.js";

export const BEAT_SECONDS = 30;
export const OFFLINE_AFTER_SECONDS = 90;
export const WRITE_GAP_SECONDS = 20; // a device row is written at most this often
export const MAX_DEVICES = 10; // live devices per account and channel; the 11th replaces the oldest
export const RETAIN_HOURS = 24; // ended device rows are deleted after this
export const TICKET_SECONDS = 600; // the tab-close "leave" ticket
export const SWEEP_MS = 30_000;
export const MAX_LOOKUP = 100; // user ids per status lookup

const CHANNELS = new Set(["MARKETPLACE", "PLATFORM"]);
const DEVICE_ID = /^[A-Za-z0-9_-]{22,64}$/;

// A key of its own, derived from the session secret: device hashes and leave tickets can't be
// confused with session tokens, and no new secret has to be configured.
let key;
const hmacKey = () => (key ||= crypto.createHash("sha256").update(`isokohub-presence\0${config.jwt.secret}`).digest());
const mac = (text) => crypto.createHmac("sha256", hmacKey()).update(text).digest();

/** HMAC of the browser's device id for one channel, or null when the id is malformed. */
export function deviceHash(deviceId, channel) {
  if (typeof deviceId !== "string" || !DEVICE_ID.test(deviceId) || !CHANNELS.has(channel)) return null;
  return mac(`${channel}:${deviceId}`).toString("hex");
}

// ── Leave tickets (tab closed: navigator.sendBeacon can't send an Authorization header) ──────
export function leaveTicket(userId, hash, channel) {
  const body = Buffer.from(JSON.stringify({ u: userId, h: hash, c: channel, e: Math.floor(Date.now() / 1000) + TICKET_SECONDS })).toString("base64url");
  return `${body}.${mac(`leave:${body}`).toString("base64url")}`;
}

/** { userId, hash, channel } for a valid, unexpired ticket; otherwise null. */
export function readLeaveTicket(ticket) {
  if (typeof ticket !== "string" || ticket.length > 512) return null;
  const [body, sig] = ticket.split(".");
  if (!body || !sig) return null;
  const want = mac(`leave:${body}`);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!Number.isInteger(t.u) || typeof t.h !== "string" || !/^[a-f0-9]{64}$/.test(t.h) || !CHANNELS.has(t.c)) return null;
    if (!(t.e > Date.now() / 1000)) return null;
    return { userId: t.u, hash: t.h, channel: t.c };
  } catch {
    return null;
  }
}

// ── Is the x_presence migration applied to this database? ─────────────────────────────────
// Until it is, presence is simply off: lists show no dot, beats are accepted and ignored, and the
// cleanup job doesn't run. Checked once per process (re-checked every 5 minutes while missing).
let ready = null;
let checkedAt = 0;
export async function isReady() {
  if (ready === true) return true;
  if (ready === false && Date.now() - checkedAt < 5 * 60_000) return false;
  checkedAt = Date.now();
  try {
    const [r] = await prisma.$queryRawUnsafe(`SELECT to_regclass('public."PresenceDevice"') IS NOT NULL AND to_regclass('public."UserPresence"') IS NOT NULL AS ok`);
    const was = ready;
    ready = !!r?.ok;
    if (!ready && was !== false) console.log("  Presence: off (migration x_presence is not applied to this database)");
  } catch {
    ready = false;
  }
  return ready;
}

// ── The online rule, in SQL (d = PresenceDevice, u = User, pa = PlatformAdmin) ──────────────
const NOW = `(now() AT TIME ZONE 'UTC')`;
const LIVE = `
  d.ended_at IS NULL
  AND d.last_beat_at >= ${NOW} - make_interval(secs => ${OFFLINE_AFTER_SECONDS})
  AND d.session_expires_at > ${NOW}
  AND d.token_version = u.token_version
  AND u.suspended_at IS NULL
  AND (u.role <> 'PLATFORM_ADMIN' OR pa.status = 'ACTIVE')`;

/**
 * One heartbeat. `sessionExp` is the session token's exp (seconds since epoch).
 * Writes at most once every WRITE_GAP_SECONDS per device (unless something changed).
 * Returns { ticket, beatSeconds }.
 */
export async function beat(userId, { hash, channel, tokenVersion, sessionExp }) {
  if (!(await isReady())) return { ticket: null, beatSeconds: BEAT_SECONDS, presence: "off" };
  const rows = await prisma.$queryRawUnsafe(
    `WITH up AS (
       INSERT INTO "PresenceDevice" AS p
         ("user_id", "device_hash", "channel", "token_version", "session_expires_at", "first_beat_at", "last_beat_at")
       VALUES ($1, $2, $3::"PresenceChannel", $4, to_timestamp($5) AT TIME ZONE 'UTC', ${NOW}, ${NOW})
       ON CONFLICT ("user_id", "device_hash") DO UPDATE SET
         "token_version" = EXCLUDED."token_version",
         "session_expires_at" = EXCLUDED."session_expires_at",
         "first_beat_at" = CASE WHEN p."ended_at" IS NULL THEN p."first_beat_at" ELSE EXCLUDED."first_beat_at" END,
         "last_beat_at" = EXCLUDED."last_beat_at",
         "ended_at" = NULL,
         "end_reason" = NULL
       WHERE p."ended_at" IS NOT NULL
          OR p."last_beat_at" < EXCLUDED."last_beat_at" - make_interval(secs => ${WRITE_GAP_SECONDS})
          OR p."token_version" <> EXCLUDED."token_version"
          OR p."session_expires_at" <> EXCLUDED."session_expires_at"
       RETURNING (p."first_beat_at" = p."last_beat_at") AS started
     ),
     seen AS (
       INSERT INTO "UserPresence" AS s ("user_id", "last_seen_at", "updated_at")
       SELECT $1, ${NOW}, ${NOW} WHERE EXISTS (SELECT 1 FROM up)
       ON CONFLICT ("user_id") DO UPDATE SET
         "last_seen_at" = GREATEST(s."last_seen_at", EXCLUDED."last_seen_at"),
         "updated_at" = EXCLUDED."updated_at"
       RETURNING 1
     )
     SELECT (SELECT started FROM up) AS started`,
    userId, hash, channel, tokenVersion, sessionExp,
  );
  if (rows[0]?.started) await trimDevices(userId, channel); // a new or returning device
  return { ticket: leaveTicket(userId, hash, channel), beatSeconds: BEAT_SECONDS };
}

/** Keeps at most MAX_DEVICES live devices per account and channel: the oldest are REPLACED. */
async function trimDevices(userId, channel) {
  await prisma.$executeRawUnsafe(
    `UPDATE "PresenceDevice" SET "ended_at" = ${NOW}, "end_reason" = 'REPLACED'
     WHERE "id" IN (
       SELECT "id" FROM "PresenceDevice"
       WHERE "user_id" = $1 AND "channel" = $2::"PresenceChannel" AND "ended_at" IS NULL
       ORDER BY "last_beat_at" DESC, "id" DESC
       OFFSET ${MAX_DEVICES}
     )`,
    userId, channel,
  );
}

/** Ends one device now (sign-out or last tab closed). Last seen becomes now. */
export async function end(userId, hash, reason = "LOGOUT") {
  if (!(await isReady())) return false;
  const n = await prisma.$executeRawUnsafe(
    `WITH ended AS (
       UPDATE "PresenceDevice" SET "ended_at" = ${NOW}, "end_reason" = $3,
         "last_beat_at" = GREATEST("last_beat_at", ${NOW})
       WHERE "user_id" = $1 AND "device_hash" = $2 AND "ended_at" IS NULL
       RETURNING "user_id"
     )
     INSERT INTO "UserPresence" AS s ("user_id", "last_seen_at", "updated_at")
     SELECT DISTINCT "user_id", ${NOW}, ${NOW} FROM ended
     ON CONFLICT ("user_id") DO UPDATE SET
       "last_seen_at" = GREATEST(s."last_seen_at", EXCLUDED."last_seen_at"),
       "updated_at" = EXCLUDED."updated_at"`,
    userId, hash, reason,
  );
  return n > 0;
}

/**
 * Status of each account: { [id]: { online, lastSeenAt, onlineUntil } }.
 *   online       at least one live device now
 *   lastSeenAt   now when online; otherwise the stored last seen, or null ("Never seen")
 *   onlineUntil  when the newest live beat stops counting; the page turns the dot grey by itself
 *                then, if no newer status has arrived
 */
export async function statusOf(userIds) {
  const ids = [...new Set((userIds || []).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 500);
  if (!ids.length || !(await isReady())) return {};
  const rows = await prisma.$queryRawUnsafe(
    `SELECT u."id",
            s."last_seen_at",
            ${NOW} AS now,
            (SELECT max(d."last_beat_at") FROM "PresenceDevice" d WHERE d."user_id" = u."id" AND ${LIVE}) AS live_beat
     FROM "User" u
     LEFT JOIN "PlatformAdmin" pa ON pa."user_id" = u."id"
     LEFT JOIN "UserPresence" s ON s."user_id" = u."id"
     WHERE u."id" = ANY($1::int[])`,
    ids,
  );
  const out = {};
  for (const r of rows) {
    const online = !!r.live_beat;
    out[r.id] = {
      online,
      lastSeenAt: online ? r.now : r.last_seen_at || null,
      onlineUntil: online ? new Date(r.live_beat.getTime() + OFFLINE_AFTER_SECONDS * 1000) : null,
    };
  }
  return out;
}

/** Adds `presence` to each list row, read with one query. `idOf(row)` gives the account id. */
export async function withPresence(rows, idOf = (r) => r.id) {
  const status = await statusOf(rows.map(idOf));
  // No status (presence off, or not visible): null, and the page shows no dot.
  for (const r of rows) r.presence = status[idOf(r)] || null;
  return rows;
}

/**
 * Cleanup, run by one instance at a time (advisory lock): ends devices that no longer count as
 * online, with the reason, and deletes rows that ended more than RETAIN_HOURS ago.
 * UserPresence is never touched here, so last seen survives the cleanup.
 */
export async function sweep() {
  if (!(await isReady())) return { skipped: true, ended: 0, deleted: 0 };
  return prisma.$transaction(async (tx) => {
    const [{ locked }] = await tx.$queryRawUnsafe(`SELECT pg_try_advisory_xact_lock(hashtext('isokohub.presence.sweep')) AS locked`);
    if (!locked) return { skipped: true, ended: 0, deleted: 0 };
    const ended = await tx.$executeRawUnsafe(
      `UPDATE "PresenceDevice" d SET "ended_at" = GREATEST(${NOW}, d."last_beat_at"), "end_reason" = CASE
         WHEN d."token_version" <> u."token_version" THEN 'REVOKED'
         WHEN u."suspended_at" IS NOT NULL OR (u."role" = 'PLATFORM_ADMIN' AND pa."status" IS DISTINCT FROM 'ACTIVE') THEN 'SUSPENDED'
         WHEN d."session_expires_at" <= ${NOW} THEN 'EXPIRED'
         ELSE 'TIMEOUT' END
       FROM "User" u LEFT JOIN "PlatformAdmin" pa ON pa."user_id" = u."id"
       WHERE u."id" = d."user_id" AND d."ended_at" IS NULL AND NOT (${LIVE})`,
    );
    const deleted = await tx.$executeRawUnsafe(
      `DELETE FROM "PresenceDevice" WHERE "ended_at" < ${NOW} - make_interval(hours => ${RETAIN_HOURS})`,
    );
    return { skipped: false, ended, deleted };
  });
}

let timer;
/** Starts the cleanup loop (safe to call on every instance). */
export function startSweeper() {
  if (timer) return;
  timer = setInterval(() => sweep().catch((e) => console.error(`Presence cleanup failed (${e?.code || e?.name || "Error"})`)), SWEEP_MS);
  timer.unref?.();
}
