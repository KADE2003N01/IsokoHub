// Where to send someone right after they sign in.
// Vendors stay in /vendor, customers stay out of it, and only same-site paths are followed.
// Candidates always start on their dashboard. Exceptions: someone who signed in from a vacancy's
// "Apply" goes straight back to that form, and an emailed invitation link (?invite=…) keeps its
// vacancy, both inside the portal and with the query kept (it carries the invitation token).
export function afterLoginPath(user, redirect) {
  const path = typeof redirect === "string" && redirect.startsWith("/") && !redirect.startsWith("//") ? redirect : "";
  const careers = path.startsWith("/careers") || path.startsWith("/candidate");
  if (user?.role === "CANDIDATE") {
    const m = path.match(/^\/(?:careers|candidate\/vacancies)\/(\d+)(\/apply)?(\?[^#]*)?(?:#.*)?$/);
    if (m && (m[2] || /[?&]invite=/.test(m[3] || ""))) return `/candidate/vacancies/${m[1]}${m[2] || ""}${m[3] || ""}`;
    return "/candidate";
  }
  if (user?.role === "VENDOR") return path.startsWith("/vendor") || careers ? path : "/vendor";
  return path && !path.startsWith("/vendor") ? path : "/";
}
