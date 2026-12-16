// Admin Portal API: /api/v1/platform/...
//   /auth/...    sign-in, two-factor, session, recovery codes   (routes/platform/auth.js)
//   /admins/...  owner-only administrator management             (routes/platform/admins.js)
//   /customers, /businesses, /owner, /overview, /orders, /payments, /analytics, /audit,
//   /security/login-2fa (owner: sign-in two-factor policies, routes/platform/loginPolicy.js),
//   /settings, /marketplace, /support, /recruitment, /website, /operations (Owner Control Room): see each file. Every route checks the
//   session (guard.js) and every service checks role + effective permission (actors.js).
// Every answer is Cache-Control: no-store: setup keys, QR codes, recovery codes and PINs pass here.
import { Router } from "express";
import authRoutes from "./auth.js";
import adminRoutes from "./admins.js";
import customerRoutes from "./customers.js";
import businessRoutes from "./businesses.js";
import ownerRoutes from "./owner.js";
import insightRoutes from "./insights.js";
import marketplaceRoutes from "./marketplace.js";
import supportRoutes from "./support.js";
import recruitmentRoutes from "./recruitment.js";
import collectionRoutes from "./collections.js";
import websiteRoutes from "./website.js";
import notificationRoutes from "./notifications.js";
import operationsRoutes from "./operations.js";
import loginPolicyRoutes from "./loginPolicy.js";
import presenceRoutes from "./presence.js";

const router = Router();
router.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
router.use(authRoutes);
router.use(adminRoutes);
router.use(customerRoutes);
router.use(businessRoutes);
router.use(ownerRoutes);
router.use(insightRoutes);
router.use(marketplaceRoutes);
router.use(supportRoutes);
router.use(recruitmentRoutes);
router.use(collectionRoutes);
router.use(websiteRoutes);
router.use(notificationRoutes);
router.use(operationsRoutes);
router.use(loginPolicyRoutes);
router.use(presenceRoutes);

export default router;
