import { PrismaClient } from "@prisma/client";
import { config } from "../config/env.js";

// One shared client for the whole process. The connection string comes only from
// DATABASE_URL (server/.env locally, Render env vars in production; checked in
// config/env.js) and is never sent to the frontend.
// Prisma's own log lines can quote query arguments (emails, hashes, tokens): they are
// received as events and only their first line is printed, without email addresses.
const levels = config.isProduction ? ["error"] : ["warn", "error"];
// Performance diagnostics (development only): QUERY_STATS=1 counts every SQL statement Prisma
// sends and its database time, process-wide. GET /api/v1/__query-stats reads the totals, so a
// script that sends one request at a time can measure the queries each request costs.
export const queryStats = { enabled: process.env.QUERY_STATS === "1" && !config.isProduction, statements: 0, dbMs: 0 };
// Interactive transactions ($transaction(async (tx) => …)) default to 2 s to start and 5 s to
// finish. The database is remote (Neon, us-east-2), so a transaction of several queries can pass
// 5 s and fail with P2028 "Transaction not found". These limits apply to every transaction.
const prisma = new PrismaClient({
  log: [...levels, ...(queryStats.enabled ? ["query"] : [])].map((level) => ({ emit: "event", level })),
  transactionOptions: { maxWait: 15000, timeout: 30000 },
});
if (queryStats.enabled) {
  prisma.$on("query", (e) => {
    queryStats.statements += 1;
    queryStats.dbMs += Number(e.duration) || 0;
  });
}
for (const level of levels) {
  prisma.$on(level, (e) => {
    const line = String(e?.message || "").split("\n").find((l) => l.trim()) || "";
    console.error(`prisma:${level} ${line.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]").slice(0, 200)}`);
  });
}

// Close pooled connections cleanly when Render (or Ctrl+C) stops the process.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

export default prisma;
