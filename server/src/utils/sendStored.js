// Streams a privately stored upload (storage/private) after the caller has checked access.
//
//  * Missing file -> 404 FILE_MISSING (not a 500). Uploads live on the disk of the server that
//    received them, so a file uploaded on another server (or lost in a redeploy) isn't here.
//  * ?view=1 asks for inline display (the browser's own PDF/image viewer in a new tab). Only PDF,
//    JPEG and PNG are ever shown inline (their type was checked by file signature at upload);
//    anything else is still sent as a download. nosniff stops the browser guessing other types.
import fs from "node:fs";
import { AppError } from "./errors.js";

const VIEWABLE = new Set(["application/pdf", "image/jpeg", "image/png"]);

export async function sendStored(req, res, d, { cache = "no-store" } = {}) {
  try {
    await fs.promises.access(d.file, fs.constants.R_OK);
  } catch {
    throw new AppError("This file is no longer stored on the server. Ask for it to be uploaded again.", 404, "FILE_MISSING");
  }
  const inline = req.query.view === "1" && VIEWABLE.has(d.mime);
  const safe = String(d.name || "document").replace(/[^\w.\- ]/g, "_");
  res.set("Cache-Control", cache);
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${safe}"`);
  await new Promise((resolve, reject) => res.type(d.mime).sendFile(d.file, (err) => (err ? reject(err) : resolve())));
}
