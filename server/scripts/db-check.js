/**
 * npm run db:check
 * Read-only: confirms DATABASE_URL and DIRECT_URL both connect, point at the SAME
 * database, and shows how many tables it has. Never prints passwords.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const results = {};
for (const key of ["DATABASE_URL", "DIRECT_URL"]) {
  const raw = process.env[key];
  if (!raw) {
    console.log(`✗ ${key.padEnd(12)} not set in server/.env`);
    continue;
  }
  const url = new URL(raw);
  const label = `${url.hostname.includes("-pooler") ? "pooled" : "direct"} · ${url.hostname.replace(/^([^.]+)/, (h) => h.slice(0, 8) + "…")}`;
  const prisma = new PrismaClient({ datasourceUrl: raw, log: [] });
  try {
    const [row] = await prisma.$queryRawUnsafe(
      `select current_database() as db,
              (select count(*)::int from information_schema.tables where table_schema = 'public') as tables`,
    );
    results[key] = row.db;
    console.log(`✓ ${key.padEnd(12)} connected  db="${row.db}"  tables=${row.tables}  (${label})`);
  } catch (e) {
    console.log(`✗ ${key.padEnd(12)} FAILED  ${e.message.trim().split("\n").pop()}`);
  } finally {
    await prisma.$disconnect();
  }
}

const problems = [];
if (results.DATABASE_URL && results.DIRECT_URL && results.DATABASE_URL !== results.DIRECT_URL) {
  problems.push(`The two URLs use different databases ("${results.DATABASE_URL}" vs "${results.DIRECT_URL}"). Make them the same.`);
}
if (process.env.DIRECT_URL?.includes("-pooler")) {
  problems.push(`DIRECT_URL should be the direct link: remove "-pooler" from its host.`);
}
problems.forEach((p) => console.log(`! ${p}`));
process.exit(Object.keys(results).length === 2 && !problems.length ? 0 : 1);
