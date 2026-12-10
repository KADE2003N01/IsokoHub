/**
 * Internal helper of `npm run ops` (not a command of its own).
 *
 * Read commands run on a READ-ONLY database connection, so they can't record anything. When a
 * read command is asked to reveal personal data (--show-private), cli.js first reads the data
 * on that read-only connection, then runs THIS process on the normal connection to:
 *   1. check the platform owner's current authenticator code (same rules as sign-in), and
 *   2. write the "platform.personal_data.revealed" audit record.
 * Only if both succeed does the parent print the unmasked values.
 *
 * Input arrives on stdin as JSON (never on the command line, so the code isn't visible in the
 * process list). Output is one JSON line: {"ok":true} or {"ok":false,"message":"..."}.
 */
import "dotenv/config";

let input = "";
for await (const chunk of process.stdin) input += chunk;

let result;
try {
  const request = JSON.parse(input);
  const prisma = (await import("../../src/utils/prisma.js")).default;
  const provisioning = await import("../../src/platform/admins/provisioning.js");
  const { authorizeTerminalReveal } = await import("../../src/platform/privacy.js");
  try {
    await authorizeTerminalReveal(request, { ownerTerminalActor: (o) => provisioning.ownerTerminalActor(o), db: prisma });
    result = { ok: true };
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
} catch (err) {
  // Messages from the services never contain personal data or secrets.
  const known = err?.statusCode || err?.status || err?.name === "Refused" || err?.constructor?.name === "Refused";
  result = { ok: false, message: known ? err.message : `Couldn't authorize the reveal (${err?.code || err?.name || "error"}).` };
}
process.stdout.write(`${JSON.stringify(result)}\n`);
process.exit(result.ok ? 0 : 1);
