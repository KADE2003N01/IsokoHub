/**
 * npm run admin:add -- --from <customer/vendor id or email> --platform-email <new address> \
 *                      --responsibilities customer_support[,finance] --employment EMPLOYEE
 *
 * Stage A name kept for compatibility. Since Stage C this is `ops admin:appoint --direct`:
 * it creates a DEDICATED platform account linked to the person's marketplace account (which is
 * not changed), starts onboarding, and needs the platform owner's current authenticator code.
 * (--email is accepted as the old spelling of --from.)
 */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2).map((a) => (a === "--email" ? "--from" : a.startsWith("--email=") ? `--from=${a.slice(8)}` : a));
const r = spawnSync(process.execPath, [path.join(here, "../ops/index.js"), "admin:add", "--direct", ...args], { stdio: "inherit" });
process.exit(r.status ?? 1);
