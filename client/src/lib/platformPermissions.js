// Readable names for the platform permission keys (server: src/platform/permissions.js).
export const PERMISSION_LABELS = {
  "customers.view": "See customer accounts and their orders",
  "customers.suspend": "Suspend or reinstate customer accounts",
  "customers.sessions": "End a customer's sessions",
  "customers.password_reset": "Send a customer a password-reset email",
  "businesses.view": "See businesses and vendors",
  "businesses.review": "Review vendor applications (approve / reject)",
  "businesses.suspend": "Suspend or reinstate businesses and vendor accounts",
  "businesses.sessions": "End a vendor's sessions",
  "orders.view": "See orders",
  "payments.view": "See payment records and financial summaries",
  "marketplace.view": "See shops, items and categories",
  "marketplace.manage": "Manage marketplace categories",
  "reviews.moderate": "Hide or restore reviews",
  "website.manage": "Change the website's photos, videos and page content",
  "support.view": "See support cases",
  "support.manage": "Reply to, assign, escalate and resolve support cases",
  "analytics.view": "See analytics and reports",
  "audit.view": "See the audit log (except administrator and owner activity)",
  "recruitment.view": "See vacancies and applications",
  "recruitment.assist": "Shortlist, request information, schedule interviews, add notes",
  "candidates.suspend": "Suspend or reinstate candidate accounts",
};

export const EMPLOYMENT_TYPES = [
  { value: "EMPLOYEE", label: "Employee" },
  { value: "CONTRACTOR", label: "Contractor" },
  { value: "VOLUNTEER", label: "Volunteer" },
];
