/**
 * npm run admin:add -- --email admin@example.com --preset support
 * npm run admin:add -- --email admin@example.com --permissions customers.view,orders.view
 *
 * Makes an existing, dedicated, verified account a platform ADMINISTRATOR with only the
 * permissions given. Owner-only powers (managing admins, platform settings) can never be
 * given. Never creates an account and never handles a password.
 * Signs that account out everywhere and writes an audit-log entry.
 */
import prisma from "../../src/utils/prisma.js";
import { PERMISSIONS, PRESETS, resolvePermissions } from "../../src/platform/permissions.js";
import { args, fail, emailArg, loadDedicatedAccount, confirmByTyping, hostLabel } from "./common.js";

const USAGE = "npm run admin:add -- --email admin@example.com (--preset <name> | --permissions a,b)";
const opts = args();

if (opts.help || opts["list-permissions"]) {
  console.log(`\nUsage: ${USAGE}\n\nPermissions:`);
  for (const [k, v] of Object.entries(PERMISSIONS)) console.log(`  ${k.padEnd(20)} ${v}`);
  console.log(`\nPresets:`);
  for (const [k, v] of Object.entries(PRESETS)) console.log(`  ${k.padEnd(14)} ${v.join(", ")}`);
  console.log("");
  process.exit(0);
}

const email = emailArg(opts.email, USAGE);
let permissions;
try {
  permissions = resolvePermissions({ list: opts.permissions === true ? "" : opts.permissions, preset: opts.preset === true ? "" : opts.preset });
} catch (e) {
  fail(e.message);
}
if (!permissions.length) fail(`Give at least one permission with --preset or --permissions.\n  See them all: npm run admin:add -- --help`);

try {
  const user = await loadDedicatedAccount(prisma, email);

  await confirmByTyping(
    email,
    [
      `Database: ${hostLabel()}`,
      `Make this account a PLATFORM ADMINISTRATOR:`,
      `  ${user.name} <${user.email}>  (account #${user.id})`,
      `Permissions:`,
      ...permissions.map((p) => `  - ${p}: ${PERMISSIONS[p]}`),
      ``,
      `- It stops being a customer account and is signed out everywhere.`,
      `- It can't manage administrators, change platform settings or act on the owner.`,
    ].join("\n"),
  );

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { role: "PLATFORM_ADMIN", token_version: { increment: 1 } },
    });
    await tx.platformAdmin.create({ data: { user_id: user.id, permissions, status: "ACTIVE" } });
    await tx.auditLog.create({
      data: {
        actor_role: "SYSTEM",
        action: "admin.add",
        target_type: "User",
        target_id: String(user.id),
        details: { email: user.email, permissions, via: "terminal" },
      },
    });
  });

  console.log(`\n✓ ${user.email} is now a platform administrator (${permissions.length} permission${permissions.length === 1 ? "" : "s"}).`);
  console.log(`  They can sign in at /admin/login once secure Admin Portal sign-in is enabled (Stage 3).\n`);
} catch (err) {
  fail(err?.message || String(err));
} finally {
  await prisma.$disconnect();
}
