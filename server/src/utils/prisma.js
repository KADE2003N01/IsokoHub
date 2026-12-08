import { PrismaClient } from "@prisma/client";
import { config } from "../config/env.js";

// One shared client for the whole process. The connection string comes only from
// DATABASE_URL (server/.env locally, Render env vars in production; checked in
// config/env.js) and is never sent to the frontend.
const prisma = new PrismaClient({
  log: config.isProduction ? ["error"] : ["warn", "error"],
});

// Close pooled connections cleanly when Render (or Ctrl+C) stops the process.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

export default prisma;
