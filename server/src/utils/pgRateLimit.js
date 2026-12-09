// Fixed-window counters in PostgreSQL (table "AuthRateLimit"), shared by every API process
// and kept across restarts. Each change is one atomic upsert. Keys are SHA-256 hashed, so
// the table never holds email addresses or IP addresses in clear.
//
// - PgStore: a store for express-rate-limit (one instance per limiter, distinct prefixes).
// - bump/peek/reset: direct counters for limits express-rate-limit can't express.
import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import prisma from "./prisma.js";

const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const hashKey = (key) => crypto.createHash("sha256").update(String(key)).digest("hex");

/** Adds one hit to `key` in a window of `windowMs`; returns { totalHits, resetTime }. */
export async function bump(key, windowMs) {
  const span = Prisma.sql`(${windowMs} * interval '1 millisecond')`;
  const [row] = await prisma.$queryRaw`
    INSERT INTO "AuthRateLimit" AS r ("key", "hits", "reset_at") VALUES (${hashKey(key)}, 1, ${NOW} + ${span})
    ON CONFLICT ("key") DO UPDATE SET
      "hits"     = CASE WHEN r."reset_at" <= ${NOW} THEN 1 ELSE r."hits" + 1 END,
      "reset_at" = CASE WHEN r."reset_at" <= ${NOW} THEN ${NOW} + ${span} ELSE r."reset_at" END
    RETURNING "hits", "reset_at"`;
  return { totalHits: row.hits, resetTime: row.reset_at }; // stored as UTC; Prisma reads it as UTC
}

/** Current hits for `key` in its unexpired window (0 if none). */
export async function peek(key) {
  const [row] = await prisma.$queryRaw`
    SELECT "hits" FROM "AuthRateLimit" WHERE "key" = ${hashKey(key)} AND "reset_at" > ${NOW}`;
  return row?.hits ?? 0;
}

export async function reset(key) {
  await prisma.$executeRaw`DELETE FROM "AuthRateLimit" WHERE "key" = ${hashKey(key)}`;
}

async function decrement(key) {
  await prisma.$executeRaw`
    UPDATE "AuthRateLimit" SET "hits" = GREATEST("hits" - 1, 0) WHERE "key" = ${hashKey(key)} AND "reset_at" > ${NOW}`;
}

// Expired rows are deleted now and then (the timer never keeps the process alive).
let sweeper = null;
function startSweeper() {
  if (sweeper) return;
  sweeper = setInterval(() => {
    prisma.$executeRaw`DELETE FROM "AuthRateLimit" WHERE "reset_at" < ${NOW} - interval '1 hour'`.catch(() => {});
  }, 10 * 60_000);
  sweeper.unref();
}

/** express-rate-limit store. Give each limiter its own `prefix`. */
export class PgStore {
  constructor(prefix) {
    this.prefix = prefix;
    this.localKeys = false;
  }
  init(options) {
    this.windowMs = options.windowMs;
    startSweeper();
  }
  increment(key) {
    return bump(`${this.prefix}:${key}`, this.windowMs);
  }
  decrement(key) {
    return decrement(`${this.prefix}:${key}`);
  }
  resetKey(key) {
    return reset(`${this.prefix}:${key}`);
  }
}
