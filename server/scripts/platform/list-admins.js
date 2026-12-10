/**
 * npm run owner:list [-- --show-private] [-- --layout cards]
 *
 * Read-only: the platform owner and every administrator, clearly marked, with their status,
 * permissions and security state. Since the terminal-visibility update this is the Operations
 * CLI command `ops owner:list` (read-only connection, masking, audited --show-private).
 */
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, [path.join(here, "../ops/index.js"), "owner:list", ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 1);
