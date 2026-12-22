import { createRouter, createWebHistory } from "vue-router";
import { useAuthStore } from "../stores/auth.js";
import { useShopStore } from "../stores/shop.js";
import HomeView from "../views/shop/HomeView.vue";
import { usePlatformStore } from "../stores/platform.js";
import { SECTIONS } from "../lib/platformNav.js";

// Admin Portal sections: the same pages under /owner and /admin. The server decides what
// each account may actually see or do; these routes only decide which page to show.
// Customers and Administrators now live inside People (tabs); their old addresses still work.
const PEOPLE_TAB = { customers: "customers", administrators: "administrators" };
const platformChildren = (prefix) => [
  ...SECTIONS.filter((s) => PEOPLE_TAB[s.key]).map((s) => ({
    path: s.path,
    redirect: (to) => ({ path: `/${prefix}/people`, query: { ...to.query, tab: PEOPLE_TAB[s.key] } }),
  })),
  ...SECTIONS.filter((s) => !PEOPLE_TAB[s.key]).map((s) => ({
    path: s.path,
    name: `${prefix}-${s.key}`,
    component: s.key === "overview" ? () => import("../views/platform/PlatformOverviewView.vue") : () => import("../views/platform/PlatformSectionView.vue"),
    meta: { section: s.key, title: s.label },
  })),
  // Full-page records inside a section (same access rule as the section; `detail` picks the page).
  ...[
    ["businesses/:id", "business", "businesses", "Business"],
    ["customers/:id", "customer", "customers", "Customer"],
    ["collections/:id", "collection", "collections", "Collection"],
  ].map(([path, detail, section, title]) => ({
    path,
    name: `${prefix}-${detail}`,
    component: () => import("../views/platform/PlatformSectionView.vue"),
    meta: { section, detail, title },
  })),
  // The signed-in platform account's own profile (Owner and administrators alike).
  { path: "profile", name: `${prefix}-profile`, component: () => import("../views/platform/PlatformProfileView.vue"), meta: { title: "My profile" } },
];

