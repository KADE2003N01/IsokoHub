// DESIGN PREVIEW ONLY. Routes of the Vendor Workspace visual exploration.
// Registered by router/index.js only on a development server started with VITE_DESIGN_PREVIEW=1
// (import.meta.env.DEV), so a production build and an ordinary dev server contain none of these screens. To remove the exploration entirely, delete
// this folder and the three marked lines in router/index.js.
const page = (name, title, extra = {}) => ({ meta: { title, layout: "bare", designPreview: true, ...extra }, name: `pv-${name}` });

export default [
  { path: "/design-preview", component: () => import("./pages/PvIndex.vue"), ...page("index", "Vendor Workspace design preview") },
  {
    path: "/design-preview/vendor",
    component: () => import("./PvLayout.vue"),
    meta: { layout: "bare", designPreview: true },
    children: [
      { path: "", component: () => import("./pages/PvOverview.vue"), ...page("today", "Today", { lede: "What needs you now, and how the day is going." }) },
      { path: "orders", component: () => import("./pages/PvOrders.vue"), ...page("orders", "Orders") },
      { path: "items", component: () => import("./pages/PvItems.vue"), ...page("items", "Items", { lede: "Products, services and food you offer." }) },
      { path: "reviews", component: () => import("./pages/PvReviews.vue"), ...page("reviews", "Reviews") },
      { path: "promotions", component: () => import("./pages/PvPromotions.vue"), ...page("promotions", "Promotions") },
      { path: "settings", component: () => import("./pages/PvSettings.vue"), ...page("settings", "Shop settings") },
      { path: "team", component: () => import("./pages/PvTeam.vue"), ...page("team", "Team", { lede: "Who works with you, and what each person can do." }) },
      { path: "support", component: () => import("./pages/PvSupport.vue"), ...page("support", "Support") },
      { path: "account", component: () => import("./pages/PvAccount.vue"), ...page("account", "My account") },
      { path: "states", component: () => import("./pages/PvStates.vue"), ...page("states", "Dialogs & states", { eyebrow: "Design preview", lede: "The shared pieces every page uses." }) },
    ],
  },
];
