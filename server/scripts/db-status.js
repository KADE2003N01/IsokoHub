import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let selected = "";
try { selected = fs.readFileSync(path.join(serverDir, ".db-target"), "utf8").trim(); } catch { /* online legacy default */ }
const args = selected === "offline"
  ? ["scripts/offline.js", "db:status"]
  : ["node_modules/prisma/build/index.js", "migrate", "status"];
const child = spawn(process.execPath, args, { cwd: serverDir, env: process.env, stdio: "inherit", windowsHide: true });
child.on("error", (error) => { console.error(`Could not inspect selected database: ${error.message}`); process.exitCode = 1; });
child.on("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
