// Turns the offline database guards (migration t_offline_capture) into clear 409 answers.
// The database is the enforcement point; this only explains its refusal. Used by the API error
// handler and the terminal, so both say the same thing.
import { AppError } from "../utils/errors.js";

const REFUSALS = [
  ["ISOKOHUB_MIRROR_READ_ONLY", "This record comes from Production and is read-only in the offline workspace. Change it on Production; it arrives with the next synchronization. Nothing was changed.", "OFFLINE_MIRROR_READ_ONLY"],
  ["ISOKOHUB_SUBMITTED_VENDOR_DELETE", "This business was submitted to Production and cannot be deleted. Suspend it instead. Nothing was changed.", "SUBMITTED_VENDOR_DELETE_REFUSED"],
];

/** An AppError for a guard refusal anywhere in `err` (Prisma wraps the database message), else null. */
export function syncRefusal(err) {
  const text = [err?.message, err?.meta?.message, err?.meta?.db_error, err?.cause?.message].filter(Boolean).join(" ");
  for (const [marker, message, code] of REFUSALS) if (text.includes(marker)) return new AppError(message, 409, code);
  return null;
}
