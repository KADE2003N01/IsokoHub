import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let selected = "";
try { selected = fs.readFileSync(path.join(serverDir, ".db-target"), "utf8").trim(); } catch { /* online remains the default */ }
const childArgs = selected === "offline"
  ? ["scripts/offline.js", "dev"]
  : ["--watch", "--watch-path=src", "src/index.js"];
const child = spawn(process.execPath, childArgs, { cwd: serverDir, env: process.env, stdio: "inherit", windowsHide: true });
child.on("error", (error) => { console.error(`Could not start selected backend: ${error.message}`); process.exitCode = 1; });
child.on("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
