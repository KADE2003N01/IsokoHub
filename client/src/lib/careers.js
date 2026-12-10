// Shared labels for the public careers pages and the header notice.
import { API_BASE_URL } from "./urls.js";

export const VACANCY_STATES = {
  OPEN: { label: "Open", heading: "Open now", cls: "bg-[#159B83]/12 text-[#0f7a67] ring-1 ring-[#159B83]/30" },
  UPCOMING: { label: "Opening soon", heading: "Opening soon", cls: "bg-[#F4A340]/15 text-[#8a5a12] ring-1 ring-[#F4A340]/40" },
  CLOSED: { label: "Closed", heading: "Recently closed", cls: "bg-paper-2 text-ink-2 ring-1 ring-line" },
  ARCHIVED: { label: "No longer available", heading: "Archived", cls: "bg-paper-2 text-ink-2 ring-1 ring-line" },
};

export const employmentType = (t) => ({ EMPLOYEE: "Employee", CONTRACTOR: "Contractor", VOLUNTEER: "Volunteer" })[t] || t;

/** Public document download link (served only while the vacancy and document are public). */
export const attachmentUrl = (vacancyId, attachmentId, invite) =>
  `${API_BASE_URL}/careers/vacancies/${vacancyId}/attachments/${attachmentId}${invite ? `?invite=${encodeURIComponent(invite)}` : ""}`;

export function fileSize(bytes) {
  if (!bytes) return "";
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
