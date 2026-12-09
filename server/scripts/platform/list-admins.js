/**
 * npm run admin:list
 * Read-only: shows the platform owner and every administrator with their status and permissions.
 */
import prisma from "../../src/utils/prisma.js";
import { hostLabel } from "./common.js";

try {
  const people = await prisma.user.findMany({
    where: { role: { in: ["PLATFORM_OWNER", "PLATFORM_ADMIN"] } },
    select: { id: true, name: true, email: true, role: true, totp_enabled_at: true, suspended_at: true, platform_admin: true },
    orderBy: [{ role: "asc" }, { id: "asc" }],
  });
  console.log(`\nDatabase: ${hostLabel()}`);
  if (!people.length) console.log("No platform owner or administrators yet.\n  Create the owner: npm run owner:bootstrap -- --email owner@example.com\n");
  for (const p of people) {
    const status = p.role === "PLATFORM_OWNER" ? "OWNER" : p.platform_admin?.status || "?";
    console.log(`\n${status.padEnd(9)} ${p.name} <${p.email}>  #${p.id}  2FA: ${p.totp_enabled_at ? "on" : "not set up"}${p.suspended_at ? "  (account suspended)" : ""}`);
    if (p.role === "PLATFORM_ADMIN") console.log(`          ${p.platform_admin?.permissions?.join(", ") || "(no permissions)"}`);
  }
  console.log("");
} finally {
  await prisma.$disconnect();
}
