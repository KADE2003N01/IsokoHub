/**
 * npm run owner:bootstrap -- --email owner@example.com
 *
 * Makes ONE existing, dedicated, verified account the IsokoHub platform owner.
 * - Database preflight first (every migration applied, Stage A.1 schema present), then
 *   refuses if an owner already exists (the database also enforces this with a unique index),
 *   then checks the account. Only after all of that does it ask anything.
 * - Never creates an account and never handles a password: register the account normally
 *   first, confirm its email, then run this.
 * - One transaction: role, sign-out everywhere, audit "owner.bootstrap" with
 *   actor_label "terminal: <operator>".
 */
import prisma from "../../src/utils/prisma.js";
import { assertPreflight, bootstrapOwner, Refused } from "../../src/platform/admins/provisioning.js";
import { args, fail, emailArg, loadDedicatedAccount, requireTerminal, confirmByTyping, askOperator, hostLabel } from "./common.js";

const USAGE = "npm run owner:bootstrap -- --email owner@example.com";
const opts = args();
const email = emailArg(opts.email, USAGE);

try {
  console.log(`\nDatabase: ${hostLabel()}`);
  await assertPreflight({ needKeys: true });
  const existing = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" }, select: { id: true } });
  if (existing) fail(`IsokoHub already has a platform owner. There can only be one.`);
  const user = await loadDedicatedAccount(prisma, email);
  requireTerminal();

  await confirmByTyping(
    email,
    [
      `Make this account the IsokoHub PLATFORM OWNER:`,
      `  ${user.name} <${user.email}>  (account #${user.id})`,
      ``,
      `- It gets full authority over the platform, including appointing administrators.`,
      `- It stops being a customer account and is signed out everywhere.`,
      `- This can't be undone with a command; there is no ownership transfer.`,
    ].join("\n"),
  );
  const operator = await askOperator();

  await bootstrapOwner({ userId: user.id, operator, host: hostLabel() });

  console.log(`\n✓ ${user.email} is now the IsokoHub platform owner.`);
  console.log(`  Next: sign in at /admin/login, set up two-factor authentication and save the recovery codes.`);
  console.log(`  Administrators can be appointed only after that.\n`);
} catch (err) {
  if (err instanceof Refused) fail(err.message);
  fail(`Failed (${err?.code || err?.name || "error"}). Nothing was changed.`);
} finally {
  await prisma.$disconnect();
}
