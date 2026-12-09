/**
 * npm run owner:bootstrap -- --email owner@example.com
 *
 * Makes ONE existing, dedicated, verified account the IsokoHub platform owner.
 * - Refuses if an owner already exists (the database also enforces this).
 * - Never creates an account and never handles a password: register the account
 *   normally first, confirm its email, then run this.
 * - Signs that account out everywhere and writes an audit-log entry.
 */
import prisma from "../../src/utils/prisma.js";
import { args, fail, emailArg, loadDedicatedAccount, confirmByTyping, hostLabel } from "./common.js";

const USAGE = "npm run owner:bootstrap -- --email owner@example.com";
const opts = args();
const email = emailArg(opts.email, USAGE);

try {
  const existing = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" }, select: { email: true } });
  if (existing) fail(`IsokoHub already has a platform owner. There can only be one.`);

  const user = await loadDedicatedAccount(prisma, email);

  await confirmByTyping(
    email,
    [
      `Database: ${hostLabel()}`,
      `Make this account the IsokoHub PLATFORM OWNER:`,
      `  ${user.name} <${user.email}>  (account #${user.id})`,
      ``,
      `- It gets full authority over the platform, including appointing administrators.`,
      `- It stops being a customer account and is signed out everywhere.`,
      `- This can't be undone with a command; only the documented recovery procedure changes the owner.`,
    ].join("\n"),
  );

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { role: "PLATFORM_OWNER", token_version: { increment: 1 } },
    });
    await tx.auditLog.create({
      data: {
        actor_role: "SYSTEM",
        action: "owner.bootstrap",
        target_type: "User",
        target_id: String(user.id),
        details: { email: user.email, via: "terminal" },
      },
    });
  });

  console.log(`\n✓ ${user.email} is now the IsokoHub platform owner.`);
  console.log(`  Sign in at /admin/login once secure Admin Portal sign-in is enabled (Stage 3).`);
  console.log(`  You'll be asked to set up two-factor authentication on first sign-in.\n`);
} catch (err) {
  // The partial unique index "User_one_platform_owner" stops a second owner even in a race.
  if (err?.code === "P2002") fail("IsokoHub already has a platform owner. There can only be one.");
  fail(err?.message || String(err));
} finally {
  await prisma.$disconnect();
}
