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
const FILE_SIGNATURES = [
  { mime: "application/pdf", matches: (b) => b.subarray(0, 5).toString("ascii") === "%PDF-" },
  { mime: "image/jpeg", matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/png", matches: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
];

export const privateUpload = multer({
  storage: multer.diskStorage({
    destination: PRIVATE_DIR,
    filename: (req, file, cb) => cb(null, `${crypto.randomBytes(16).toString("hex")}${DOCUMENT_TYPES[file.mimetype]}`),
  }),
  limits: { fileSize: DOCUMENT_MAX_BYTES, files: 11 },
  fileFilter: (req, file, cb) => {
    if (!DOCUMENT_TYPES[file.mimetype]) return cb(new AppError("Only PDF, JPG or PNG files (up to 5 MB) are allowed.", 400, "VALIDATION"));
    cb(null, true);
  },
});

/** Reject declared MIME types that do not match the file's actual signature. */
export async function validatePrivateFiles(files) {
  for (const file of files) {
    const handle = await fs.promises.open(file.path, "r");
    const header = Buffer.alloc(8);
    try {
      await handle.read(header, 0, header.length, 0);
    } finally {
      await handle.close();
    }
    const actual = FILE_SIGNATURES.find((type) => type.matches(header))?.mime;
    if (!actual || actual !== file.mimetype) {
      throw new AppError("The file content must match its PDF, JPG or PNG file type.", 400, "VALIDATION");
    }
  }
}

/** Absolute path of a stored document (name validated: no path tricks). */
export function privatePath(storedName) {
  if (!/^[a-f0-9]{32}\.(pdf|jpg|png)$/.test(storedName)) throw new AppError("File not found.", 404, "NOT_FOUND");
  return path.join(PRIVATE_DIR, storedName);
}
