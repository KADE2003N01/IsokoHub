# Business rules

| | |
|---|---|
| **Status** | Draft for owner review, 2026-12-09 |
| **Labels** | As defined in [product-requirements.md](product-requirements.md#labels-used-in-all-planning-documents). Unlabelled rules are **[Proposed]**. |
| **Roles** | [user-roles-and-permissions.md](user-roles-and-permissions.md) |

Rule IDs (`BR-…`) are stable and cited by workflows and tests. *CB:* notes record how CampusBite behaves today, where that differs.

## 1. Registration and identity (BR-ID)

| ID | Rule |
|---|---|
| BR-ID-01 | **[Confirmed]** Email addresses are unique, case-insensitive and stored normalised. *CB: already true (`utils/validation.js:17`).* |
| BR-ID-02 | **[Confirmed]** An unverified account can't buy, apply, accept invitations or act in any business or platform context |
| BR-ID-03 | **[Confirmed]** Self-registration only ever creates a plain account. *CB: the client chose `VENDOR` (TL-03); this is removed.* |
| BR-ID-04 | A Google sign-in links to an existing account only if Google has verified the email. *CB: already true.* |
| BR-ID-05 | Changing the account email requires verifying the new address and notifies the old one |
| BR-ID-06 | Phone numbers are validated in E.164 format, with Rwandan local formats accepted for input (A-01) |
| BR-ID-07 | A suspended account loses all sessions immediately. Reinstatement doesn't restore old sessions. |
| BR-ID-08 | Account deletion anonymises personal data but keeps order, payment, case and audit records that must be retained (OD-09) |

## 2. Business applications and approval (BR-APP)

| ID | Rule |
|---|---|
| BR-APP-01 | **[Confirmed]** Only a verified, active account can apply |
| BR-APP-02 | **[Confirmed]** The applicant declares a capacity: `OWNER` or `REPRESENTATIVE`. A representative must identify the owner and upload proof of authority. |
| BR-APP-03 | Application states: `DRAFT → SUBMITTED → UNDER_REVIEW → (INFO_REQUESTED ↔ SUBMITTED) → APPROVED / REJECTED`; also `WITHDRAWN` by the applicant before a decision |
| BR-APP-04 | Required evidence comes from the configured document types per capacity and business type (OD-06). An application can't be submitted with required documents missing. |
| BR-APP-05 | A reviewer can't decide an application they submitted, or one for a business they are a member of (conflict of interest) |
| BR-APP-06 | Rejection requires a reason shown to the applicant. Re-application is allowed after rejection (cool-down configurable, default none). |
| BR-APP-07 | Approval creates the `Business` (status `ACTIVE`), its primary location, and the applicant's membership: `OWNER`, or `REPRESENTATIVE` with `authority_verified` as decided. Everything happens in one transaction. |
| BR-APP-08 | One open application per applicant per declared business registration number, so duplicate applications are blocked |
| BR-APP-09 | Whether an applicant may hold more than one approved business is **OD-01**. Until decided, a second application by an existing owner is flagged for manual review rather than blocked. |
| BR-APP-10 | Evidence documents are private, readable only by the applicant and platform staff with `platform.applications.*`, and retained per OD-09 |

## 3. Business ownership and representatives (BR-OWN)

| ID | Rule |
|---|---|
| BR-OWN-01 | **[Confirmed]** A representative receives owner-level privileges only after their authority is verified by the platform |
| BR-OWN-02 | Every business that can trade (be opened, publish listings or appear in the storefront) has at least one active owner-level membership (`OWNER` or verified `REPRESENTATIVE`). A business approved with only an unverified representative is created hidden and can't open or publish until that authority is verified or an `OWNER` joins (WF-BIZ-02). |
| BR-OWN-03 | A representative can't remove, suspend or change an `OWNER` membership, or transfer ownership |
| BR-OWN-04 | If the actual owner later claims the business (they register and prove ownership), the platform verifies it and adds an `OWNER` membership. The representative's authority continues unless the owner revokes it. |
| BR-OWN-05 | Ownership transfer between people requires platform review and new identity evidence for the incoming owner (OD-06) |
| BR-OWN-06 | Ownership disputes freeze owner-only actions for the business until a platform decision. Ordinary operations continue. |
| BR-OWN-07 | Changes to legal identity fields (registered name, registration number, owner identity) after approval go to platform re-review. Display fields (trading name, description, images) don't. |

## 4. Business staff and permissions (BR-STF)

| ID | Rule |
|---|---|
| BR-STF-01 | **[Confirmed]** Employees use their own accounts; shared credentials are prohibited |
| BR-STF-02 | Invitations: one pending per email per business; default expiry 7 days; accepted only by a verified account with the invited email |
| BR-STF-03 | A member can't change their own permissions, and can only grant permissions they hold (R-B1) |
| BR-STF-04 | Removing or suspending a member takes effect on that member's next request and closes their live connections for the business |
| BR-STF-05 | Actions by members are attributed to the individual member, never just "the business" |
| BR-STF-06 | A member of several businesses always acts in exactly one business context per request |
| BR-STF-07 | When the business is suspended, members keep read-only access plus the allowed finishing actions (roles §9). When it is closed, members lose access to its workspace. |

## 5. Listings and categories (BR-CAT)

| ID | Rule |
|---|---|
| BR-CAT-01 | Platform administrators maintain the category tree. Listings attach only to **leaf** categories that are active. |
| BR-CAT-02 | Category attribute definitions (name, type, required, allowed values) validate a listing's attributes. Changing a definition doesn't invalidate published listings; they are flagged for update instead. |
| BR-CAT-03 | A category can be deactivated only if it has no published listings, or after they are moved |
| BR-CAT-04 | Listing type is `PRODUCT` or `SERVICE`. Services have no shipping and no stock unless capacity-limited (OD-14). |
| BR-CAT-05 | A listing has at least one variant. Prices are positive integers in minor units with a currency (RWF has no minor unit, so 1 = 1 RWF). |
| BR-CAT-06 | Lifecycle: `DRAFT → PUBLISHED ⇄ UNPUBLISHED → ARCHIVED`. Publishing needs `listings.publish`, at least one image (Proposed), the required attributes, and an active business. |
| BR-CAT-07 | Listings referenced by orders are never hard-deleted; they are archived. *CB: archive pattern exists (`routes/vendor.js:180`).* |
| BR-CAT-08 | Platform moderation (`HIDDEN_BY_PLATFORM`) overrides business visibility and can only be lifted by the platform |
| BR-CAT-09 | Prohibited items policy (what can't be sold) is configured as content guidelines. Moderators enforce it; there is no automated detection in the first release. |

## 6. Inventory and availability (BR-INV)

| ID | Rule |
|---|---|
| BR-INV-01 | A stock-tracked variant can't be sold beyond `on_hand − reserved` |
| BR-INV-02 | Checkout reserves stock. The reservation expires (proposed: 15 minutes) if payment isn't confirmed, and stock is released. |
| BR-INV-03 | Stock is decremented when the order is placed. Cancelling before fulfilment restocks automatically; returns after fulfilment restock only when the business confirms (OD-07). |
| BR-INV-04 | Manual stock adjustments record who, why and how much |
| BR-INV-05 | A paused business, or an open business outside its hours, can still be browsed. Ordering while closed is allowed only if the business permits scheduled orders [Proposed]; otherwise checkout refuses. |
| BR-INV-06 | Hours are evaluated in the business's time zone (default `Africa/Kigali`), on the server, for decisions. Clients display them but never decide. *CB: client used browser time (TL-19).* |

## 7. Shopping and checkout (BR-CHK)

| ID | Rule |
|---|---|
| BR-CHK-01 | **[Confirmed]** A cart can contain items from several businesses. *CB: one shop only.* |
| BR-CHK-02 | The cart is stored on the server for signed-in customers. A visitor's cart is local and merges on sign-in. |
| BR-CHK-03 | Checkout re-reads every price, availability flag, stock level, promotion and business status on the server. Any change is shown to the customer before they confirm. |
| BR-CHK-04 | **[Confirmed]** Checkout produces **one order per business** |
| BR-CHK-05 | Fulfilment method and details are chosen per business order, from what that business offers |
| BR-CHK-06 | Business promotion codes apply only to that business's order. Platform promotions are OD-15. |
| BR-CHK-07 | Checkout submission is idempotent (an idempotency key), so double submission never creates duplicate orders or payments |
| BR-CHK-08 | Quantity limits per line are configurable per listing (default 99) |
| BR-CHK-09 | A business can't buy from itself through its own members' accounts: self-purchases are flagged, not blocked [Proposed]. Members can still be customers of other businesses. |

## 8. Orders and fulfilment (BR-ORD)

| ID | Rule |
|---|---|
| BR-ORD-01 | Order states and allowed transitions are defined in [marketplace-and-orders.md §3](../workflows/marketplace-and-orders.md#3-order-lifecycle). Any other transition is refused. |
| BR-ORD-02 | State changes use conditional updates (the expected current state). Conflicts return 409. *CB pattern, kept.* |
| BR-ORD-03 | **[Proposed policy, OD-07]** Customer cancellation is free while the order is `PLACED` (not yet confirmed). Afterwards it is a cancellation **request**, decided by the business under policy (OD-07). |
| BR-ORD-04 | A business cancellation requires a reason. **[Proposed policy, OD-07]** Paid amounts are refunded automatically. |
| BR-ORD-05 | **An order can't reach `COMPLETED` unless it is paid**, or payment is recorded at fulfilment under an approved arrangement (OD-16). *CB: possible while unpaid (TL-06).* |
| BR-ORD-06 | Order lines snapshot listing title, variant label, SKU, unit price, image and category at placement |
| BR-ORD-07 | Customer contact details are visible to the business only while the order is active, plus a configurable grace period. *CB: redaction on finished orders exists.* |
| BR-ORD-08 | Pickup orders carry the business location, and the customer's chosen time if the business requires one. Pickup slot capacity is optional per business. *CB: food prep-time slots are generalised.* |
| BR-ORD-09 | Delivery is offered only when its model is decided and enabled (OD-05) |
| BR-ORD-10 | Platform intervention can cancel any order with a reason, triggering the same refund rules |
| BR-ORD-11 | Orders not confirmed by the business within a configurable time (proposed: 24 h) are cancelled automatically; any refund follows OD-07 (proposed: automatic) |

## 9. Payments and refunds (BR-PAY)

| ID | Rule |
|---|---|
| BR-PAY-01 | **[Confirmed]** Payment status changes **only** from verified provider events: an authenticated webhook plus a server-side status query. Never from a customer action. *CB: customer self-confirms (TL-02).* If OD-16 approves payment at fulfilment, a member with `orders.payment.record` records it as a separate manual method, attributed and audited, never counted as provider-confirmed. |
| BR-PAY-02 | Every attempt is a `PaymentTransaction` with an idempotency key and provider reference. Duplicate callbacks are no-ops. |
| BR-PAY-03 | Amounts are verified against the expected amount and currency. A mismatch → `REVIEW_REQUIRED`, and the order is not marked paid. |
| BR-PAY-04 | Whether payment is taken once per checkout (platform collects) or per business order (business collects) is **OD-04**. The design supports both ([database-design §6](../architecture/database-design.md#6-payments-refunds-and-payouts)). |
| BR-PAY-05 | Unpaid orders expire after the reservation window and are cancelled automatically |
| BR-PAY-06 | Refund requests record amount, reason, requester and linked case or order. A refund can't exceed the captured amount minus earlier refunds. |
| BR-PAY-07 | Who approves which refunds (business, platform, thresholds, time limits) is **OD-07**. The design includes a configurable approval step. |
| BR-PAY-08 | A refund is complete only when the provider confirms it. Failed refunds go to a platform finance queue. |
| BR-PAY-09 | Commission, fees and payouts: **OD-04**. No payout is executed in the first release unless that decision is made. |
| BR-PAY-10 | The sandbox payment adapter is refused at start-up when `NODE_ENV=production` |

## 10. Reviews and promotions (BR-REV)

| ID | Rule |
|---|---|
| BR-REV-01 | One review per completed order per business. Only the ordering customer can write it. *CB: same.* |
| BR-REV-02 | Reviews can be edited by their author within a window (proposed: 14 days). Edits are versioned. |
| BR-REV-03 | One public reply per review, from members with `reviews.reply` |
| BR-REV-04 | Reported reviews stay visible until a moderator hides them. Hiding requires a reason and is audited. Businesses can't delete reviews. |
| BR-REV-05 | Business ratings are recalculated from visible reviews only |
| BR-REV-06 | Promotions belong to a business; types are percentage (1–90%) or fixed amount; there are minimum spend, total-use limit, per-customer limit and validity window |
| BR-REV-07 | A promotion use is claimed atomically at order placement and released if the order is cancelled before fulfilment, **whoever cancels**. *CB: only customer cancel released it (TL-13).* |
| BR-REV-08 | Expiry is checked inside the claiming transaction |

## 11. Customer reports and disputes (BR-SUP)

| ID | Rule |
|---|---|
| BR-SUP-01 | **[Confirmed]** A report is addressed to the vendor, IsokoHub or both. "Both" creates **one** case with two recipient assignments. |
| BR-SUP-02 | **[Confirmed]** The original report and evidence are immutable once submitted. Corrections are added as new messages. |
| BR-SUP-03 | A case about an order can be opened only by that order's customer. General platform reports (for example about a listing) can be opened by any verified customer. |
| BR-SUP-04 | A vendor recipient sees the original report, and the messages in its own thread with the customer. It never sees the platform thread or platform internal notes. |
| BR-SUP-05 | Platform staff with `platform.cases.view` see all threads in a case, including vendor-customer messages, for investigation. Access is audited. Business internal notes are not threads and stay private to the business (BR-SUP-06). |
| BR-SUP-06 | Internal notes are visible only within the authoring side (business members with `cases.view`, or platform staff) |
| BR-SUP-07 | Escalation adds a platform recipient to the existing case (never a new case). Who can escalate: the customer (after the vendor responds, or after the response target OD-23 passes), the vendor, or platform staff. |
| BR-SUP-08 | Escalating to the owner requires `platform.cases.escalate_owner` and a reason. The owner is a participant, not the assignee of routine cases. |
| BR-SUP-09 | Each recipient assignment has its own status (`OPEN`, `IN_PROGRESS`, `AWAITING_CUSTOMER`, `RESOLVED`, `CLOSED`). The case is resolved when every assignment is resolved. |
| BR-SUP-10 | Actions taken because of a case (refund, suspension, review removal, listing hide) link to the case and are audited |
| BR-SUP-11 | A customer can reopen a resolved case within a window (proposed: 14 days). After that, a new linked case is created. |
| BR-SUP-12 | A report about a suspended or closed business still reaches IsokoHub. The vendor assignment is skipped, with a note. |

## 12. Platform administration (BR-ADM)

| ID | Rule |
|---|---|
| BR-ADM-01 | **[Confirmed]** Exactly one platform owner at all times. **[Proposed mechanism, to be validated]:** a database singleton plus transactional transfer logic ([authorization-design §4](../architecture/authorization-design.md#4-platform-owner-mechanics)). |
| BR-ADM-02 | **[Confirmed]** Staff can't self-grant or self-promote, and can't affect the owner (roles R-P1 to R-P3) |
| BR-ADM-03 | **[Confirmed]** Sensitive actions and platform interventions are audited. **[Proposed]** They also require a reason and step-up re-authentication (roles §7). |
| BR-ADM-04 | Audit entries are append-only. No API updates or deletes them. Retention: OD-09. |
| BR-ADM-05 | Platform staff can't act on cases, applications or orders in which they are personally involved (as customer, member or applicant) |
| BR-ADM-06 | The bootstrap owner is created by a one-time server command (not an API) that refuses to run if an owner exists |

## 13. Suspension and data protection (BR-DP)

| ID | Rule |
|---|---|
| BR-DP-01 | Suspending a user or business requires a reason, notifies the affected party (unless that would harm an investigation, which is a recorded exception), and is reversible |
| BR-DP-02 | A suspended business's active orders: the business may still complete or cancel them; new orders are blocked; customers are notified [Proposed] |
| BR-DP-03 | Personal data is shown only to parties with a need: business sees customer contact for active orders; reviewers show first name and initial (*CB, kept*) |
| BR-DP-04 | Data export on request (account, orders, reviews, cases) [Proposed]; deletion follows BR-ID-08 |
| BR-DP-05 | Evidence and identity documents are never public; access is via short-lived signed URLs and is logged |

## 14. Conflicts and exceptional situations

| Situation | Handling |
|---|---|
| A business is suspended with paid, unfulfilled orders | BR-DP-02. Platform may cancel and refund through intervention (BR-ORD-10). |
| A payment is confirmed **after** an order auto-expired | The transaction is recorded. The order isn't revived automatically; a refund is raised for finance review (proposed: automatic, pending OD-07). |
| Two customers race for the last unit | The reservation is atomic; the second customer gets "no longer available" at checkout |
| A vendor never answers a case | The customer escalates after the response target (OD-23); the platform recipient is added |
| A representative's authority is revoked by the owner | The representative's membership is downgraded to `MEMBER` with no permissions, then reviewed by the owner |
| The last owner-level member loses access (death, lost account) | A platform case. Verified identity and ownership evidence are required to restore owner-level access (OD-06). |
| A platform staff member is also a customer in a case | Excluded from handling it (BR-ADM-05) |
| The owner is unavailable | Platform continues on granted permissions. Owner-only actions wait. Break-glass per OD-17. |
| Category removed while listings exist | BR-CAT-03 |

## 15. Rules awaiting decisions

| Rule area | Decision |
|---|---|
| Owning several businesses (BR-APP-09) | OD-01 |
| Verification evidence (BR-APP-04, BR-OWN-05) | OD-06 |
| Refund approval and limits (BR-ORD-03, BR-PAY-07) | OD-07 |
| Payment collection model, commission, payouts (BR-PAY-04, BR-PAY-09) | OD-04 |
| Cash or pay at fulfilment (BR-ORD-05) | OD-16 |
| Delivery (BR-ORD-09) | OD-05 |
| Retention periods (BR-ID-08, BR-ADM-04) | OD-09 |
| Response targets (BR-SUP-07) | OD-23 |
| Agreement acceptance points and renewal (BR-LEG-01 to 04) | OD-24 |
| Platform promotions (BR-CHK-06) | OD-15 |

## 16. Legal agreements (BR-LEG)

Mechanism only; no legal wording or statutory obligation is defined here (FR-LEG-05).

| ID | Rule |
|---|---|
| BR-LEG-01 | The server refuses an action that the approved policy gates on an agreement until the current required version is accepted. Default until OD-24: customer Terms at registration (including Google sign-up). |
| BR-LEG-02 | An application can't be submitted, and can't be approved, without acceptance of the current seller/business agreement version. Default until OD-24: acceptance at submission. |
| BR-LEG-03 | Acceptances are append-only records of document type, version, timestamp and account (and application or business where relevant). They are never edited; retention follows OD-09. |
| BR-LEG-04 | Publishing a new agreement version doesn't silently re-accept for anyone. Whether and when renewed acceptance is required is OD-24. |
