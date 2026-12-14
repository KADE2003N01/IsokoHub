// Shared helpers for the Admin Portal terminal commands (owner:bootstrap, owner:recover,
// admin:add, admin:list). These commands are the ONLY way to create the platform owner or
// add an administrator from the server. No HTTP route can do either.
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
 * separate from shopping and selling accounts. Read-only.
 */
export async function loadDedicatedAccount(prisma, email) {
  const user = await prisma.user.findUnique({
    where: { email },
    include: { vendor: { select: { id: true } }, platform_admin: { select: { status: true } }, _count: { select: { orders: true } } },
  });
  if (!user) fail(`No account uses ${email}. Register it first at /register, confirm the email, then run this again.`);
  if (user.role === "PLATFORM_OWNER") fail(`${email} is already the platform owner.`);
  if (user.platform_admin?.status === "REVOKED") {
    fail(`${email} had its administrator access permanently revoked. Revocation is final: a new appointment needs a new, dedicated account.`);
  }
  if (user.role === "PLATFORM_ADMIN") fail(`${email} is already a platform administrator.`);
  if (user.role === "VENDOR" || user.vendor) fail(`${email} is a vendor account. Use a separate, dedicated account for the Admin Portal.`);
  if (!user.email_verified_at) fail(`${email} hasn't confirmed its email yet. Sign in once and enter the code, then run this again.`);
  if (user.suspended_at) fail(`${email} is suspended.`);
  if (user._count.orders > 0) fail(`${email} has ${user._count.orders} order(s). Use a separate, dedicated account for the Admin Portal, not a shopping account.`);
  return user;
}

/** Refuses unless a person is at a real terminal (no pipes, no scripts). */
export function requireTerminal() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail("This command needs an interactive terminal. Run it directly in a terminal; it can't be piped or scripted. Nothing was changed.");
  }
}

/** One question at the terminal; the answer trimmed. */
export async function ask(question) {
  requireTerminal();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** Asks the person at the terminal to type the email again. Refuses without a real terminal. */
export async function confirmByTyping(email, summary) {
  requireTerminal();
  console.log(`\n${summary}\n`);
  const typed = (await ask(`Type the email (${email}) to confirm, or press Enter to cancel: `)).toLowerCase();
  if (typed !== email) fail("Cancelled. Nothing was changed.");
}

/** The operator's full name, recorded in the audit log as actor_label "terminal: <name>". */
export async function askOperator() {
  const name = await ask("Your full name (recorded in the audit log): ");
  if (name.length < 3) fail("A name is required. Nothing was changed.");
  return name;
}

/** "ep-aged-bo…  / dbname" (+ schema if not public). Never the user name or password. */
export function hostLabel() {
  try {
    const u = new URL(process.env.DATABASE_URL);
    const host = u.hostname.replace(/^([^.]+)/, (x) => (x.length > 10 ? x.slice(0, 10) + "…" : x));
    const db = decodeURIComponent(u.pathname.slice(1)) || "?";
    const schema = u.searchParams.get("schema");
    return `${host} / ${db}${schema && schema !== "public" ? ` (schema ${schema})` : ""}`;
  } catch {
    return "(unknown)";
  }
}
