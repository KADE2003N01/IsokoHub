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
import { maskReadlineInput } from "../platform/hidden-input.js";
import { COMMANDS, parseArgs, READ, run } from "./cli.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opts = parseArgs(argv);
const cmd = COMMANDS[opts._[0]];
const kind = cmd && (typeof cmd.kind === "function" ? cmd.kind(opts) : cmd.kind);

export function readOnlyUrl(raw) {
  const u = new URL(raw);
  // Keep any options already there (e.g. the offline workspace marker) and add read-only.
  const existing = (u.searchParams.get("options") || "").replace(/-c default_transaction_read_only=\S+/g, "").trim();
  u.searchParams.set("options", `${existing} -c default_transaction_read_only=on`.trim());
  return u.toString();
}
// Configuration first: env.js loads server/.env, or .env.offline (with override) offline, and
// classifies the target. Only AFTER that is the read-only URL set; otherwise the offline file
// would replace it and a read command would run on a writable connection.
const { config } = await import("../../src/config/env.js");
// The normal (writable) connection, kept for the reveal helper (scripts/ops/reveal.js) only.
const writableUrl = process.env.DATABASE_URL;
if (kind === READ) {
  const base = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (base) process.env.DATABASE_URL = readOnlyUrl(base);
}
export const opsEnvironment = config.databaseTarget.environment;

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
  loginPolicy: await import("../../src/platform/auth/loginPolicyService.js"),
  staff: await import("../../src/platform/businessStaffManagement.js"),
  reports: await import("../../src/platform/reports/directory.js"),
  ops: {
    storage: await import("../../src/operations/storage.js"),
    backup: await import("../../src/operations/backup.js"),
    monitoring: await import("../../src/operations/monitoring.js"),
    offline: await import("../../src/operations/offline.js"),
    diagnostics: await import("../../src/operations/diagnostics.js"),
  },
  sync: {
    status: await import("../../src/sync/status.js"),
    keys: await import("../../src/sync/keys.js"),
    extract: await import("../../src/sync/extract.js"),
    importer: await import("../../src/sync/importer.js"),
    submission: await import("../../src/sync/submission.js"),
  },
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
  columns: process.stdout.isTTY ? process.stdout.columns : undefined,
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
  // Owner code check + audit record on the normal connection, in a separate process (this one
  // is read-only for read commands). The request goes over stdin, never the command line.
  authorizeReveal: (request) => {
    const r = spawnSync(process.execPath, [path.join(here, "reveal.js")], {
      input: JSON.stringify(request),
      env: { ...process.env, DATABASE_URL: writableUrl },
      stdio: ["pipe", "pipe", "inherit"],
      encoding: "utf8",
      timeout: 60000,
    });
    let out = null;
    try {
      out = JSON.parse(String(r.stdout || "").trim().split("\n").pop());
    } catch {}
    if (!out?.ok) throw Object.assign(new Error(out?.message || "Couldn't authorize the reveal. Nothing was shown."), { statusCode: 403 });
  },
  environment: opsEnvironment,
  // The interactive menu runs each chosen command as its own process, exactly as if typed:
  // read commands then get the read-only connection, changes the full safety steps.
  runCommand: (args) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...args], { stdio: "inherit" }).status ?? 1,
  runExternal: (script, args) => spawnSync(process.execPath, [path.join(here, "../..", script), ...args], { stdio: "inherit" }).status ?? 1,
};

const code = await run(argv, io, deps);
await prisma.$disconnect().catch(() => {});
process.exit(code);
