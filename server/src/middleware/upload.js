import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { AppError } from "../utils/errors.js";

export const UPLOAD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../uploads");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ALLOWED[file.mimetype]}`);
  },
});

export const upload = multer({
  storage,
  limits: { fileSize: 4 * 1024 * 1024, files: 4 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED[file.mimetype]) return cb(new AppError("Only JPG, PNG or WebP images are allowed", 400));
    cb(null, true);
  },
});

export const fileUrl = (file) => `/uploads/${file.filename}`;

const IMAGE_SIGNATURES = [
  { mime: "image/jpeg", matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/png", matches: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: "image/webp", matches: (b) => b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP" },
];

/**
 * Checks each uploaded image's actual bytes match its declared type (a renamed file is refused)
 * and deletes every file of the request when one doesn't. Use after `upload` on new routes.
 */
export async function validateImageFiles(files) {
  const list = (files || []).filter(Boolean);
  for (const file of list) {
    const handle = await fs.promises.open(file.path, "r");
    const header = Buffer.alloc(12);
    try {
      await handle.read(header, 0, header.length, 0);
    } finally {
      await handle.close();
    }
    const actual = IMAGE_SIGNATURES.find((t) => t.matches(header))?.mime;
    if (actual !== file.mimetype) {
      await Promise.all(list.map((f) => fs.promises.unlink(f.path).catch(() => {})));
      throw new AppError("The file must really be a JPG, PNG or WebP image.", 400, "VALIDATION");
    }
  }
}
