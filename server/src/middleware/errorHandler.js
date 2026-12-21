import multer from "multer";
import { AppError } from "../utils/errors.js";
import { syncRefusal } from "../sync/dbRefusals.js";

// A refusal sent while the browser is still uploading (e.g. "two-factor check needed" before a
// 1.5 MB photo has arrived) makes the browser see a dropped connection, not the answer. So read
// and throw away the rest of the body first, up to a cap, then answer.
const DRAIN_CAP = 12 * 1024 * 1024;
export function errorHandler(err, req, res, next) {
  if (req.complete || req.readableEnded || !req.readable) return answer(err, req, res);
  let seen = 0;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    req.removeListener("data", onData);
    answer(err, req, res);
  };
  const onData = (chunk) => {
    seen += chunk.length;
    if (seen > DRAIN_CAP) finish();
  };
  req.on("data", onData);
  req.once("end", finish);
  req.once("error", finish);
  req.once("close", finish);
  req.resume();
}

function answer(err, req, res) {
  if (res.headersSent) return;
  err = syncRefusal(err) ?? err;
  if (err instanceof AppError) {
    const body = { error: err.message };
    if (err.code) body.code = err.code;
    if (err.extra && typeof err.extra === "object") Object.assign(body, err.extra, { error: err.message, code: err.code });
    return res.status(err.statusCode).json(body);
  }
  // Demo status couldn't be confirmed (utils/demoDirectory.js): refuse, never guess.
  if (err?.code === "DEMO_STATUS_UNAVAILABLE") {
    return res.status(503).json({ error: "This can't be done right now. Please try again in a moment.", code: "DEMO_STATUS_UNAVAILABLE" });
  }
  if (err instanceof multer.MulterError) {
    const msg = err.code === "LIMIT_FILE_SIZE" ? (req.isMediaUpload ? "Videos must be under 50 MB" : "Images must be under 4 MB") : err.code === "LIMIT_FILE_COUNT" ? "Up to 4 photos per review" : err.message;
    return res.status(400).json({ error: msg });
  }
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Malformed JSON body" });
  }

  // Never the whole error: Prisma and driver errors can carry query values (emails, hashes,
  // tokens) and connection details. Name, code, a short message and the stack frames only.
  console.error(`500 ${req.method} ${req.originalUrl?.split("?")[0]}: ${safeSummary(err)}`);
  res.status(500).json({ error: "Internal server error" });
}

function safeSummary(err) {
  const name = err?.name || "Error";
  const code = err?.code ? ` [${err.code}]` : "";
  // Prisma messages quote the failing query's arguments; keep only their first line, cut short.
  const message = String(err?.message || "").split("\n").find((l) => l.trim()) || "";
  const redacted = message
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
    .replace(/postgres(ql)?:\/\/\S+/gi, "[database-url]")
    .slice(0, 200);
  const frames = String(err?.stack || "").split("\n").filter((l) => l.trim().startsWith("at ")).slice(0, 5).join("\n");
  return `${name}${code}: ${redacted}${frames ? `\n${frames}` : ""}`;
}
