// Where to send someone right after they sign in.
// Vendors stay in /vendor, customers stay out of it, and only same-site paths are followed.
// Anyone who signed in to apply for a job goes back to the careers page or Candidate Portal.
export function afterLoginPath(user, redirect) {
  const path = typeof redirect === "string" && redirect.startsWith("/") && !redirect.startsWith("//") ? redirect : "";
  const careers = path.startsWith("/careers") || path.startsWith("/candidate");
  if (user?.role === "CANDIDATE") return careers ? path : "/candidate";
  if (user?.role === "VENDOR") return path.startsWith("/vendor") || careers ? path : "/vendor";
  return path && !path.startsWith("/vendor") ? path : "/";
}
