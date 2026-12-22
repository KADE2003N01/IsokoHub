<script setup>
import OnOffSwitch from "../../../components/ui/OnOffSwitch.vue";
import HistorySection from "../../../components/platform/HistorySection.vue";
// Recruitment. Vacancies (owner creates, publishes, closes, invites) and applications.
// Recruitment assistants can shortlist, request information, schedule interviews and record
// checks; the Owner alone can read private assessment notes and make final decisions.
// Candidate documents are private and download only through this authorised view.
import { ref, onMounted, onBeforeUnmount, watch, computed } from "vue";
import { useRoute } from "vue-router";
import platformApi from "../../../lib/platformApi.js";
import { runAction, withStepUp, platformError } from "../../../lib/platformActions.js";
import { EMPLOYMENT_TYPES } from "../../../lib/platformPermissions.js";
import { usePlatformList } from "../../../composables/usePlatformList.js";
import { usePlatformStore } from "../../../stores/platform.js";
import { HINT, isSelf, guard } from "../../../lib/rowGuard.js";
import { useToast } from "../../../composables/useToast.js";
import { when, stamp, appRef } from "../../../lib/format.js";
import PageHeader from "../../../components/platform/PageHeader.vue";
import DataTable from "../../../components/platform/DataTable.vue";
import PersonCell from "../../../components/platform/PersonCell.vue";
import { usePresence } from "../../../composables/usePresence.js";
import SearchInput from "../../../components/platform/SearchInput.vue";
import Badge from "../../../components/platform/Badge.vue";
import RowActions from "../../../components/platform/RowActions.vue";
import LoadState from "../../../components/platform/LoadState.vue";
import Drawer from "../../../components/platform/Drawer.vue";
import Facts from "../../../components/platform/Facts.vue";
import Tabs from "../../../components/platform/Tabs.vue";
import { readStoredFile, downloadStoredFile } from "../../../composables/useStoredFile.js";
import { deleteAccount } from "../../../lib/deleteAccount.js";

const platform = usePlatformStore();
const toast = useToast();
const isOwner = computed(() => platform.isOwner);
const canManageCandidateAccount = computed(() => platform.isOwner || platform.can("candidates.suspend"));
// Why an applicant's account can't be acted on ("" when it can).
const applicantBlock = (x) => (isSelf(platform, x.candidate.user.id) ? HINT.self : x.candidate.user.suspended_reason === "Account deleted" ? HINT.deleted : "");
const applicantGuard = (x, owner) => guard(platform, applicantBlock(x) || (owner ? "" : canManageCandidateAccount.value ? "" : HINT.perm), owner ? "owner" : null);
const canAssist = computed(() => platform.can("recruitment.assist"));
const view = ref("applications");
const status = ref("active");
// Applications list: search (server-side, whole dataset) + status and vacancy filters. Each change
// goes back to page 1; the full-window view (DataTable) is the same component, so it keeps them.
const q = ref("");
const vacancyId = ref("");
const apps = usePlatformList("/recruitment/applications", () => ({ status: status.value, q: q.value.trim(), vacancyId: vacancyId.value }));
const live = usePresence(() => apps.items, (x) => x.candidate.user?.id, (x) => x.presence);
const appsEmptyText = computed(() =>
  q.value.trim() ? `No applications match “${q.value.trim()}”${status.value || vacancyId.value ? " with these filters" : ""}.` : status.value || vacancyId.value ? "No applications match these filters." : "No applications yet.",
);
const vacancies = ref([]);
const vacError = ref("");
async function loadVacancies() {
  vacError.value = "";
  try {
    vacancies.value = (await platformApi.get("/recruitment/vacancies")).data.vacancies;
  } catch (e) {
    vacError.value = platformError(e);
  }
}
let searchTimer;
watch(q, () => (clearTimeout(searchTimer), (searchTimer = setTimeout(() => apps.load(1), 300))));
watch([status, vacancyId], () => apps.load(1));
onBeforeUnmount(() => clearTimeout(searchTimer));
// ?application=<id> opens that application (e.g. from People → Candidates).
const routeNow = useRoute();
onMounted(() => {
  apps.load(1);
  loadVacancies();
  if (Number(routeNow.query.application) > 0) show(Number(routeNow.query.application));
});

const respOptions = ref([]);
async function loadResp() {
  if (respOptions.value.length || !isOwner.value) return;
  const r = (await platformApi.get("/admins/responsibilities")).data.responsibilities;
  respOptions.value = r.map((x) => ({ value: x.key, label: x.name }));
}

