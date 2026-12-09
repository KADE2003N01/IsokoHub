import { PrismaClient } from "@prisma/client";
import { config } from "../config/env.js";

// One shared client for the whole process. The connection string comes only from
// DATABASE_URL (server/.env locally, Render env vars in production; checked in
// config/env.js) and is never sent to the frontend.
// Prisma's own log lines can quote query arguments (emails, hashes, tokens): they are
// received as events and only their first line is printed, without email addresses.
const levels = config.isProduction ? ["error"] : ["warn", "error"];
const prisma = new PrismaClient({ log: levels.map((level) => ({ emit: "event", level })) });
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
