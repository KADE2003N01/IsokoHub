import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { imageKitConfigured, uploadImageKitFile, deleteImageKitFile, storeImage } from "../../src/services/imageKit.js";
import { validateImageFiles, validateMediaFiles } from "../../src/middleware/upload.js";

const KEYS = ["IMAGEKIT_PUBLIC_KEY", "IMAGEKIT_PRIVATE_KEY", "IMAGEKIT_URL_ENDPOINT"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
const savedNodeEnv = process.env.NODE_ENV;
const originalFetch = globalThis.fetch;
function setConfig(values = {}) {
  for (const key of KEYS) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
}
const complete = { IMAGEKIT_PUBLIC_KEY: "public_test", IMAGEKIT_PRIVATE_KEY: "private_test", IMAGEKIT_URL_ENDPOINT: "https://ik.imagekit.io/test" };
async function sampleFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "isokohub-imagekit-"));
  const filePath = path.join(dir, "photo.png");
  await fs.writeFile(filePath, Buffer.from("test image"));
  return { path: filePath, originalname: "photo.png", filename: "local-photo.png", mimetype: "image/png", cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

test("ImageKit configuration, upload, and delete use server credentials and keep IDs", async (t) => {
  t.after(() => { setConfig(saved); process.env.NODE_ENV = savedNodeEnv; globalThis.fetch = originalFetch; });
  setConfig({});
  assert.equal(imageKitConfigured(), false);
  await assert.rejects(() => uploadImageKitFile({}, "profiles"), { code: "IMAGEKIT_NOT_CONFIGURED" });
  setConfig({ ...complete, IMAGEKIT_URL_ENDPOINT: "http://not-secure.example" });
  await assert.rejects(() => uploadImageKitFile({}, "profiles"), { code: "IMAGEKIT_INVALID_CONFIG" });

  setConfig(complete);
  assert.equal(imageKitConfigured(), true);
  const file = await sampleFile();
  t.after(file.cleanup);
  const calls = [];
  let uploadNo = 0;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    if (url.includes("upload.imagekit.io")) {
      const id = `ik-file-${++uploadNo}`;
      return new Response(JSON.stringify({ url: `https://ik.imagekit.io/test/isokohub/profiles/${id}.png`, fileId: id }), { status: 200 });
    }
    return new Response(null, { status: 204 });
  };
  const stored = await uploadImageKitFile(file, "profiles");
  const replacement = await uploadImageKitFile(file, "profiles");
  assert.deepEqual(stored, { url: "https://ik.imagekit.io/test/isokohub/profiles/ik-file-1.png", fileId: "ik-file-1", provider: "IMAGEKIT" });
  assert.equal(replacement.fileId, "ik-file-2");
  assert.equal(calls[0].options.headers.Authorization, `Basic ${Buffer.from("private_test:").toString("base64")}`);
  assert.equal(calls[0].options.body.get("folder"), "/isokohub/profiles");
  await deleteImageKitFile(stored.fileId);
  assert.match(calls[2].url, /\/v1\/files\/ik-file-1$/);
  assert.equal(calls[2].options.method, "DELETE");
});

test("ImageKit upload failures are safe and local development retains local storage", async (t) => {
  t.after(() => { setConfig(saved); process.env.NODE_ENV = savedNodeEnv; globalThis.fetch = originalFetch; });
  setConfig(complete);
  const file = await sampleFile();
  t.after(file.cleanup);
  globalThis.fetch = async () => new Response(JSON.stringify({ message: "provider detail" }), { status: 403 });
  await assert.rejects(() => uploadImageKitFile(file, "reviews"), (err) => err.code === "IMAGEKIT_UPLOAD_FAILED" && !err.message.includes("provider detail"));
  setConfig({});
  process.env.NODE_ENV = "test";
  const local = await storeImage(file, "profiles");
  assert.deepEqual(local, { url: "/uploads/local-photo.png", fileId: null, provider: "LOCAL" });
  process.env.NODE_ENV = "production";
  await assert.rejects(() => storeImage(file, "profiles"), { code: "IMAGEKIT_NOT_CONFIGURED" });
});

test("existing image signature checks and website photo size limits still apply", async (t) => {
  const bad = await sampleFile();
  t.after(bad.cleanup);
  await assert.rejects(() => validateImageFiles([bad]), { code: "VALIDATION" });

  const valid = await sampleFile();
  t.after(valid.cleanup);
  await fs.writeFile(valid.path, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
  valid.mimetype = "image/png";
  valid.size = 4 * 1024 * 1024 + 1;
  await assert.rejects(() => validateMediaFiles([valid]), { code: "VALIDATION" });
});