const routes = [
  // ── Customer storefront ──
  { path: "/", name: "home", component: HomeView, meta: { customer: true } },
  { path: "/search", name: "search", component: () => import("../views/shop/SearchView.vue"), meta: { customer: true } },
  { path: "/shops", name: "shops", component: () => import("../views/shop/ShopsView.vue"), meta: { customer: true, title: "Shops" } },
  { path: "/products", name: "products", component: () => import("../views/shop/ProductsView.vue"), meta: { customer: true, title: "Products & services" } },
  { path: "/products/:id", name: "product", component: () => import("../views/shop/ProductView.vue"), meta: { customer: true } },
  { path: "/collections/:slug", name: "collection", component: () => import("../views/shop/CollectionView.vue"), meta: { customer: true } },
  { path: "/categories", name: "categories", component: () => import("../views/shop/CategoriesView.vue"), meta: { customer: true, title: "Categories" } },
  { path: "/shops/:id", name: "shop", component: () => import("../views/shop/ShopView.vue"), meta: { customer: true } },
  { path: "/checkout", name: "checkout", component: () => import("../views/shop/CheckoutView.vue"), meta: { auth: true, role: "CUSTOMER" } },
  { path: "/orders", name: "orders", component: () => import("../views/shop/OrdersView.vue"), meta: { auth: true, role: "CUSTOMER" } },
  { path: "/orders/statement", name: "purchase-statement", component: () => import("../views/shop/PurchaseStatementView.vue"), meta: { auth: true, role: "CUSTOMER" } },
  { path: "/orders/:id(\\d+)/documents/:type", name: "order-document", component: () => import("../views/documents/OrderDocumentView.vue"), props: { audience: "customer" }, meta: { auth: true, role: "CUSTOMER" } },
  { path: "/orders/:id", name: "order", component: () => import("../views/shop/OrderView.vue"), meta: { auth: true, role: "CUSTOMER" } },
  { path: "/about", name: "about", component: () => import("../views/shop/AboutView.vue"), meta: { customer: true, title: "About" } },
  { path: "/saved", name: "saved", component: () => import("../views/shop/SavedView.vue"), meta: { auth: true, role: "CUSTOMER" } },
  { path: "/account", name: "account", component: () => import("../views/shop/AccountView.vue"), meta: { auth: true, role: "CUSTOMER" } },
  { path: "/support", name: "support", component: () => import("../views/support/SupportCasesView.vue"), meta: { auth: true, role: "CUSTOMER", title: "Support" } },
  // Businesses I work for (staff) and accepting a staff invitation.
  { path: "/business", name: "my-businesses", component: () => import("../views/business/MyBusinessesView.vue"), meta: { auth: true, title: "My businesses" } },
  { path: "/business/invitation", name: "business-invitation", component: () => import("../views/business/MyBusinessesView.vue"), meta: { title: "Team invitation" } },

  // ── Careers (public) and the Candidate Portal (signed-in applicants) ──
  { path: "/careers", name: "careers", component: () => import("../views/careers/CareersView.vue"), meta: { title: "Careers" } },
  // The old portal address (links in earlier emails): forwards to the matching new page.
  {
    path: "/careers/portal",
    name: "candidate-portal",
    redirect: (to) => (to.query.application ? { path: `/candidate/applications/${to.query.application}`, query: {} } : to.query.tab === "profile" ? { path: "/candidate/profile", query: {} } : { path: "/candidate", query: {} }),
  },
  { path: "/careers/:id/apply", name: "vacancy-apply", component: () => import("../views/careers/ApplyView.vue"), meta: { auth: true, title: "Apply" } },
  { path: "/careers/:id", name: "vacancy", component: () => import("../views/careers/VacancyView.vue"), meta: { title: "Careers" } },

  // ── Candidate Portal (/candidate/*): candidates, and customers or vendors for their own job
  // applications. Signed-in only; the server limits every request to the person's own records.
  {
    path: "/candidate",
    component: () => import("../layouts/CandidateLayout.vue"),
    meta: { auth: true, layout: "bare", candidatePortal: true },
    children: [
      { path: "", name: "candidate-dashboard", component: () => import("../views/candidate/DashboardView.vue"), meta: { title: "Dashboard" } },
      { path: "vacancies", name: "candidate-vacancies", component: () => import("../views/careers/CareersView.vue"), meta: { title: "Available vacancies" } },
      { path: "vacancies/:id", name: "candidate-vacancy", component: () => import("../views/careers/VacancyView.vue"), meta: { title: "Vacancy" } },
      { path: "vacancies/:id/apply", name: "candidate-vacancy-apply", component: () => import("../views/careers/ApplyView.vue"), meta: { title: "Apply" } },
      { path: "applications", name: "candidate-applications", component: () => import("../views/candidate/ApplicationsView.vue"), meta: { title: "My applications" } },
      { path: "applications/:id", name: "candidate-application", component: () => import("../views/candidate/ApplicationDetailView.vue"), meta: { title: "Application" } },
      { path: "profile", name: "candidate-profile", component: () => import("../views/candidate/ProfileView.vue"), meta: { title: "My profile" } },
      { path: "notifications", name: "candidate-notifications", component: () => import("../views/candidate/NotificationsView.vue"), meta: { title: "Notifications" } },
      { path: "settings", name: "candidate-settings", component: () => import("../views/candidate/SettingsView.vue"), meta: { title: "Account settings" } },
    ],
  },

  // ── Auth ──
  { path: "/login", name: "login", component: () => import("../views/auth/LoginView.vue"), meta: { footer: true, guest: true, layout: "bare" } },
  { path: "/register", name: "register", component: () => import("../views/auth/RegisterView.vue"), meta: { footer: true, guest: true, layout: "bare" } },
  { path: "/careers/register", name: "candidate-register", component: () => import("../views/auth/RegisterView.vue"), meta: { footer: true, guest: true, layout: "bare", title: "Candidate registration" } },
  { path: "/verify-email", name: "verify-email", component: () => import("../views/auth/VerifyEmailView.vue"), meta: { footer: true, guest: true, layout: "bare", title: "Confirm your email" } },
  // Not guest-only: signed-in Google users come here to add a password.
  { path: "/forgot-password", name: "forgot-password", component: () => import("../views/auth/ForgotPasswordView.vue"), meta: { footer: true, layout: "bare", title: "Forgot password" } },
  // Password reset now uses a 6-digit code; old reset-link emails land on the new page.
  { path: "/reset-password", redirect: { name: "forgot-password", query: { expired: "1" } } },
  { path: "/auth/google", name: "google-callback", component: () => import("../views/auth/GoogleCallbackView.vue"), meta: { layout: "bare", title: "Signing in" } },

  // ── Admin Portal (Stage 1: sign-in page only, no authentication yet) ──
  { path: "/admin/login", name: "admin-login", component: () => import("../views/platform/AdminLoginView.vue"), meta: { footer: true, layout: "bare", title: "Admin Portal" } },
  { path: "/admin/forgot-password", name: "admin-forgot-password", component: () => import("../views/platform/AdminPasswordRecoveryView.vue"), meta: { footer: true, layout: "bare", title: "Recover Admin Portal access" } },
  // A new administrator sets their password from the onboarding email (token in the link).
  { path: "/admin/onboarding", name: "admin-onboarding", component: () => import("../views/platform/AdminOnboardingView.vue"), meta: { footer: true, layout: "bare", title: "Admin Portal onboarding" } },

  // Owner Control Room and admin workspace: only with a platform session (two-factor done).
  { path: "/owner", component: () => import("../layouts/PlatformLayout.vue"), meta: { platform: "owner", layout: "platform" }, children: platformChildren("owner") },
  { path: "/admin", component: () => import("../layouts/PlatformLayout.vue"), meta: { platform: "admin", layout: "platform" }, children: platformChildren("admin") },

  // ── Vendor workspace ──
  { path: "/vendor/setup", name: "vendor-setup", component: () => import("../views/vendor/SetupView.vue"), meta: { auth: true, role: "VENDOR", layout: "bare" } },
  // The business owner (VENDOR) or business staff (any account with a chosen business).
  // perm: the business permissions that open the page; owner: owner-only page.
  {
    path: "/vendor",
    component: () => import("../layouts/VendorLayout.vue"),
    meta: { auth: true, workspace: true, layout: "vendor", needsShop: true },
    children: [
      { path: "", name: "vendor-home", component: () => import("../views/vendor/OverviewView.vue"), meta: { title: "Overview", perm: ["stats.view"] } },
      { path: "orders", name: "vendor-orders", component: () => import("../views/vendor/OrdersView.vue"), meta: { title: "Orders", perm: ["orders.view", "orders.manage"] } },
      { path: "orders/:id(\\d+)/documents/:type", name: "vendor-order-document", component: () => import("../views/documents/OrderDocumentView.vue"), props: { audience: "vendor" }, meta: { title: "Order document", perm: ["orders.view", "orders.manage"] } },
      { path: "reports", name: "vendor-reports", component: () => import("../views/vendor/SalesReportView.vue"), meta: { title: "Sales report", perm: ["stats.view"] } },
      { path: "orders/:id(\\d+)/record", name: "vendor-order-record", component: () => import("../views/vendor/OrderRecordView.vue"), meta: { title: "Order record", perm: ["orders.view", "orders.manage"] } },
      { path: "menu", name: "vendor-menu", component: () => import("../views/vendor/MenuView.vue"), meta: { title: "Items", perm: ["menu.manage"] } },
      { path: "reviews", name: "vendor-reviews", component: () => import("../views/vendor/ReviewsView.vue"), meta: { title: "Reviews", perm: ["reviews.reply"] } },
      { path: "promotions", name: "vendor-promos", component: () => import("../views/vendor/PromosView.vue"), meta: { title: "Promotions", perm: ["promos.manage"] } },
      { path: "settings", name: "vendor-settings", component: () => import("../views/vendor/SettingsView.vue"), meta: { title: "Shop settings", perm: ["profile.manage"] } },
      { path: "team", name: "vendor-team", component: () => import("../views/vendor/TeamView.vue"), meta: { title: "Team", owner: true } },
      { path: "support", name: "vendor-support", component: () => import("../views/support/SupportCasesView.vue"), props: { vendor: true }, meta: { title: "Support" } },
      // The signed-in person's own account (owner or team member): open to everyone in the workspace.
      { path: "account", name: "vendor-account", component: () => import("../views/vendor/AccountView.vue"), meta: { title: "My account" } },
      { path: "welcome", name: "vendor-staff-home", component: () => import("../views/vendor/StaffHomeView.vue"), meta: { title: "Workspace" } },
    ],
  },

  { path: "/:pathMatch(.*)*", name: "not-found", component: () => import("../views/NotFoundView.vue") },
];

