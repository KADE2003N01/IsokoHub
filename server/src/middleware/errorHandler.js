import multer from "multer";
import { AppError } from "../utils/errors.js";

export function errorHandler(err, req, res, next) {
  if (err instanceof AppError) {
    const body = { error: err.message };
    if (err.code) body.code = err.code;
    return res.status(err.statusCode).json(body);
  }
  if (err instanceof multer.MulterError) {
    const msg = err.code === "LIMIT_FILE_SIZE" ? "Images must be under 4 MB" : err.code === "LIMIT_FILE_COUNT" ? "Up to 4 photos per review" : err.message;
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
