// Shared helpers for the Admin Portal terminal commands (owner:bootstrap, admin:add, admin:list).
// These commands are the ONLY way to create the platform owner or add an administrator
// from the server. No HTTP route can do either.
import readline from "node:readline/promises";
import { cleanEmail } from "../../src/utils/validation.js";

/** Reads --name value / --name=value flags. */
export function args(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m) continue;
    if (m[2] !== undefined) out[m[1]] = m[2];
    else if (argv[i + 1] && !argv[i + 1].startsWith("--")) out[m[1]] = argv[++i];
    else out[m[1]] = true;
  }
  return out;
}

export function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

export function emailArg(value, usage) {
  if (!value || value === true) fail(`Give the account's email.\n  Usage: ${usage}`);
  try {
    return cleanEmail(value);
  } catch (e) {
    fail(e.message);
  }
}

/**
 * The account must be a fresh, dedicated one: registered normally, email verified, a plain
 * customer account with no shop, no orders and no suspension. Platform accounts stay
 * separate from shopping and selling accounts.
 */
export async function loadDedicatedAccount(prisma, email) {
  const user = await prisma.user.findUnique({
    where: { email },
    include: { vendor: { select: { id: true } }, _count: { select: { orders: true } } },
  });
  if (!user) fail(`No account uses ${email}. Register it first at /register, confirm the email, then run this again.`);
  if (user.role === "PLATFORM_OWNER") fail(`${email} is already the platform owner.`);
  if (user.role === "PLATFORM_ADMIN") fail(`${email} is already a platform administrator.`);
  if (user.role === "VENDOR" || user.vendor) fail(`${email} is a vendor account. Use a separate, dedicated account for the Admin Portal.`);
  if (!user.email_verified_at) fail(`${email} hasn't confirmed its email yet. Sign in once and enter the code, then run this again.`);
  if (user.suspended_at) fail(`${email} is suspended.`);
  if (user._count.orders > 0) fail(`${email} has ${user._count.orders} order(s). Use a separate, dedicated account for the Admin Portal, not a shopping account.`);
  return user;
}

/** Asks the person at the terminal to type the email again. Refuses without a real terminal. */
export async function confirmByTyping(email, summary) {
  console.log(`\n${summary}\n`);
  if (!process.stdin.isTTY) fail("This command needs an interactive terminal to confirm. Run it directly in a terminal.");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const typed = (await rl.question(`Type the email (${email}) to confirm, or press Enter to cancel: `)).trim().toLowerCase();
  rl.close();
  if (typed !== email) fail("Cancelled. Nothing was changed.");
}

export function hostLabel() {
  try {
    const h = new URL(process.env.DATABASE_URL).hostname;
    return h.replace(/^([^.]+)/, (x) => x.slice(0, 10) + "…");
  } catch {
    return "(unknown)";
  }
}