// DESIGN PREVIEW (never in a production build): Vendor Workspace visual exploration at /design-preview,
// only on a dev server started with VITE_DESIGN_PREVIEW=1. Remove these lines and src/design-preview/ to take it out.
if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_PREVIEW === "1") routes.splice(-1, 0, ...(await import("../design-preview/routes.js")).default);

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(to, from, saved) {
    if (saved) return saved;
    if (to.hash) return { el: to.hash, top: 90, behavior: "smooth" };
    if (to.path === from.path) return false;
    return { top: 0 };
  },
});

router.beforeEach(async (to) => {
  // ── Admin Portal: its own session, separate from the shop login ──
  const portal = to.matched.find((r) => r.meta.platform)?.meta.platform;
  if (portal) {
    const platform = usePlatformStore();
    if (!platform.token) return { name: "admin-login" };
    // Permissions can change while someone is signed in (the owner adds or removes a
    // responsibility): reload them at most every 30 seconds while moving around the portal.
    // First load: wait for it. Later refreshes run in the background so a page change doesn't
    // wait for an extra round trip; this only updates menus and labels, because the server
    // re-checks the session and permissions on every request anyway. An ended session is
    // still caught: loadMe clears it (401/403) and the next navigation goes to sign-in.
    if (!platform.me) {
      try {
        await platform.loadMe();
      } catch {
        return { name: "admin-login", query: { notice: "expired" } };
      }
    } else if (platform.meAge() > 30000) {
      platform.loadMe().catch(() => {});
    }
    if (!platform.me) return { name: "admin-login" };
    // Each role has its own workspace.
    if (portal === "owner" && !platform.isOwner) return { path: "/admin" };
    if (portal === "admin" && platform.isOwner) return { path: "/owner" };
    return true;
  }

  const auth = useAuthStore();

  const shop = useShopStore();
  const staffMode = auth.isAuthenticated && !!shop.businessId;

  if (to.meta.guest && auth.isAuthenticated) {
    if (auth.user?.role === "CANDIDATE") return { name: "candidate-dashboard" };
    return auth.isVendor ? { name: "vendor-home" } : { name: "home" };
  }
  if (to.meta.auth && !auth.isAuthenticated) {
    return { name: "login", query: { redirect: to.fullPath } };
  }
  // Vendors live in their workspace; the storefront is for customers.
  if (to.meta.customer && auth.isVendor && !to.query.preview) {
    return { name: "vendor-home" };
  }
  if (to.meta.customer && auth.user?.role === "CANDIDATE" && !to.query.preview) {
    return { name: "candidate-dashboard" };
  }
  if (to.meta.role && auth.user?.role !== to.meta.role) {
    if (auth.user?.role === "CANDIDATE") return { name: "candidate-dashboard" };
    return auth.isVendor ? { name: "vendor-home" } : { name: "home" };
  }
  if (auth.user?.role === "CANDIDATE" && to.matched.some((r) => r.path.startsWith("/business"))) {
    return { name: "candidate-dashboard" };
  }
  // Signed-in candidates stay inside their portal: the public careers pages open there instead.
  if (auth.user?.role === "CANDIDATE") {
    const inPortal = { careers: "candidate-vacancies", vacancy: "candidate-vacancy", "vacancy-apply": "candidate-vacancy-apply" }[to.name];
    if (inPortal) return { name: inPortal, params: to.params, query: to.query, hash: to.hash };
  }
  // The business workspace: its owner, or staff who picked a business on /business.
  if (to.matched.some((r) => r.meta.workspace) && !auth.isVendor && !staffMode) {
    return { name: "my-businesses" };
  }

  if ((auth.isVendor || staffMode) && to.matched.some((r) => r.meta.needsShop)) {
    try {
      const profile = await shop.load();
      if (!profile) return staffMode ? { name: "my-businesses" } : { name: "vendor-setup" };
    } catch {
      // No longer on that team (removed or suspended): back to the list of businesses.
      if (staffMode) {
        shop.actAs("");
        return { name: "my-businesses", query: { notice: "left" } };
      }
      /* let the page show its own error */
    }
    // Pages the staff member's permissions don't open.
    if (to.meta.owner && !shop.can()) return { name: "vendor-staff-home" };
    if (to.meta.perm && !shop.can(...to.meta.perm)) return to.name === "vendor-staff-home" ? true : { name: "vendor-staff-home" };
  }
  if (to.name === "vendor-setup") {
    const profile = await shop.load().catch(() => null);
    if (profile) return { name: "vendor-home" };
  }
});

router.afterEach((to) => {
  const t = to.meta.title;
  document.title = t ? `${t} · IsokoHub` : "IsokoHub · Local marketplace";
});

export default router;