// <input type="datetime-local"> works in local time; the server stores an exact instant.
function localInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
const vacancyFields = (v = {}) => [
  { key: "title", label: "Title", required: true, value: v.title || "" },
  { key: "summary", label: "Summary (shown in the list)", required: true, value: v.summary || "" },
  { key: "description", label: "Description", type: "textarea", required: true, value: v.description || "" },
  { key: "requirements", label: "Requirements", type: "textarea", value: v.requirements || "" },
  { key: "department", label: "Department", value: v.department || "" },
  { key: "responsibilities", label: "Responsibilities", type: "textarea", value: v.responsibilities || "" },
  { key: "preferredQualifications", label: "Preferred qualifications", type: "textarea", value: v.preferred_qualifications || "" },
  { key: "experienceRequirements", label: "Relevant experience", type: "textarea", value: v.experience_requirements || "" },
  { key: "skills", label: "Relevant skills (one per line or comma-separated)", type: "textarea", value: (v.skills || []).join("\n") },
  { key: "requiredDocuments", label: "Additional required documents (one per line; CV is always required)", type: "textarea", value: (v.required_documents || []).join("\n") },
  { key: "allowImmediateAvailability", label: "Allow candidates to mark themselves available immediately", type: "switch", value: v.allow_immediate_availability === true },
  { key: "employmentType", label: "Employment type", type: "select", options: EMPLOYMENT_TYPES, required: true, value: v.employment_type || "" },
  { key: "location", label: "Location", value: v.location || "" },
  { key: "visibility", label: "Visibility", type: "select", options: [{ value: "PUBLIC", label: "Public (Careers page)" }, { value: "INVITE_ONLY", label: "Invite only" }], value: v.visibility || "PUBLIC" },
  { key: "applicationsOpenAt", label: "Applications open from (optional; before this the vacancy shows as “opening soon”)", type: "datetime-local", value: localInput(v.applications_open_at) },
  { key: "deadline", label: "Application deadline", type: "date", value: v.deadline ? v.deadline.slice(0, 10) : "" },
  { key: "responsibilityKeys", label: "Responsibilities the role would get", type: "multi", options: respOptions.value, value: v.responsibility_keys || [] },
];
async function editVacancy(v = null) {
  await loadResp();
  const normalize = (vals) => ({
    ...vals,
    skills: String(vals.skills || "").split(/[\n,]/).map((x) => x.trim()).filter(Boolean),
    requiredDocuments: String(vals.requiredDocuments || "").split(/[\n,]/).map((x) => x.trim()).filter(Boolean),
    applicationsOpenAt: vals.applicationsOpenAt ? new Date(vals.applicationsOpenAt).toISOString() : null,
  });
  const res = await runAction({
    title: v ? "Edit vacancy" : "New vacancy",
    body: v ? "" : "Saved as a draft. Publish it when it's ready.",
    reason: false,
    confirmLabel: v ? "Save" : "Create draft",
    fields: vacancyFields(v || {}),
    request: (vals) => (v ? platformApi.patch(`/recruitment/vacancies/${v.id}`, normalize(vals)) : platformApi.post("/recruitment/vacancies", normalize(vals))),
  });
  if (res) {
    toast.success("Vacancy saved.");
    loadVacancies();
  }
}
async function vacancyAction(v, kind) {
  const specs = {
    publish: { title: `Publish “${v.title}”`, body: v.visibility === "PUBLIC" ? "It appears on the public Careers page." : "Only invited candidates can see it.", confirmLabel: "Publish", path: "publish" },
    close: { title: `Close “${v.title}”`, body: "No new applications. Existing ones stay.", confirmLabel: "Close", danger: true, path: "close" },
    archive: { title: `Archive “${v.title}”`, body: "It leaves the Careers page and old links show it as no longer available. Applications and their documents are kept. You can unarchive it later.", confirmLabel: "Archive", danger: true, path: "archive", reason: "optional" },
    unarchive: { title: `Unarchive “${v.title}”`, body: "It returns to your list with its previous status. A closed vacancy stays closed.", confirmLabel: "Unarchive", path: "unarchive", reason: "optional" },
    announce: { title: `Announce “${v.title}” again`, body: "Use this after a meaningful update. The job notice appears again at the top of the site, including for people who dismissed the earlier one. The vacancy itself doesn't change.", confirmLabel: "Announce", path: "announce", reason: "optional" },
    invite: { title: `Invite a candidate to “${v.title}”`, body: "They get a personal link by email (valid 14 days). Applying gives no access to IsokoHub systems.", confirmLabel: "Send invitation", path: "invitations", fields: [{ key: "email", label: "Candidate's email", type: "email", required: true }] },
    delete: { title: `Permanently delete “${v.title}” and its applications?`, body: `This permanently deletes the vacancy, every linked application, candidate-uploaded document, interview, offer and application event, plus vacancy documents and invitations. Candidate accounts themselves are not deleted. This cannot be undone.`, confirmLabel: "Delete vacancy and applications", danger: true, path: "delete", reason: true },
  };
  const s = specs[kind];
  const res = await runAction({ reason: false, ...s, request: (vals) => platformApi.post(`/recruitment/vacancies/${v.id}/${s.path}`, vals) });
  if (res) {
    toast.success(res.message || "Done.");
    loadVacancies();
  }
}

async function candidateAccountAction(kind, x) {
  const u = x.candidate.user;
  const suspended = kind === "suspend";
  const res = await runAction({
    title: `${suspended ? "Suspend" : "Reinstate"} ${u.name}'s account`,
    body: `${suspended ? "They will lose sign-in access and their sessions will end." : "They will be able to sign in again."}${["CUSTOMER", "VENDOR"].includes(u.role) ? ` This is also their ${u.role.toLowerCase()} account, so the change applies across both areas.` : ""}`,
    danger: suspended,
    confirmLabel: suspended ? "Suspend account" : "Reinstate account",
    request: (values) => platformApi.post(`/recruitment/candidates/${u.id}/${suspended ? "suspend" : "reinstate"}`, values),
  });
  if (!res) return;
  toast.success(res.message || "Done.");
  await apps.load();
}

async function deleteApplicantAccount(x) {
  const u = x.candidate.user;
  const res = await deleteAccount({ id: u.id, name: u.name }, { alsoCustomer: u.role === "CUSTOMER" });
  if (!res) return;
  toast.success(res.message || "Deleted.");
  await apps.load();
}
const vacancyState = (v) => {
  if (v.archived_at) return "ARCHIVED";
  if (v.status !== "PUBLISHED") return v.status;
  if (v.deadline && new Date(v.deadline) <= new Date()) return "CLOSED";
  if (v.applications_open_at && new Date(v.applications_open_at) > new Date()) return "UPCOMING";
  return "OPEN";
};
const STATE_LABEL = { ARCHIVED: "Archived", DRAFT: "Draft", CLOSED: "Closed", UPCOMING: "Opening soon", OPEN: "Open" };

// ── Vacancy documents (Owner): files candidates can download from the vacancy page ──
const docs = ref(null); // the vacancy whose documents are open
const docsBusy = ref(false);
const newDoc = ref({ title: "", description: "", isPublic: true, file: null });
const docInput = ref(null);
async function openDocs(v) {
  try {
    docs.value = (await platformApi.get(`/recruitment/vacancies/${v.id}`)).data.vacancy;
    newDoc.value = { title: "", description: "", isPublic: true, file: null };
  } catch (e) {
    toast.error(platformError(e));
  }
}
const DOC_TYPES = ["application/pdf", "image/jpeg", "image/png"];
function pickDoc(e) {
  const f = e.target.files?.[0] || null;
  if (f && !DOC_TYPES.includes(f.type)) {
    e.target.value = "";
    return toast.error("Choose a PDF, JPG or PNG file.");
  }
  if (f && f.size > 5 * 1024 * 1024) {
    e.target.value = "";
    return toast.error("The file must be 5 MB or smaller.");
  }
  newDoc.value.file = f;
  if (f && !newDoc.value.title) newDoc.value.title = f.name.replace(/\.[^.]+$/, "").slice(0, 120);
}
async function docChange(fn, done) {
  docsBusy.value = true;
  try {
    const res = await withStepUp(fn);
    if (res?.data?.vacancy) docs.value = res.data.vacancy;
    if (done) toast.success(done);
    loadVacancies();
    return res;
  } catch (e) {
    if (!e?.cancelled) toast.error(platformError(e));
    return null;
  } finally {
    docsBusy.value = false;
  }
}
async function uploadDoc() {
  const d = newDoc.value;
  if (!d.file) return toast.error("Choose a file.");
  if (d.title.trim().length < 2) return toast.error("Give the document a title.");
  const fd = new FormData();
  fd.append("title", d.title.trim());
  fd.append("description", d.description.trim());
  fd.append("isPublic", String(d.isPublic));
  fd.append("file", d.file);
  const res = await docChange(() => platformApi.post(`/recruitment/vacancies/${docs.value.id}/attachments`, fd), "Document added.");
  if (res) {
    newDoc.value = { title: "", description: "", isPublic: true, file: null };
    if (docInput.value) docInput.value.value = "";
  }
}
const toggleDocPublic = (a) =>
  docChange(() => platformApi.patch(`/recruitment/vacancies/${docs.value.id}/attachments/${a.id}`, { isPublic: !a.is_public }), a.is_public ? "Now private to the recruitment team." : "Candidates can now download it.");
