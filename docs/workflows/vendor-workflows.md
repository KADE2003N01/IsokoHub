# Business (vendor) workflows

| | |
|---|---|
| **Status** | Target workflows (Proposed unless marked), 2026-12-09 |
| **Template** | As in [customer-workflows.md](customer-workflows.md) |
| **Roles and permissions** | [user-roles-and-permissions.md](../requirements/user-roles-and-permissions.md) |

"Business" replaces CampusBite's "vendor/shop". Every business workflow runs in a **business context** (`businessId`) and needs the listed business permission. Owner-level members hold all of them.

The application review side of WF-BIZ-01 is in [administration-workflows.md WF-ADM-03](administration-workflows.md).

---

## WF-BIZ-01 Apply to become a business

- **Actors:** verified account (applicant); platform reviewer.
- **Preconditions:** `ACTIVE` account; no open application for the same registration number (BR-APP-08).
- **Main steps:**
  1. The applicant starts an application and chooses capacity: **owner** or **authorised representative**.
  2. They enter business identity (legal name, registration number, type), trading name, categories, primary location, contact details, and fulfilment intentions (pickup or delivery).
  3. A representative also enters the owner's details and uploads proof of authority.
  4. The applicant uploads the required documents (OD-06); these go to private storage.
  5. They accept the current seller/business agreement version (BR-LEG-02), review and submit; the application becomes `SUBMITTED`.
- **Alternatives:** save a draft; withdraw before a decision; respond to `INFO_REQUESTED` by editing and resubmitting.
- **Failures:** missing required documents; file type or size rejected; duplicate application; possible second business (flagged for review per OD-01).
- **Permissions:** an account, but the application is its own resource.
- **Data:** `BusinessApplication`, `ApplicationDocument` → `MediaAsset` (private), `AgreementAcceptance` (seller agreement version and time).
- **Notifications:** confirmation to the applicant; new-application queue event for reviewers; outcome email.
- **Final state:** awaiting review.
- **AC:**
  - Nothing is public and no workspace exists before approval.
  - Documents are reachable only through signed links by the applicant and authorised reviewers (BR-APP-10).
  - *CB: replaces instant self-service shop creation (`POST /vendor/profile`, TL-03).*

## WF-BIZ-02 Approval outcome and first setup

- **Preconditions:** the application is `APPROVED` (WF-ADM-03).
- **Main steps:**
  1. In one transaction, the system creates the `Business` (`ACTIVE`), its primary `BusinessLocation`, and the applicant's membership (`OWNER`, or `REPRESENTATIVE` with authority verified or pending).
  2. The applicant opens the business workspace and completes setup: images, description, weekly hours, fulfilment options, pickup instructions.
  3. The business is **paused** until the owner opens it.
- **Alternatives:** a representative whose authority is still pending gets limited access, as recorded at approval (Proposed: profile and draft listings only, no staff, finance or owner-only actions). The business stays hidden and can't be opened or publish listings until the authority is verified (WF-ADM-04) or an `OWNER` joins (BR-OWN-02).
- **Final state:** an approved business, not yet selling until it has published listings and is opened.
- **AC:**
  - Approval is atomic.
  - The new owner sees the business in their context switcher.

## WF-BIZ-03 Manage business profile and settings

- **Permissions:** `business.profile.edit`, `business.settings.manage`.
- **Main steps:** edit display fields, images, hours (weekly, may cross midnight), fulfilment options, and pickup capacity (optional).
- **Alternatives:** changing **legal identity** fields creates a re-review request (BR-OWN-07). The change applies only after approval.
- **Failures:** invalid hours; image rejected.
- **Data:** `Business`, `BusinessLocation`, `BusinessHours`, `MediaAsset`.
- **AC:**
  - Partial updates are validated as a whole: hours stay consistent (fixes TL-19).
  - Old images are removed from storage when replaced (fixes TL-05).

## WF-BIZ-04 Open or pause the business

- **Permissions:** `business.status.toggle`.
- **Main steps:** set open or paused, **explicitly** (not as a toggle; TL-26), optionally with a message.
- **Final state:** while paused, the business is visible but checkout refuses its items (BR-INV-05).
- **AC:** a platform suspension overrides it, and the business can't reopen while suspended.

## WF-BIZ-05 Manage listings

