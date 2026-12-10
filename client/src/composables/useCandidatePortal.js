// Shared state and vocabulary for the Candidate Portal (/candidate/*).
// Used by CandidateLayout (badges) and the portal pages. Everything here comes from the
// candidate's own API (/careers/me/*); nothing is invented on the client.
import { ref, computed } from "vue";
import api, { errMsg } from "./useApi.js";

/** Candidate-facing names of the real ApplicationStatus values (server: prisma enum ApplicationStatus). */
export const STATUS = {
  SUBMITTED: "Received",
  SHORTLISTED: "Shortlisted",
  INFO_REQUESTED: "Information requested",
  INTERVIEW: "Interview",
  ASSESSMENT: "Assessment",
  APPROVED: "Under final review",
  OFFERED: "Offer received",
  ACCEPTED: "Offer accepted",
  ONBOARDING: "Onboarding",
  APPOINTED: "Appointed",
  REJECTED: "Not selected",
  WITHDRAWN: "Withdrawn",
  DECLINED: "Offer declined",
};

/** Badge colours per status. */
export const STATUS_TONE = {
  SUBMITTED: "bg-[#193B50]/10 text-[#193B50] dark:bg-white/10 dark:text-white",
  SHORTLISTED: "bg-[#159B83]/12 text-[#0f7a67]",
  INFO_REQUESTED: "bg-[#F4A340]/20 text-[#8a5410]",
  INTERVIEW: "bg-[#159B83]/12 text-[#0f7a67]",
  ASSESSMENT: "bg-[#159B83]/12 text-[#0f7a67]",
  APPROVED: "bg-[#159B83]/12 text-[#0f7a67]",
  OFFERED: "bg-[#F4A340]/20 text-[#8a5410]",
  ACCEPTED: "bg-[#159B83] text-white",
  ONBOARDING: "bg-[#159B83] text-white",
  APPOINTED: "bg-[#159B83] text-white",
  REJECTED: "bg-paper-2 text-ink-2",
  WITHDRAWN: "bg-paper-2 text-ink-2",
  DECLINED: "bg-paper-2 text-ink-2",
};

/** Dashboard boxes: every status belongs to exactly one group. */
export const GROUPS = [
  { key: "submitted", label: "Submitted", hint: "Received, waiting for review", statuses: ["SUBMITTED"] },
  { key: "review", label: "In review", hint: "Shortlisted, information or final review", statuses: ["SHORTLISTED", "INFO_REQUESTED", "APPROVED"] },
  { key: "interview", label: "Interview & assessment", hint: "Scheduled or in progress", statuses: ["INTERVIEW", "ASSESSMENT"] },
  { key: "offer", label: "Offers", hint: "Offered, accepted or onboarding", statuses: ["OFFERED", "ACCEPTED", "ONBOARDING"] },
  { key: "appointed", label: "Appointed", hint: "You joined the team", statuses: ["APPOINTED"] },
  { key: "closed", label: "Closed", hint: "Not selected, withdrawn or declined", statuses: ["REJECTED", "WITHDRAWN", "DECLINED"] },
];

/**
 * The progress tracker: the real recruitment stages in order. A closed application
 * (not selected / withdrawn / declined) shows how far it got, from its own timeline.
 */
export const STAGES = [
  { label: "Submitted", statuses: ["SUBMITTED"] },
  { label: "Under review", statuses: ["SHORTLISTED", "INFO_REQUESTED"] },
  { label: "Interview & assessment", statuses: ["INTERVIEW", "ASSESSMENT"] },
  { label: "Final review", statuses: ["APPROVED"] },
  { label: "Offer", statuses: ["OFFERED", "ACCEPTED", "DECLINED"] },
  { label: "Onboarding", statuses: ["ONBOARDING"] },
  { label: "Appointed", statuses: ["APPOINTED"] },
];
export const CLOSED = ["REJECTED", "WITHDRAWN", "DECLINED"];
export const stageOf = (status) => STAGES.findIndex((s) => s.statuses.includes(status));

/** The furthest stage an application reached: its status, or (when closed) its timeline's statuses. */
export function reachedStage(application) {
  const own = stageOf(application.status);
  if (!CLOSED.includes(application.status) || application.status === "DECLINED") return Math.max(own, 0);
  const seen = (application.events || []).map((e) => stageOf(e.to_status)).filter((i) => i >= 0);
  return seen.length ? Math.max(...seen) : 0;
}

// ── Shared, per-session state ──
const applications = ref(null);
const loadError = ref("");
let inflight = null;

/** My applications (list). Pages call this on mount; concurrent calls share one request. */
export function loadApplications() {
  if (inflight) return inflight;
  inflight = api
    .get("/careers/me/applications")
    .then(({ data }) => {
      applications.value = data.applications;
      loadError.value = "";
    })
    .catch((e) => {
      loadError.value = errMsg(e);
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function useCandidatePortal() {
  const unread = computed(() => (applications.value || []).reduce((n, a) => n + (a.unread || 0), 0));
  const needsAction = computed(() => (applications.value || []).reduce((n, a) => n + (a.attention?.openRequests || 0) + (a.attention?.offers || 0), 0));
  return { applications, loadError, loadApplications, unread, needsAction };
}

/** Clears the cached list (on sign-out, so another account never sees it). */
export function resetCandidatePortal() {
  applications.value = null;
  loadError.value = "";
}
