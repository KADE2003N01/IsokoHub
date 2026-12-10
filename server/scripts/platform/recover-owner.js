/**
 * npm run owner:recover -- --email owner@example.com
 *
 * EMERGENCY ONLY: the owner lost their authenticator AND their recovery codes.
 * Read docs/PLATFORM_SECURITY.md ("Owner emergency recovery") before running it.
 *
 * Needs an interactive terminal. Asks for the owner's email (typed), the operator's name,
 * the reason and an explicit confirmation that the owner's identity was verified
 * independently (in person or on a known channel, never only by an email or a message
 * that asks for this). Then, in one transaction: turns the owner's two-factor off,
 * deletes every recovery code, ends every owner session, and issues a one-time enrolment
 * PIN valid for 30 minutes, printed ONCE here and stored only as a hash. The owner signs
 * in with their password + this PIN and enrols a new authenticator. Audit-logged.
 *
 * There is no HTTP route for this. It never changes the owner's email or role.
 *
 * --with-password  FULL emergency recovery, when the password is ALSO lost: asks for a new
 *                  password (hidden, typed twice) and sets it in the SAME transaction as the
 *                  authenticator reset. The authenticator is always recovered first: platform
 *                  access still needs the PIN + a newly enrolled authenticator. (Password only,
 *                  authenticator still working? Use `npm run ops -- owner:password-reset`.)
 */
import readline from "node:readline/promises";
import prisma from "../../src/utils/prisma.js";
import { maskReadlineInput } from "./hidden-input.js";
import { args, fail, emailArg, hostLabel } from "./common.js";

const USAGE = "npm run owner:recover -- --email owner@example.com [--with-password]";

// Refuse before touching anything unless a person is at a real terminal.
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  fail("This command needs an interactive terminal. Run it directly in a terminal; it can't be scripted or piped.");
}

const opts = args();
const email = emailArg(opts.email, USAGE);
const { recoverOwner, findOwner, RecoveryRefused } = await import("../../src/platform/auth/ownerRecovery.js");
const { PIN_MINUTES } = await import("../../src/platform/auth/enrollmentPin.js");
const { assertPreflight, Refused } = await import("../../src/platform/admins/provisioning.js");

const withPassword = opts["with-password"] === true;
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q) => (await rl.question(q)).trim();
/** Secret input is redrawn as asterisks; the entered characters are never written. */
async function askHidden(q) {
  const restore = maskReadlineInput(rl, q);
  try {
    return await rl.question(q);
  } finally {
    restore();
  }
}

try {
  // Read-only checks before any question: right schema, keys configured, an owner exists.
  console.log(`\nDatabase: ${hostLabel()}`);
  await assertPreflight({ needKeys: true });
  const owner = await findOwner(email, { passwordLost: withPassword });

  console.log(
    [
      "",
      "OWNER EMERGENCY RECOVERY",
      `Database: ${hostLabel()}`,
      `Owner:    ${owner.name} <${owner.email}>  (account #${owner.id})`,
      `2FA:      ${owner.totp_enabled_at ? "enrolled" : "not enrolled"}`,
      "",
      "This will:",
      "  - turn the owner's two-factor OFF and delete the authenticator secret",
      "  - delete every recovery code (used and unused)",
      "  - end every Admin Portal session of the owner",
      `  - print a one-time enrolment PIN valid for ${PIN_MINUTES} minutes`,
      withPassword
        ? "  - SET A NEW PASSWORD (asked below, hidden) in the same transaction (--with-password)"
        : "The password, email and role are not changed. The owner needs the password to finish.",
      "",
    ].join("\n"),
  );

  const typed = (await ask(`Type the owner's email (${owner.email}) to continue: `)).toLowerCase();
  if (typed !== owner.email) fail("Cancelled. Nothing was changed.");
  const operator = await ask("Your full name (recorded in the audit log): ");
  if (operator.length < 3) fail("A name is required. Nothing was changed.");
  const reason = await ask("Reason for the recovery (recorded in the audit log): ");
  if (reason.length < 10) fail("Give a reason of at least 10 characters. Nothing was changed.");
  console.log(
    "\nConfirm you verified, independently of any message asking for this recovery, that the\n" +
      "person requesting it is the owner (in person, or on a phone number / channel you already knew).",
  );
  const confirm = await ask('Type "I VERIFIED THE OWNER" to confirm: ');
  if (confirm !== "I VERIFIED THE OWNER") fail("Cancelled. Nothing was changed.");
  let newPassword = null;
  if (withPassword) {
    console.log("\nThe owner (not the operator) should type the new password now. It isn't shown or logged.");
    newPassword = await askHidden("New owner password: ");
    if ((await askHidden("Type it again: ")) !== newPassword) fail("The passwords don't match. Nothing was changed.");
  }
  rl.close();

  const { pin, expiresAt, recoveryCodesInvalidated } = await recoverOwner({ email: owner.email, operator, reason, host: hostLabel(), newPassword });

  console.log(
    [
      "",
      `✓ Owner two-factor reset${newPassword ? " and new password set" : ""}. Every owner session has ended.`,
      `  Recovery codes invalidated: ${recoveryCodesInvalidated}`,
      "",
      "  ONE-TIME ENROLMENT PIN (shown only now; give it to the owner on a trusted channel):",
      "",
      `      ${pin}`,
      "",
      `  Valid until ${expiresAt.toISOString()} (${PIN_MINUTES} minutes), single use, 5 wrong entries end it.`,
      "  The owner signs in at /admin/login with their password, enters this PIN and scans a new QR code.",
      "  If it expires, run this command again.",
      "",
    ].join("\n"),
  );
} catch (err) {
  rl.close();
  if (err instanceof RecoveryRefused || err instanceof Refused || err?.statusCode === 400) fail(err.message);
  const identifier = typeof err?.code === "string" && /^[A-Z0-9_]+$/.test(err.code) ? err.code : err?.name;
  fail(`Recovery failed${identifier ? ` (${identifier})` : ""}. Nothing was changed.`);
} finally {
  await prisma.$disconnect();
}