async function editDoc(a) {
  const res = await runAction({
    title: `Edit “${a.title}”`,
    reason: false,
    confirmLabel: "Save",
    fields: [
      { key: "title", label: "Title", required: true, value: a.title },
      { key: "description", label: "Description", type: "textarea", value: a.description || "" },
    ],
    request: (v) => platformApi.patch(`/recruitment/vacancies/${docs.value.id}/attachments/${a.id}`, v),
  });
  if (res?.vacancy) (docs.value = res.vacancy), toast.success("Saved.");
}
async function removeDoc(a, replacing = false) {
  const res = await runAction({
    title: replacing ? `Replace “${a.title}”` : `Remove “${a.title}”`,
    body: replacing
      ? "Upload the new version above first (same title), then remove this one. Removing it hides it from candidates; the record of what was published is kept."
      : "Candidates can no longer download it. The record of what was published is kept in the audit log.",
    danger: true,
    confirmLabel: "Remove document",
    reason: "optional",
    request: (v) => platformApi.post(`/recruitment/vacancies/${docs.value.id}/attachments/${a.id}/remove`, v),
  });
  if (res?.vacancy) (docs.value = res.vacancy), toast.success("Document removed."), loadVacancies();
}
const vacancyDocPath = (a) => `/recruitment/vacancies/${docs.value.id}/attachments/${a.id}`;
async function downloadDoc(a) {
  try {
    await downloadStoredFile(platformApi, vacancyDocPath(a), a.original_name);
  } catch (e) {
    toast.error(e.message || "The document couldn't be downloaded.");
  }
}
async function readDoc(a) {
  try {
    await readStoredFile(platformApi, vacancyDocPath(a));
  } catch (e) {
    toast.error(e.message || "The document couldn't be opened.");
  }
}
function startReplace(a) {
  newDoc.value = { title: a.title, description: a.description || "", isPublic: a.is_public, file: null };
  docInput.value?.click();
  toast.success("Choose the new file, add it, then remove the old version.");
}

// ── Application detail ──
const open = ref(null);
const appointee = ref(null); // the platform account created by "Start appointment" (Owner only)
async function show(id) {
  try {
    open.value = (await platformApi.get(`/recruitment/applications/${id}`)).data.application;
  } catch (e) {
    toast.error(platformError(e));
    return;
  }
  appointee.value = null;
  if (open.value.appointment_decision?.pending) loadResp().catch(() => null); // names for the decided responsibilities
  if (open.value.platform_admin && isOwner.value) {
    try {
      appointee.value = (await platformApi.get(`/admins/${open.value.platform_admin.user_id}`)).data.admin;
    } catch {
      appointee.value = null; // the guide then points to Administrators
    }
  }
}

