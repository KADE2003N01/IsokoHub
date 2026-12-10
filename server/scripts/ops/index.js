/**
 * npm run ops -- <command> [--flags]      (npm run ops -- help)
 *
 * The terminal entry point. Everything is in cli.js; this file only:
 *   - for READ commands, points the database connection at the DIRECT url with
 *     default_transaction_read_only=on BEFORE any service (and its Prisma client) is loaded, so
 *     PostgreSQL itself refuses every write those commands could attempt;
 *   - provides the real terminal (questions, hidden input for codes and passwords).
 */
import path from "node:path";
import readline from "node:readline";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import { maskReadlineInput } from "../platform/hidden-input.js";
import { COMMANDS, parseArgs, READ, run } from "./cli.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opts = parseArgs(argv);
const cmd = COMMANDS[opts._[0]];
const kind = cmd && (typeof cmd.kind === "function" ? cmd.kind(opts) : cmd.kind);

export function readOnlyUrl(raw) {
  const u = new URL(raw);
  u.searchParams.set("options", "-c default_transaction_read_only=on");
  return u.toString();
}
if (kind === READ) {
  const base = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (base) process.env.DATABASE_URL = readOnlyUrl(base);
}

const prisma = (await import("../../src/utils/prisma.js")).default;
const provisioning = await import("../../src/platform/admins/provisioning.js");
const { hostLabel } = await import("../platform/common.js");
const svc = {
  customers: await import("../../src/platform/customers/service.js"),
  vendors: await import("../../src/platform/vendors/service.js"),
  admins: await import("../../src/platform/admins/adminService.js"),
  owner: await import("../../src/platform/owner/service.js"),
  audit: await import("../../src/platform/auditQuery.js"),
  insights: await import("../../src/platform/insights/service.js"),
  recruitment: await import("../../src/platform/recruitment/service.js"),
  support: await import("../../src/platform/support/service.js"),
  marketplace: await import("../../src/platform/marketplace/service.js"),
  settings: await import("../../src/platform/settings.js"),
  twoFactor: await import("../../src/platform/auth/temporaryTwoFactor.js"),
  staff: await import("../../src/platform/businessStaffManagement.js"),
};

function question(q, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const output = opts.json ? process.stderr : process.stdout;
    const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
    const restore = hidden ? maskReadlineInput(rl, q, output) : null;
    rl.question(q, (answer) => {
      rl.close();
      restore?.();
      resolve(answer);
    });
  });
}

const io = {
  isTTY: !!(process.stdin.isTTY && process.stdout.isTTY),
  print: (s) => console.log(s),
  progress: (s) => console.error(s),
  error: (s) => console.error(`\n${s}\n`),
  ask: (q) => question(q),
  askHidden: (q) => question(q, { hidden: true }),
};

const deps = {
  svc,
  hostLabel,
  preflight: (o) => provisioning.assertPreflight(o),
  assertOwnerReady: () => provisioning.assertOwnerReady(),
  ownerTerminalActor: (o) => provisioning.ownerTerminalActor(o),
  verifyReadOnly: async () => {
    const [r] = await prisma.$queryRawUnsafe("SHOW default_transaction_read_only");
    return r?.default_transaction_read_only === "on";
  },
  runExternal: (script, args) => spawnSync(process.execPath, [path.join(here, "../..", script), ...args], { stdio: "inherit" }).status ?? 1,
};

const code = await run(argv, io, deps);
await prisma.$disconnect().catch(() => {});
process.exit(code);
