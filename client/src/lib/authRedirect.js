// Where to send someone right after they sign in.
// Vendors stay in /vendor, customers stay out of it, and only same-site paths are followed.
export function afterLoginPath(user, redirect) {
  const path = typeof redirect === "string" && redirect.startsWith("/") && !redirect.startsWith("//") ? redirect : "";
  if (user?.role === "CANDIDATE") return path.startsWith("/careers") ? path : "/careers/portal";
  if (user?.role === "VENDOR") return path.startsWith("/vendor") ? path : "/vendor";
  return path && !path.startsWith("/vendor") ? path : "/";
}