// ── Hiring steps: where this application is and what to do next ──
const HIRING_STEPS = ["Review", "Interview & approve", "Issue offer", "Candidate answers", "Start appointment", "Onboarding", "Appointed"];
const STEP_OF = { SUBMITTED: 0, SHORTLISTED: 1, INFO_REQUESTED: 1, INTERVIEW: 1, ASSESSMENT: 1, APPROVED: 2, OFFERED: 3, ACCEPTED: 4, ONBOARDING: 5, APPOINTED: 6 };
const CLOSED_NOTE = { REJECTED: "This application was rejected. Nothing more to do.", WITHDRAWN: "The candidate withdrew this application. Nothing more to do.", DECLINED: "The candidate declined the offer. Nothing more to do." };
const stepIndex = computed(() => STEP_OF[a.value?.status] ?? -1);
const openRequest = computed(() => a.value?.requests?.some((r) => !r.responded_at));
const onboardingChecks = computed(() => {
  const o = appointee.value?.onboarding;
  return o ? [["Accepted the invitation and set a password", o.invitationAccepted], ["Set up two-factor sign-in", o.twoFactorEnrolled], ["Saved their recovery codes", o.recoveryCodesAcknowledged]] : [];
});
const nextStep = computed(() => {
  const s = a.value?.status;
  if (!s) return "";
  if (CLOSED_NOTE[s]) return CLOSED_NOTE[s];
  if (s === "SUBMITTED") return "Read the application, then shortlist it or ask the candidate for more information.";
  if (stepIndex.value === 1) {
    if (openRequest.value) return "Waiting for the candidate to answer your information request. Meanwhile you can schedule an interview or record checks.";
    return isOwner.value ? "Schedule an interview or assessment and record your checks. When you're satisfied, approve the candidate." : "Schedule an interview or assessment and record your checks. The Platform Owner approves the candidate.";
  }
  if (s === "APPROVED") return isOwner.value ? "Issue the offer. The candidate is told only when the offer is issued." : "The Platform Owner issues the offer.";
  if (s === "OFFERED") return "Waiting for the candidate to accept or decline in their Candidate Portal. If they accepted in writing elsewhere, record it.";
  if (s === "ACCEPTED" && pendingDecision.value) {
    return isOwner.value
      ? "Appointment decided. Nothing has been created or sent yet: start onboarding to create the separate platform account and send the onboarding link (a work email is optional)."
      : "The Platform Owner has decided on the appointment. Onboarding starts when the Owner confirms it.";
  }
  if (s === "ACCEPTED") return isOwner.value ? "The candidate accepted. Start the appointment: it creates their separate platform account and sends the onboarding link. A work email is optional." : "The candidate accepted. The Platform Owner starts the appointment.";
  if (s === "ONBOARDING") {
    if (appointee.value?.onboarding?.readyForActivation) return "Onboarding is complete. Activate the new administrator to finish the appointment.";
    return "Waiting for the new administrator to finish onboarding from the emailed link. When all three are done, activate them here.";
  }
  if (s === "APPOINTED") return "Appointed. Manage their responsibilities and access in Administrators.";
  return "";
});
async function activateAppointee() {
  const ad = appointee.value;
  const res = await runAction({
    title: `Activate ${ad.name}`,
    body: "Onboarding is complete. Activation lets them sign in with the responsibilities shown and marks this application as appointed.",
    confirmLabel: "Activate",
    request: (v) => platformApi.post(`/admins/${ad.id}/activate`, v),
  });
  if (!res) return;
  toast.success(res.message || "Activated. The application is now appointed.");
  await show(a.value.id);
  apps.load();
}
const a = computed(() => open.value);
const unavailable = "Unavailable in this application record";
const accountAtSubmission = (application) => {
  const identity = application.application_data?.accountIdentity;
  if (identity) return `${identity.displayName} · ${identity.email} · ${identity.role.toLowerCase()}`;
  const legacy = application.application_data;
  if (legacy?.name || legacy?.email) return `Legacy snapshot: ${legacy.name || unavailable} · ${legacy.email || unavailable}`;
  return unavailable;
};
const availabilityAtSubmission = (data) => {
  if (data?.availableImmediately === true) return "Available immediately";
  if (data?.availableFrom) return data.availableFrom;
  return unavailable;
};
const openOffer = computed(() => a.value?.offers?.find((o) => o.status === "ISSUED"));
const acceptedOffer = computed(() => a.value?.offers?.find((o) => o.status === "ACCEPTED"));
// Owner decided to appoint but no work email yet (application stays ACCEPTED, nothing created).
const pendingDecision = computed(() => (a.value?.status === "ACCEPTED" && a.value?.appointment_decision?.pending ? a.value.appointment_decision : null));
const canStartAppointment = computed(() => a.value?.status === "ACCEPTED" && !!acceptedOffer.value && !a.value?.platform_admin);
const respLabel = (key) => respOptions.value.find((o) => o.value === key)?.label || key;
// Who is being appointed, filled in from the application: shown read-only (never submitted),
// and never copied into the work-email field.
const applicantFields = () => {
  const app = a.value;
  const user = app?.candidate?.user;
  return [
    { key: "applicantName", label: "Full name", type: "readonly", value: app?.application_data?.legalName || user?.name || "" },
    { key: "applicantRef", label: "Account ID", type: "readonly", value: user?.user_ref || "" },
    { key: "applicantApp", label: "Application ID", type: "readonly", value: app ? appRef(app.id) : "" },
    { key: "applicantEmail", label: "Applicant's account email", type: "readonly", value: user?.email || "" },
  ];
};
const WORK_EMAIL_HINT = "Optional. Any address IsokoHub already uses, including a team mailbox shared by several administrators (IsokoHub doesn't create mailboxes). Not the applicant's own email. Left empty, or shared: the onboarding link goes to the applicant's own account email and they sign in with their Account ID.";
const ONBOARDING_BODY = "Creates a separate platform account (pending onboarding) linked to the candidate's account, with the offer's responsibilities, and sends the onboarding link: to the work email if it's their own new address, otherwise to the applicant's own account email.";
async function appAction(kind) {
  const id = a.value.id;
  await loadResp().catch(() => null);
  const specs = {
    shortlist: { title: "Shortlist", confirmLabel: "Shortlist", reason: false, path: "shortlist", body: "The candidate is told they were shortlisted." },
    request: { title: "Request information", confirmLabel: "Send request", reason: false, path: "requests", fields: [{ key: "message", label: "What do you need?", type: "textarea", required: true }, { key: "dueAt", label: "Due date", type: "date" }] },
    interview: {
      title: "Schedule an interview or assessment", confirmLabel: "Schedule", reason: false, path: "interviews",
      fields: [
        { key: "kind", label: "Type", type: "select", options: [{ value: "INTERVIEW", label: "Interview" }, { value: "ASSESSMENT", label: "Assessment (candidate submits an answer)" }], value: "INTERVIEW", required: true },
        { key: "scheduledAt", label: "Date and time", type: "datetime-local", required: true },
        { key: "durationMinutes", label: "Duration (minutes)", type: "number", value: "30" },
        { key: "location", label: "Location or video link" },
        { key: "instructions", label: "Instructions for the candidate", type: "textarea" },
      ],
    },
    note: { title: "Owner-private assessment note", confirmLabel: "Add note", reason: false, path: "notes", body: "Only the Platform Owner can read these notes. They are never sent to the candidate or included in Admin responses.", fields: [{ key: "note", label: "Private assessment note", type: "textarea", required: true }] },
    verify: { title: "Record checks", confirmLabel: "Record", reason: false, path: "verification", body: "Record only checks you actually completed.", fields: [{ key: "identity", label: "Identity verified", type: "checkbox" }, { key: "references", label: "References checked", type: "checkbox" }] },
    approve: { title: "Approve the candidate", confirmLabel: "Approve", path: "approve", body: "Approval lets you issue an offer. The candidate isn't notified until the offer." },
    reject: { title: "Reject the application", confirmLabel: "Reject", danger: true, path: "reject", body: "The candidate gets a neutral message. Your reason stays internal (audit log)." },
    offer: {
      title: "Issue an offer", confirmLabel: "Issue offer", reason: false, path: "offers",
      fields: [
        { key: "title", label: "Role title", required: true, value: a.value.vacancy.title },
        { key: "employmentType", label: "Employment type", type: "select", options: EMPLOYMENT_TYPES, required: true, value: a.value.vacancy.employment_type },
        { key: "terms", label: "Terms (hours, pay, conditions)", type: "textarea", required: true },
        { key: "startDate", label: "Start date", type: "date" },
        { key: "expiresAt", label: "Offer expires", type: "date" },
        { key: "responsibilityKeys", label: "Responsibilities", type: "multi", options: respOptions.value, value: a.value.vacancy.responsibility_keys },
      ],
    },
    withdraw: { title: "Withdraw the offer", confirmLabel: "Withdraw", danger: true, path: "offers/withdraw" },
    accepted: { title: "Record acceptance received outside the portal", confirmLabel: "Record acceptance", path: "offers/accepted", body: "Only if the candidate accepted in writing elsewhere. Normally they accept in their Candidate Portal." },
    onboarding: {
      title: "Start appointment", confirmLabel: "Confirm appointment",
      body: ONBOARDING_BODY, path: "onboarding",
      fields: [...applicantFields(), { key: "platformEmail", label: "IsokoHub work email (optional)", type: "email", value: "", hint: WORK_EMAIL_HINT }],
    },
    startPending: {
      title: "Start onboarding", confirmLabel: "Start onboarding", path: "onboarding",
      body: ONBOARDING_BODY.replace("the offer's responsibilities", "the decided responsibilities"),
      fields: [...applicantFields(), { key: "platformEmail", label: "IsokoHub work email (optional)", type: "email", value: "", hint: WORK_EMAIL_HINT }],
      reasonValue: pendingDecision.value?.reason || "",
    },
    editDecision: {
      title: "Edit the appointment decision", confirmLabel: "Save decision", method: "put", path: "appointment-decision",
      body: "Still no platform account or invitation. The change is recorded in the audit log.",
      fields: [{ key: "responsibilities", label: "Responsibilities", type: "multi", options: respOptions.value, value: [...(pendingDecision.value?.responsibilityKeys || [])] }],
      reasonValue: pendingDecision.value?.reason || "",
    },
    cancelDecision: {
      title: "Cancel the appointment decision", confirmLabel: "Cancel decision", danger: true, path: "appointment-decision/cancel",
      body: "The application stays accepted. Nothing was created or sent, so nothing else changes. The cancellation is recorded in the audit log.",
    },
  };
  const s = specs[kind];
  const send = (vals) => (s.method === "put" ? platformApi.put : platformApi.post)(`/recruitment/applications/${id}/${s.path}`, vals);
  const res = await runAction({ reason: true, request: send, ...s });
  if (!res) return;
  const DONE = { editDecision: "Decision updated. Still waiting for a work email.", cancelDecision: "Appointment decision cancelled." };
  const signIn = res.signIn?.with === "accountId" ? ` They sign in with Account ID ${res.signIn.accountId}.` : "";
  toast.success(res.admin ? `Onboarding started. Link sent to ${res.invitation?.recipient || "their email"}.${signIn}` : DONE[kind] || "Done.");
  await show(id);
  apps.load();
}
async function interviewDone(i, status) {
  const res = await runAction({ title: status === "COMPLETED" ? "Mark interview completed" : "Cancel interview", reason: false, confirmLabel: "Confirm", request: () => platformApi.patch(`/recruitment/applications/${a.value.id}/interviews/${i.id}`, { status }) });
  if (res) show(a.value.id);
}
const appDocPath = (d) => `/recruitment/applications/${a.value.id}/documents/${d.id}`;
async function download(d) {
  try {
    await downloadStoredFile(platformApi, appDocPath(d), d.original_name);
  } catch (e) {
    toast.error(e.message || "The document couldn't be downloaded.");
  }
}
async function read(d) {
  try {
    await readStoredFile(platformApi, appDocPath(d));
  } catch (e) {
    toast.error(e.message || "The document couldn't be opened.");
  }
}
const ASSIST_FROM = ["SUBMITTED", "SHORTLISTED", "INFO_REQUESTED", "INTERVIEW", "ASSESSMENT"];
</script>

