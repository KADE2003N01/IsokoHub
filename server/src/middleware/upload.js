import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { AppError } from "../utils/errors.js";

// ISOKOHUB_UPLOAD_DIR relocates public uploads (used by the isolated sync tests so they never
// write into the real uploads folder). Unset everywhere else.
export const UPLOAD_DIR = process.env.ISOKOHUB_UPLOAD_DIR
  ? path.resolve(process.env.ISOKOHUB_UPLOAD_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../uploads");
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
  // Storage quota (only when the Owner has set one for public uploads; see operations/storage.js).
  if (list.length) {
    const { assertCapacity } = await import("../operations/storage.js");
    try {
      await assertCapacity("PUBLIC_UPLOADS", list.reduce((a, f) => a + (f.size || 0), 0));
    } catch (err) {
      await Promise.all(list.map((f) => fs.promises.unlink(f.path).catch(() => {})));
      throw err;
    }
  }
}

// ── Website media (Admin Portal → Website → Page content) ──────────────────────────────
// Photos up to 4 MB and videos (MP4 / WebM) up to 50 MB, in the same uploads folder. Used only
// by the website routes; every other upload keeps the 4 MB image-only `upload` above.
const MEDIA_TYPES = { ...ALLOWED, "video/mp4": ".mp4", "video/webm": ".webm" };
export const MEDIA_IMAGE_MAX = 4 * 1024 * 1024;
export const MEDIA_VIDEO_MAX = 50 * 1024 * 1024;

export const mediaUpload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${MEDIA_TYPES[file.mimetype]}`),
  }),
  limits: { fileSize: MEDIA_VIDEO_MAX, files: 2, fields: 10 },
  fileFilter: (req, file, cb) => {
    req.isMediaUpload = true;
    if (!MEDIA_TYPES[file.mimetype]) return cb(new AppError("Only JPG, PNG or WebP photos, or MP4 or WebM videos, are allowed.", 400, "VALIDATION"));
    cb(null, true);
  },
});

const VIDEO_SIGNATURES = [
  { mime: "video/mp4", matches: (b) => b.subarray(4, 8).toString("ascii") === "ftyp" },
  { mime: "video/webm", matches: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
];

/**
 * Checks website media: real bytes match the declared type, photos ≤ 4 MB. Deletes every file of
 * the request when one is refused.
 */
export async function validateMediaFiles(files) {
  const list = (files || []).filter(Boolean);
  const refuse = async (msg) => {
    await Promise.all(list.map((f) => fs.promises.unlink(f.path).catch(() => {})));
    throw new AppError(msg, 400, "VALIDATION");
  };
  for (const file of list) {
    const handle = await fs.promises.open(file.path, "r");
    const header = Buffer.alloc(12);
    try {
      await handle.read(header, 0, header.length, 0);
    } finally {
      await handle.close();
    }
    const actual = [...IMAGE_SIGNATURES, ...VIDEO_SIGNATURES].find((t) => t.matches(header))?.mime;
    if (actual !== file.mimetype) await refuse("The file must really be a JPG, PNG or WebP photo, or an MP4 or WebM video.");
    if (file.mimetype.startsWith("image/") && file.size > MEDIA_IMAGE_MAX) await refuse("Photos must be under 4 MB.");
  }
}