- **Permissions:** `listings.manage` (drafts), `listings.publish`, `inventory.manage`.
- **Main steps:**
  1. Create a listing: type (product or service), leaf category, title, description, category attributes, images (ordered).
  2. Add variants: label, SKU, price, stock-tracked flag and quantity.
  3. Publish.
- **Alternatives:** unpublish; archive; duplicate; bulk availability change; adjust stock with a reason.
- **Failures:** missing required attributes; inactive category; no variant; business not `ACTIVE`; listing hidden by the platform (can't republish).
- **Data:** `Listing`, `ListingVariant`, `ListingMedia`, `InventoryAdjustment`.
- **Events:** `listing.published`, `listing.updated`, used for search index updates and cache invalidation.
- **AC:**
  - A published listing appears in search.
  - A listing referenced by orders can only be archived (BR-CAT-07).
  - Every stock adjustment is attributed (BR-INV-04).

## WF-BIZ-06 Receive and process orders

See [marketplace-and-orders.md WF-ORD-04 to 07](marketplace-and-orders.md). Permissions: `orders.view`, `orders.process`, `orders.cancel`.

## WF-BIZ-07 Invite and manage staff

- **Actors:** owner-level member or member with `staff.manage`; invitee.
- **Main steps:**
  1. Enter the invitee's email and choose a preset or individual permissions.
  2. The system creates an invitation (hashed token, expires in 7 days) and emails it.
  3. The invitee signs in or registers with **that email**, verifies, and accepts.
  4. The `MEMBER` membership becomes active.
- **Alternatives:** revoke a pending invitation; re-send (new token); decline; edit a member's permissions; suspend or remove a member.
- **Failures:** invitation expired, revoked or already used; email mismatch; granting a permission the inviter doesn't hold (R-B1); acting on an owner-level member without owner-level rights.
- **Data:** `BusinessInvitation`, `BusinessMembership`, `BusinessMembershipPermission`, `AuditLog`.
- **Notifications:** invitation email; "you were added", "your permissions changed" and "you were removed" notifications.
- **AC:**
  - A removed member's next request in that business context returns 403, and their live stream for that business closes (BR-STF-04).
  - A member can't edit their own permissions.

## WF-BIZ-08 Ownership and representatives

- **Main steps:**
  - **Add a representative:** an `OWNER` invites them, uploads the authority document, and the platform verifies it (WF-ADM-04).
  - **Transfer ownership:** the `OWNER` starts it (with step-up, if approved); the incoming owner accepts and submits identity evidence; the platform reviews; memberships swap atomically.
- **Failures:** representative tries to remove an `OWNER` (refused, BR-OWN-03); dispute → platform case and freeze of owner-only actions (BR-OWN-06).
- **AC:** a business that can trade has at least one owner-level member at every moment (BR-OWN-02).

## WF-BIZ-09 Promotions

- **Permissions:** `promotions.manage`.
- **Main steps:** create a code (percentage or fixed amount, minimum spend, total and per-customer limits, validity window); activate or deactivate it explicitly; view usage.
- **Failures:** duplicate code in this business; invalid values.
- **AC:**
  - Usage counts stay correct after any cancellation (BR-REV-07).
  - Usage links to the promotion by ID, not by code text (fixes TL-13).

## WF-BIZ-10 Reviews and replies

- **Permissions:** `reviews.reply`.
- **Main steps:** list reviews (filter: unreplied, low rating, with photos; paginated); reply or edit the reply; report an abusive review to the platform.
- **AC:** businesses can't delete or hide reviews (BR-REV-04).

## WF-BIZ-11 Handle customer cases

See [support-and-disputes.md WF-SUP-02 and 03](support-and-disputes.md). Permissions: `cases.view`, `cases.respond`, `cases.escalate`.

## WF-BIZ-12 Analytics and finance

- **Permissions:** `analytics.view`, `finance.view`.
- **Main steps:** sales over time, top listings, order counts and cancellation rate, average handling time, rating trend; payments and refunds for the business. Payouts depend on OD-04.
- **AC:**
  - Figures are computed with database aggregation over indexed fields (fixes TL-17).
  - Members without `finance.view` see no money figures.

## WF-BIZ-13 Switch business context

- **Main steps:** a user with several memberships picks the active business from a switcher. The URL carries the `businessId`.
- **AC:**
  - Data from one business never shows while another business is active.
  - Stores are reset on switch and on logout (fixes TL-21).
