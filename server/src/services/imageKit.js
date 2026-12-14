import fs from "node:fs/promises";
import { AppError } from "../utils/errors.js";
import { isOfflineEnv } from "../config/offlineProviders.js";

const ENV_KEYS = ["IMAGEKIT_PUBLIC_KEY", "IMAGEKIT_PRIVATE_KEY", "IMAGEKIT_URL_ENDPOINT"];
/** Offline mode (D-2) never uses ImageKit, even if its keys are present. */
export function imageKitConfigured(env = process.env) {
  if (isOfflineEnv(env)) return false;
  return ENV_KEYS.every((key) => typeof env[key] === "string" && env[key].trim());
}

const OFFLINE_DISABLED = () => new AppError("External image storage is disabled in offline mode; images are stored locally.", 503, "IMAGEKIT_DISABLED_OFFLINE");

function config() {
  if (isOfflineEnv()) throw OFFLINE_DISABLED();
  const missing = ENV_KEYS.filter((key) => !process.env[key]?.trim());
  if (missing.length) throw new AppError(`Image storage is not configured. Set ${missing.join(", ")} on the API server.`, 503, "IMAGEKIT_NOT_CONFIGURED");
  try {
    const endpoint = new URL(process.env.IMAGEKIT_URL_ENDPOINT);
    if (endpoint.protocol !== "https:") throw new Error("invalid protocol");
  } catch {
    throw new AppError("Image storage configuration is invalid. Check IMAGEKIT_URL_ENDPOINT on the API server.", 503, "IMAGEKIT_INVALID_CONFIG");
  }
  return { privateKey: process.env.IMAGEKIT_PRIVATE_KEY, endpoint: process.env.IMAGEKIT_URL_ENDPOINT.replace(/\/$/, "") };
}

const authHeader = (key) => `Basic ${Buffer.from(`${key}:`).toString("base64")}`;

/** Upload through the authenticated API server. Browser clients never receive ImageKit credentials. */
export async function uploadImageKitFile(file, folder) {
  const { privateKey, endpoint } = config();
  if (!file?.path || !file?.originalname) throw new AppError("The uploaded image is missing.", 400, "VALIDATION");
  const form = new FormData();
  form.append("file", new Blob([await fs.readFile(file.path)], { type: file.mimetype }), file.originalname);
  form.append("fileName", file.originalname);
  form.append("folder", `/isokohub/${String(folder).replace(/^\/+|\/+$/g, "")}`);
  form.append("useUniqueFileName", "true");
  let response;
  try {
    response = await fetch("https://upload.imagekit.io/api/v1/files/upload", { method: "POST", headers: { Authorization: authHeader(privateKey) }, body: form });
  } catch {
    throw new AppError("Image storage is temporarily unavailable. Please try again.", 502, "IMAGEKIT_UNAVAILABLE");
  }
  const payload = await response.json().catch(() => null);
  let url = null;
  try {
    const parsed = new URL(payload?.url);
    if (parsed.protocol === "https:" && parsed.hostname === new URL(endpoint).hostname) url = parsed.href;
  } catch {}
  if (!response.ok || !url || !payload?.fileId) {
    throw new AppError("The image could not be stored. Please try again.", 502, "IMAGEKIT_UPLOAD_FAILED");
  }
  return { url, fileId: payload.fileId, provider: "IMAGEKIT" };
}

/**
 * Local development remains usable without credentials; production refuses ephemeral storage.
 * Offline mode always stores locally (same /uploads path, same validation done by the caller).
 */
export async function storeImage(file, folder) {
  if (isOfflineEnv()) {
    if (process.env.NODE_ENV === "production") {
      await fs.unlink(file.path).catch(() => {});
      throw new AppError("Offline mode cannot run with NODE_ENV=production.", 503, "OFFLINE_PRODUCTION_CONFLICT");
    }
    return { url: `/uploads/${file.filename}`, fileId: null, provider: "LOCAL" };
  }
  if (imageKitConfigured()) {
    try {
      const stored = await uploadImageKitFile(file, folder);
      await fs.unlink(file.path).catch(() => {});
      return stored;
    } catch (error) {
      await fs.unlink(file.path).catch(() => {});
      throw error;
    }
  }
  if (process.env.NODE_ENV === "production") {
    try { config(); } catch (error) {
      await fs.unlink(file.path).catch(() => {});
      throw error; // safe error names missing keys only, never their values
    }
  }
  return { url: `/uploads/${file.filename}`, fileId: null, provider: "LOCAL" };
}

/** Delete only when a file ID stored on the owning record is supplied by server code. */
export async function deleteImageKitFile(fileId) {
  if (!fileId) return;
  if (isOfflineEnv()) {
    // Offline never contacts ImageKit. The remote copy stays; say so instead of pretending.
    console.warn("[storage: offline] An ImageKit file was NOT deleted: external storage is disabled in offline mode.");
    return { deleted: false, reason: "OFFLINE" };
  }
  const { privateKey } = config();
  let response;
  try {
    response = await fetch(`https://api.imagekit.io/v1/files/${encodeURIComponent(fileId)}`, { method: "DELETE", headers: { Authorization: authHeader(privateKey) } });
  } catch {
    throw new AppError("Image storage is temporarily unavailable. Please try again.", 502, "IMAGEKIT_UNAVAILABLE");
  }
  if (!response.ok && response.status !== 404) throw new AppError("The image could not be deleted from storage.", 502, "IMAGEKIT_DELETE_FAILED");
}

export const imageKitEnvKeys = ENV_KEYS;