<template>
  <div>
    <PageHeader eyebrow="People" title="Recruitment" description="Applicants use restricted candidate accounts. Applying never grants marketplace, business or platform access; an accepted offer leads to a separate, onboarded platform account.">
      <button v-if="isOwner" class="btn bg-[#159B83] text-white hover:bg-[#12866f]" @click="editVacancy()">New vacancy</button>
    </PageHeader>
    <Tabs v-model="view" :tabs="[{ key: 'applications', label: 'Applications', count: apps.total }, { key: 'vacancies', label: 'Vacancies', count: vacancies.length }]" />

    <template v-if="view === 'applications'">
      <DataTable :state="apps" title="Applications" :empty-text="appsEmptyText">
        <template #filters>
          <SearchInput v-model="q" placeholder="Search name, email, Account ID, application ID or vacancy…" label="Search applications" />
          <select v-model="status" class="field w-auto" aria-label="Status filter">
            <option value="active">In progress</option>
            <option value="">All statuses</option>
            <option v-for="s in ['SUBMITTED', 'SHORTLISTED', 'INFO_REQUESTED', 'INTERVIEW', 'ASSESSMENT', 'APPROVED', 'OFFERED', 'ACCEPTED', 'ONBOARDING', 'APPOINTED', 'REJECTED', 'WITHDRAWN', 'DECLINED']" :key="s" :value="s">{{ s.replace('_', ' ').toLowerCase() }}</option>
          </select>
          <select v-if="vacancies.length" v-model="vacancyId" class="field w-auto max-w-[16rem]" aria-label="Vacancy filter">
            <option value="">All vacancies</option>
            <option v-for="v in vacancies" :key="v.id" :value="String(v.id)">{{ v.title }}</option>
          </select>
        </template>
          <table class="w-full min-w-[1450px] text-left text-sm">
            <thead class="border-b border-line bg-paper-2/60 text-xs uppercase tracking-wide text-muted">
              <tr><th class="whitespace-nowrap px-4 py-2.5">Name</th><th class="whitespace-nowrap px-4 py-2.5">Email</th><th class="whitespace-nowrap px-4 py-2.5">Account ID</th><th class="whitespace-nowrap px-4 py-2.5">Headline</th><th class="whitespace-nowrap px-4 py-2.5">Invited</th><th class="whitespace-nowrap px-4 py-2.5">Vacancy</th><th class="whitespace-nowrap px-4 py-2.5">Reference ID</th><th class="whitespace-nowrap px-4 py-2.5">Status</th><th class="whitespace-nowrap px-4 py-2.5">Submitted</th><th class="whitespace-nowrap px-4 py-2.5">Actions</th></tr>
            </thead>
            <tbody>
              <tr v-for="x in apps.items" :key="x.id" class="border-b border-line last:border-0">
                <td class="px-4 py-3"><PersonCell :name="x.candidate.user?.name || ''" :avatar-url="x.candidate.user?.avatar_url" :status="live.status(x.candidate.user?.id)" :now="live.now.value" /></td>
                <!-- Email of the account that applied (Application → CandidateProfile → User). Read-only. -->
                <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ x.candidate.user?.email || "—" }}</td>
                <td class="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold">{{ x.candidate.user?.user_ref || "—" }}</td>
                <td class="px-4 py-3 text-ink-2"><p class="min-w-[10rem]">{{ x.candidate.headline || "—" }}</p></td>
                <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ x.invited ? "Yes" : "No" }}</td>
                <td class="px-4 py-3"><p class="min-w-[10rem]">{{ x.vacancy.title }}</p></td>
                <td class="whitespace-nowrap px-4 py-3 font-mono text-xs">{{ appRef(x.id) }}</td>
                <td class="px-4 py-3"><Badge :value="x.status" /></td>
                <td class="whitespace-nowrap px-4 py-3 text-ink-2">{{ stamp(x.submitted_at) }}</td>
                <td class="px-4 py-3"><RowActions :label="x.candidate.user?.name || appRef(x.id)" :actions="[
                  { kind: 'details', primary: true, run: () => show(x.id) },
                  { kind: 'suspend', label: 'Suspend account', primary: true, show: !x.candidate.user.suspended_at, ...applicantGuard(x), run: () => candidateAccountAction('suspend', x) },
                  { kind: 'restore', label: 'Reinstate account', primary: true, show: !!x.candidate.user.suspended_at, ...applicantGuard(x), run: () => candidateAccountAction('reinstate', x) },
                  { kind: 'delete', label: 'Delete account', ...applicantGuard(x, true), run: () => deleteApplicantAccount(x) },
                ]" /></td>
              </tr>
            </tbody>
          </table>
      </DataTable>
    </template>

    <template v-else>
      <LoadState :error="vacError" :empty="!vacancies.length" empty-text="No vacancies yet." @retry="loadVacancies">
        <div class="grid gap-3 md:grid-cols-2">
          <article v-for="v in vacancies" :key="v.id" class="rounded-xl border border-line bg-card p-4">
            <div class="flex items-start justify-between gap-2">
              <h3 class="font-semibold">{{ v.title }}</h3>
              <Badge :tone="{ OPEN: 'good', UPCOMING: 'warn', DRAFT: 'muted', CLOSED: 'muted', ARCHIVED: 'muted' }[vacancyState(v)]">{{ STATE_LABEL[vacancyState(v)] }}</Badge>
            </div>
            <p class="mt-1 text-sm text-ink-2">{{ v.summary }}</p>
            <p class="mt-2 text-xs text-muted">{{ v.employment_type.toLowerCase() }} · {{ v.visibility === "PUBLIC" ? "public" : "invite only" }} · {{ v._count.applications }} applications · {{ v._count.attachments || 0 }} documents<template v-if="v.applications_open_at && vacancyState(v) === 'UPCOMING'"> · opens {{ stamp(v.applications_open_at) }}</template><template v-if="v.deadline"> · closes {{ stamp(v.deadline) }}</template><template v-if="v.announced_at"> · announced {{ stamp(v.announced_at) }}</template></p>
            <!-- Same actions and rules as before; Edit, Documents and Invite as icons, the rest under ⋯.
                 Publish has no approved icon, so it stays a labelled button. -->
            <div v-if="isOwner" class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
              <RowActions align="start" :label="v.title" :actions="[
                { kind: 'edit', primary: true, disabled: v.status === 'CLOSED' || !!v.archived_at, hint: v.archived_at ? 'Unarchive before editing' : 'Closed vacancies cannot be edited', run: () => editVacancy(v) },
                { kind: 'documents', primary: true, run: () => openDocs(v) },
                { kind: 'invite', primary: true, disabled: v.status !== 'PUBLISHED' || !!v.archived_at, hint: 'Publish and unarchive the vacancy before inviting', run: () => vacancyAction(v, 'invite') },
                { kind: 'close', label: 'Close vacancy', danger: true, disabled: !['DRAFT', 'PUBLISHED'].includes(v.status) || !!v.archived_at, hint: v.archived_at ? 'Archived vacancies are already closed' : 'Only draft or published vacancies can be closed', run: () => vacancyAction(v, 'close') },
                { kind: 'announce', label: 'Announce again', show: v.status === 'PUBLISHED' && v.visibility === 'PUBLIC' && !v.archived_at, run: () => vacancyAction(v, 'announce') },
                { kind: 'archive', show: (v.status === 'DRAFT' || v.status === 'CLOSED') && !v.archived_at, run: () => vacancyAction(v, 'archive') },
                { kind: 'unarchive', show: !!v.archived_at, run: () => vacancyAction(v, 'unarchive') },
                { kind: 'delete', label: 'Delete vacancy', run: () => vacancyAction(v, 'delete') },
              ]" />
              <button v-if="v.status === 'DRAFT' && !v.archived_at" class="btn btn-sm bg-[#159B83] text-white [@media(pointer:coarse)]:min-h-11" @click="vacancyAction(v, 'publish')">Publish</button>
            </div>
          </article>
        </div>
      </LoadState>
    </template>

    <Drawer :open="!!docs" :title="docs ? `Documents — ${docs.title}` : ''" @close="docs = null">
      <template v-if="docs">
        <p class="text-sm text-ink-2">Public documents can be downloaded by anyone who can see the vacancy. Private ones stay with the recruitment team. Candidates' own files are never listed here.</p>
        <ul v-if="docs.attachments.length" class="mt-4 divide-y divide-line rounded-lg border border-line text-sm">
          <li v-for="d in docs.attachments" :key="d.id" class="space-y-2 p-3">
            <div class="flex items-start justify-between gap-2">
              <span class="min-w-0"><span class="block font-medium">{{ d.title }}</span><span v-if="d.description" class="block text-ink-2">{{ d.description }}</span><span class="block text-xs text-muted">{{ d.original_name }} · {{ Math.max(1, Math.round(d.size_bytes / 1024)) }} KB · added {{ when(d.created_at) }}</span></span>
              <Badge :tone="d.is_public ? 'good' : 'muted'">{{ d.is_public ? "Public" : "Private" }}</Badge>
            </div>
            <RowActions align="start" :label="d.title" :actions="[
              { kind: 'details', label: 'Read', primary: true, run: () => readDoc(d) },
              { kind: 'edit', label: 'Edit details', primary: true, show: !docs.archived_at, disabled: docsBusy, run: () => editDoc(d) },
              { kind: 'download', label: 'Download', run: () => downloadDoc(d) },
              { kind: 'visibility', label: d.is_public ? 'Make private' : 'Make public', show: !docs.archived_at, disabled: docsBusy, run: () => toggleDocPublic(d) },
              { kind: 'replace', label: 'Replace file', show: !docs.archived_at, disabled: docsBusy, run: () => startReplace(d) },
              { kind: 'removeItem', label: 'Remove document', show: !docs.archived_at, disabled: docsBusy, run: () => removeDoc(d) },
            ]" />
          </li>
        </ul>
        <p v-else class="mt-4 rounded-lg border border-dashed border-line-3 px-4 py-6 text-center text-sm text-muted">No documents yet.</p>

        <form v-if="!docs.archived_at" class="mt-6 space-y-3 rounded-lg border border-line p-4" @submit.prevent="uploadDoc">
          <h3 class="text-sm font-semibold">Add a document</h3>
          <div><label class="label" for="doc-file">File (PDF, JPG or PNG, up to 5 MB)</label><input id="doc-file" ref="docInput" type="file" accept="application/pdf,image/jpeg,image/png" class="field" @change="pickDoc" /></div>
          <div><label class="label" for="doc-title">Title</label><input id="doc-title" v-model="newDoc.title" class="field" maxlength="120" placeholder="e.g. Full job description" /></div>
          <div><label class="label" for="doc-desc">Description (optional)</label><textarea id="doc-desc" v-model="newDoc.description" class="field min-h-16" maxlength="500" /></div>
          <label class="flex cursor-pointer items-center justify-between gap-3 text-sm"><span>Candidates can download it from the vacancy page</span><OnOffSwitch v-model="newDoc.isPublic" aria-label="Candidates can download it from the vacancy page" /></label>
          <button class="btn btn-sm btn-primary" :disabled="docsBusy || !newDoc.file">{{ docsBusy ? "Uploading…" : "Add document" }}</button>
        </form>
        <p v-else class="mt-4 text-sm text-muted">Unarchive the vacancy to change its documents.</p>
      </template>
    </Drawer>

    <Drawer :open="!!a" :title="a ? `${appRef(a.id)} — ${a.vacancy.title}` : ''" @close="open = null; appointee = null">
      <template v-if="a">
        <!-- Hiring steps: the whole process, where this application is, and the next action -->
        <section class="mb-6 rounded-xl border border-line bg-paper-2/50 p-4 sm:p-5" aria-labelledby="steps-h">
          <h3 id="steps-h" class="text-sm font-semibold">Hiring steps</h3>
          <ol class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
            <li
              v-for="(label, i) in HIRING_STEPS"
              :key="label"
              class="flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs"
              :class="stepIndex < 0 ? 'border-line text-muted' : i < stepIndex || a.status === 'APPOINTED' ? 'border-[#159B83]/40 bg-[#159B83]/10 text-ink' : i === stepIndex ? 'border-[#159B83] bg-card font-semibold text-ink ring-1 ring-[#159B83]' : 'border-line bg-card text-muted'"
              :aria-current="i === stepIndex ? 'step' : undefined"
            >
              <span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[0.65rem] font-bold" :class="stepIndex >= 0 && (i < stepIndex || a.status === 'APPOINTED') ? 'bg-[#159B83] text-white' : i === stepIndex ? 'border-2 border-[#159B83] text-[#159B83]' : 'border border-line-3'">{{ stepIndex >= 0 && (i < stepIndex || a.status === 'APPOINTED') ? "✓" : i + 1 }}</span>
              {{ label }}
            </li>
          </ol>
          <div class="mt-4 rounded-lg bg-card p-4 text-sm">
            <p class="text-xs font-semibold uppercase tracking-wide text-[#159B83]">{{ stepIndex < 0 ? "Closed" : a.status === "APPOINTED" ? "Done" : "Next step" }}</p>
            <p class="mt-1 text-ink">{{ nextStep }}</p>
            <ul v-if="a.status === 'ONBOARDING' && onboardingChecks.length" class="mt-3 space-y-1">
              <li v-for="[label, done] in onboardingChecks" :key="label" class="flex items-center gap-2" :class="done ? 'text-ink' : 'text-muted'">
                <span class="flex h-4 w-4 items-center justify-center rounded-full text-[0.6rem] font-bold" :class="done ? 'bg-[#159B83] text-white' : 'border border-line-3'">{{ done ? "✓" : "" }}</span>{{ label }}
              </li>
            </ul>
            <dl v-if="isOwner && pendingDecision" class="mt-3 grid gap-x-4 gap-y-1 rounded-lg bg-paper-2 p-3 text-xs sm:grid-cols-[auto_1fr]">
              <dt class="font-semibold text-ink-2">Decided</dt><dd>{{ when(pendingDecision.decidedAt) }}<span v-if="pendingDecision.decidedBy"> · {{ pendingDecision.decidedBy.name }}</span></dd>
              <dt class="font-semibold text-ink-2">Reason</dt><dd class="whitespace-pre-line [overflow-wrap:anywhere]">{{ pendingDecision.reason }}</dd>
              <dt class="font-semibold text-ink-2">Responsibilities</dt><dd>{{ pendingDecision.responsibilityKeys.map(respLabel).join(", ") || "—" }}</dd>
              <dt class="font-semibold text-ink-2">Platform account</dt><dd class="text-muted">Not created yet. No invitation has been sent.</dd>
            </dl>
            <div class="wf-actions mt-3 flex flex-wrap gap-2">
              <template v-if="canAssist && a.status === 'SUBMITTED'">
                <button class="btn btn-sm bg-[#159B83] text-white" @click="appAction('shortlist')">Shortlist</button>
                <button class="btn btn-sm btn-outline" @click="appAction('request')">Request information</button>
              </template>
              <template v-if="stepIndex === 1">
                <button v-if="canAssist" class="btn btn-sm btn-outline" @click="appAction('interview')">Schedule interview or assessment</button>
                <button v-if="canAssist" class="btn btn-sm btn-outline" @click="appAction('verify')">Record checks</button>
                <button v-if="isOwner" class="btn btn-sm bg-[#159B83] text-white" @click="appAction('approve')">Approve</button>
              </template>
              <button v-if="isOwner && a.status === 'APPROVED'" class="btn btn-sm bg-[#159B83] text-white" @click="appAction('offer')">Issue offer</button>
              <button v-if="isOwner && openOffer" class="btn btn-sm btn-outline" @click="appAction('accepted')">Record acceptance</button>
              <template v-if="isOwner && canStartAppointment && pendingDecision">
                <button class="btn btn-sm bg-[#193B50] text-white" @click="appAction('startPending')">Start onboarding</button>
                <button class="btn btn-sm btn-outline" @click="appAction('editDecision')">Edit decision</button>
                <button class="btn btn-sm btn-ghost text-danger" @click="appAction('cancelDecision')">Cancel decision</button>
              </template>
              <button v-else-if="isOwner && canStartAppointment" class="btn btn-sm bg-[#193B50] text-white" @click="appAction('onboarding')">Start appointment</button>
              <button v-if="isOwner && a.status === 'ONBOARDING' && appointee?.onboarding?.readyForActivation" class="btn btn-sm bg-[#159B83] text-white" @click="activateAppointee">Activate administrator</button>
              <RouterLink v-if="isOwner && a.platform_admin" :to="{ path: '/owner/people', query: { tab: 'administrators', open: a.platform_admin.user_id } }" class="btn btn-sm btn-outline">Open in Administrators</RouterLink>
            </div>
          </div>
        </section>
        <div class="mb-4 flex flex-wrap gap-2"><Badge :value="a.status" /><Badge v-if="a.identity_verified_at" tone="good">Identity checked</Badge><Badge v-if="a.references_checked_at" tone="good">References checked</Badge></div>
        <h3 class="text-sm font-semibold">Applicant and account identity</h3>
        <Facts :rows="[['Legal name (applicant-declared)', a.application_data?.legalName || unavailable], ['National ID or passport number', a.application_data?.idNumber || 'Not collected (applied before this field existed)'], ['Account identity at submission', accountAtSubmission(a)], ['Account ID', a.candidate?.user?.user_ref || unavailable], ['Country', a.application_data?.country || unavailable], ['City or location', a.application_data?.city || unavailable], ['Legacy location (not separated)', !a.application_data?.country && a.application_data?.location || unavailable], ['Phone', a.application_data?.phone || unavailable], ['Alternative phone', a.application_data?.alternativePhone || unavailable], ['Contact first by', a.application_data?.contactChannels?.map((c) => (c === 'PHONE' ? 'Phone' : 'Email')).join(' and ') || unavailable], ['Employment status', a.application_data?.employmentStatus || unavailable], ['Employment status explanation', a.application_data?.employmentStatusOther || unavailable], ['Declaration', a.application_data?.declaration === true ? 'Confirmed' : a.application_data?.declaration === false ? 'Not confirmed' : unavailable], ['Submitted', when(a.submitted_at)]]" />
        <h3 class="mt-5 text-sm font-semibold">Education and experience</h3>
        <Facts :rows="[['Highest qualification', a.application_data?.education?.level || unavailable], ['Institution', a.application_data?.education?.institution || unavailable], ['Field of study', a.application_data?.education?.fieldOfStudy || unavailable], ['Graduation year', a.application_data?.education?.graduationYear || unavailable], ['Relevant experience', a.application_data?.experience?.years != null ? `${a.application_data.experience.years} years` : unavailable], ['Availability', availabilityAtSubmission(a.application_data)]]" />
        <p v-if="a.application_data?.experience?.summary" class="mt-2 whitespace-pre-line [overflow-wrap:anywhere] text-sm text-ink-2">{{ a.application_data.experience.summary }}</p>
        <h3 class="mt-5 text-sm font-semibold">Skills and strengths</h3>
        <p class="mt-1 text-sm text-ink-2"><strong>Professional / technical:</strong> {{ a.application_data?.skills?.join(", ") || unavailable }}</p>
        <p class="mt-1 text-sm text-ink-2"><strong>Personal strengths:</strong> {{ a.application_data?.softSkills?.join(", ") || unavailable }}</p>
        <h3 class="mt-5 text-sm font-semibold">Candidate profile and portfolio links</h3>
        <ul class="mt-1 space-y-1 text-sm">
          <li v-for="link in a.application_data?.profileLinks || []" :key="link"><a class="link break-all" :href="link" target="_blank" rel="noopener noreferrer">{{ link }}</a></li>
          <li v-if="!a.application_data?.profileLinks?.length" class="text-muted">{{ unavailable }}</li>
        </ul>
        <p v-if="a.vacancy.required_documents?.length" class="mt-2 text-xs text-muted">Required supporting documents: {{ a.vacancy.required_documents.join(", ") }}</p>
        <h3 class="mt-5 text-sm font-semibold">Full application statement</h3>
        <p class="mt-1 whitespace-pre-line [overflow-wrap:anywhere] text-sm text-ink-2">{{ a.cover_letter || unavailable }}</p>

        <h3 class="mt-5 text-sm font-semibold">Information requests</h3>
        <ul class="mt-2 space-y-2 text-sm">
          <li v-for="r in a.requests" :key="r.id" class="rounded-lg border border-line p-3">
            <p>{{ r.message }}</p>
            <p v-if="r.responded_at" class="mt-1 text-ink-2">↳ {{ r.response_text || "(documents only)" }} <span class="text-xs text-muted">{{ when(r.responded_at) }}</span></p>
            <p v-else class="mt-1 text-xs text-[#c27716]">Waiting for the candidate</p>
          </li>
          <li v-if="!a.requests.length" class="text-muted">None.</li>
        </ul>
        <h3 class="mt-5 text-sm font-semibold">Documents (private)</h3>
        <ul class="mt-2 space-y-1 text-sm">
          <li v-for="d in a.documents" :key="d.id">
            <span class="mr-2 text-xs uppercase text-muted">{{ d.kind.replace('_', ' ').toLowerCase() }}</span>
            <strong v-if="d.requirement_label">{{ d.requirement_label }}: </strong>
            <strong v-else-if="d.category">{{ d.category.replaceAll('_', ' ').toLowerCase() }}: </strong>
            <strong v-else-if="d.kind === 'SUPPORTING'" class="text-muted">Unmatched historical document: </strong>
            <button class="link" @click="download(d)">{{ d.original_name }}</button>
            <button class="text-xs font-semibold text-[#159B83] hover:underline" :aria-label="`Read ${d.original_name}`" @click="read(d)">Read</button>
            <span class="text-xs text-muted">{{ Math.ceil(d.size / 1024) }} KB</span>
          </li>
          <li v-if="!a.documents.length" class="text-muted">{{ unavailable }}</li>
        </ul>
        <h3 class="mt-5 text-sm font-semibold">Interviews & assessments</h3>
        <ul class="mt-2 space-y-2 text-sm">
          <li v-for="i in a.interviews" :key="i.id" class="rounded-lg border border-line p-3">
            <p><strong>{{ i.kind.toLowerCase() }}</strong> · {{ when(i.scheduled_at) }} · {{ i.duration_minutes }} min <Badge :value="i.status" /></p>
            <p v-if="i.location" class="text-xs text-muted">{{ i.location }}</p>
            <p v-if="i.submission" class="mt-1 whitespace-pre-line [overflow-wrap:anywhere] text-ink-2">Submission: {{ i.submission }}</p>
            <div v-if="canAssist && i.status === 'SCHEDULED'" class="mt-2 flex gap-2">
              <button class="btn btn-sm btn-outline" @click="interviewDone(i, 'COMPLETED')">Completed</button>
              <button class="btn btn-sm btn-ghost" @click="interviewDone(i, 'CANCELLED')">Cancel</button>
            </div>
          </li>
          <li v-if="!a.interviews.length" class="text-muted">None.</li>
        </ul>
        <h3 class="mt-5 text-sm font-semibold">Offers</h3>
        <ul class="mt-2 space-y-2 text-sm">
          <li v-for="o in a.offers" :key="o.id" class="rounded-lg border border-line p-3"><p><strong>{{ o.title }}</strong> · {{ o.employment_type.toLowerCase() }} <Badge :value="o.status" /></p><p class="mt-1 whitespace-pre-line [overflow-wrap:anywhere] text-ink-2">{{ o.terms }}</p></li>
          <li v-if="!a.offers.length" class="text-muted">None.</li>
        </ul>
        <h3 v-if="isOwner" class="mt-5 text-sm font-semibold">Owner-private assessment notes</h3>
        <ul v-if="isOwner" class="mt-2 space-y-2 text-sm">
          <li v-for="n in a.notes || []" :key="n.id" class="rounded-lg bg-paper-2 p-3"><p class="whitespace-pre-line [overflow-wrap:anywhere]">{{ n.body }}</p><p class="mt-1 text-xs text-muted">{{ n.author?.name }} · {{ when(n.created_at) }}</p></li>
          <li v-if="!a.notes?.length" class="text-muted">None.</li>
        </ul>
        <HistorySection size="panel" title="Application status history (candidate-visible events)" :count="a.events.length">
          <ul class="mt-2 space-y-1 text-sm text-ink-2">
            <li v-for="e in a.events" :key="e.id">{{ when(e.created_at) }} — {{ e.message }}<span v-if="e.actor"> · {{ e.actor.name }} ({{ e.actor.role.toLowerCase().replace('_', ' ') }})</span></li>
            <li v-if="!a.events.length" class="text-muted">{{ unavailable }}</li>
          </ul>
        </HistorySection>
        <p v-if="a.platform_admin" class="mt-5 rounded-lg bg-[#159B83]/10 p-3 text-sm">Appointment: platform account ({{ a.platform_admin.status.replace('_', ' ').toLowerCase() }}).</p>
      </template>
      <template #actions>
        <template v-if="a">
          <template v-if="canAssist && ASSIST_FROM.includes(a.status)">
            <button v-if="['SUBMITTED', 'INFO_REQUESTED'].includes(a.status)" class="btn btn-sm btn-outline" @click="appAction('shortlist')">Shortlist</button>
            <button class="btn btn-sm btn-outline" @click="appAction('request')">Request information</button>
            <button class="btn btn-sm btn-outline" @click="appAction('interview')">Schedule</button>
            <button class="btn btn-sm btn-outline" @click="appAction('verify')">Record checks</button>
          </template>
          <button v-if="isOwner" class="btn btn-sm btn-ghost" @click="appAction('note')">Add private assessment note</button>
          <template v-if="isOwner">
            <button v-if="['SHORTLISTED', 'INFO_REQUESTED', 'INTERVIEW', 'ASSESSMENT'].includes(a.status)" class="btn btn-sm bg-[#159B83] text-white" @click="appAction('approve')">Approve</button>
            <button v-if="a.status === 'APPROVED'" class="btn btn-sm bg-[#159B83] text-white" @click="appAction('offer')">Issue offer</button>
            <template v-if="openOffer">
              <button class="btn btn-sm btn-outline" @click="appAction('accepted')">Record acceptance</button>
              <button class="btn btn-sm btn-ghost text-danger" @click="appAction('withdraw')">Withdraw offer</button>
            </template>
            <button v-if="canStartAppointment && pendingDecision" class="btn btn-sm bg-[#193B50] text-white" @click="appAction('startPending')">Start onboarding</button>
            <button v-else-if="canStartAppointment" class="btn btn-sm bg-[#193B50] text-white" @click="appAction('onboarding')">Start appointment</button>
            <button v-if="[...ASSIST_FROM, 'APPROVED'].includes(a.status)" class="btn btn-sm btn-ghost text-danger" @click="appAction('reject')">Reject</button>
          </template>
        </template>
      </template>
    </Drawer>
  </div>
</template>
