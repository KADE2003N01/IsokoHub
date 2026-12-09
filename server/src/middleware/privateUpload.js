// Uploads that must NOT be public (candidate documents). Stored outside the public /uploads
// folder, under random names; served only through routes that check who is asking.
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { AppError } from "../utils/errors.js";

export const PRIVATE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../storage/private");
fs.mkdirSync(PRIVATE_DIR, { recursive: true });

export const DOCUMENT_TYPES = { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png" };
export const DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;

export const privateUpload = multer({
  storage: multer.diskStorage({
    destination: PRIVATE_DIR,
    filename: (req, file, cb) => cb(null, `${crypto.randomBytes(16).toString("hex")}${DOCUMENT_TYPES[file.mimetype]}`),
  }),
  limits: { fileSize: DOCUMENT_MAX_BYTES, files: 3 },
  fileFilter: (req, file, cb) => {
    if (!DOCUMENT_TYPES[file.mimetype]) return cb(new AppError("Only PDF, JPG or PNG files (up to 5 MB) are allowed.", 400, "VALIDATION"));
    cb(null, true);
  },
});

/** Absolute path of a stored document (name validated: no path tricks). */
export function privatePath(storedName) {
  if (!/^[a-f0-9]{32}\.(pdf|jpg|png)$/.test(storedName)) throw new AppError("File not found.", 404, "NOT_FOUND");
  return path.join(PRIVATE_DIR, storedName);
}
