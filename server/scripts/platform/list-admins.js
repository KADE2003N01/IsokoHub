/**
 * npm run owner:list
 * Read-only: shows the platform owner and every administrator with their status and permissions.
 */
import prisma from "../../src/utils/prisma.js";
import { maskEmail } from "../../src/platform/actors.js";
import { table } from "../ops/cli.js";
import { hostLabel } from "./common.js";

try {
  const people = await prisma.user.findMany({
    where: { role: { in: ["PLATFORM_OWNER", "PLATFORM_ADMIN"] } },
    select: { id: true, name: true, email: true, role: true, totp_enabled_at: true, suspended_at: true, platform_admin: true },
    orderBy: [{ role: "asc" }, { id: "asc" }],
  });
  console.log(`\nDatabase: ${hostLabel()}`);
  if (!people.length) console.log("No platform owner or administrators yet.\n  Create the owner: npm run owner:bootstrap -- --email owner@example.com\n");
  else {
    const rows = people.map((p) => ({
      id: p.id,
      role: p.role === "PLATFORM_OWNER" ? "OWNER" : "ADMIN",
      name: p.name,
      email: maskEmail(p.email),
      status: p.role === "PLATFORM_OWNER" ? "ACTIVE" : p.platform_admin?.status || "?",
      twoFactor: p.totp_enabled_at ? "on" : "not set up",
      account: p.suspended_at ? "SUSPENDED" : "active",
      permissions: p.role === "PLATFORM_ADMIN" ? p.platform_admin?.permissions?.join(", ") || "(none)" : "n/a",
    }));
    const columns = [
      ["Role", (p) => p.role], ["ID", (p) => p.id], ["Name", (p) => p.name],
      ["Email", (p) => p.email], ["Status", (p) => p.status], ["2FA", (p) => p.twoFactor],
      ["Account", (p) => p.account], ["Permissions", (p) => p.permissions],
    ];
    console.log(table(rows, columns));
  }
  console.log("");
} finally {
  await prisma.$disconnect();
}
