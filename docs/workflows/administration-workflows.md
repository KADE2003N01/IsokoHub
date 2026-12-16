# Platform administration workflows

| | |
|---|---|
| **Status** | Target workflows (Proposed unless marked), 2026-12-09 |
| **Template** | As in [customer-workflows.md](customer-workflows.md) |
| **Roles and permissions** | [user-roles-and-permissions.md](../requirements/user-roles-and-permissions.md) §4, §7–§8 |

CampusBite has **no** platform administration ([assessment](../assessment/existing-workflows.md#3-platform-administration)). Everything here is new.

Every workflow in this document runs in the **platform context**. Every sensitive step produces an audit entry (Confirmed). Step-up, reasons and second factors mentioned below are **proposals pending owner approval** (roles §7, FR-ACC-06); if they aren't approved, the step proceeds with the existing authentication and the audit entry.

---

## WF-ADM-01 Bootstrap the platform owner

- **Actors:** infrastructure maintainer; the intended owner.
- **Preconditions:** no owner exists. The intended owner has a verified account (with a second factor enrolled, if FR-ACC-06 is approved).
- **Main steps:**
  1. The maintainer runs the one-time server command (not an API) with the owner's account email.
  2. The command checks that no owner exists, records the owner (proposed: a `PlatformOwner` singleton row) and writes an audit entry.
- **Failures:** an owner already exists → refuse (BR-ADM-06); account not verified → refuse.
- **Final state:** exactly one owner.
- **AC:**
  - A second run fails.
  - A second owner can't be created by any route (BR-ADM-01; proposed mechanism: database singleton).
  - No HTTP route can create an owner.

## WF-ADM-02 Appoint, change and remove platform staff

- **Actors:** owner (OD-22 may allow delegation later); the staff candidate.
- **Main steps:**
  1. The owner invites an account by email with a permission profile, or individual permissions.
  2. The candidate accepts (and enrols a second factor, if FR-ACC-06 is approved).
  3. The `PlatformStaff` record becomes active.
- **Alternatives:** change permissions; suspend; remove; re-send or revoke the invitation.
- **Failures:**
  - Self-targeting is refused (R-P2).
  - Targeting the owner is refused (R-P3).
  - A non-owner attempting this is refused (R-P1).
- **Data:** `PlatformStaff`, `PlatformStaffPermission`, `PlatformInvitation`, `AuditLog`.
- **Notifications:** to the staff member on every change.
- **AC:**
  - A revoked permission is denied on the next request.
  - A removed staff member's platform sessions or context end immediately.

## WF-ADM-03 Review business applications

- **Permissions:** `platform.applications.view`, `.review`, `.decide`.
- **Main steps:**
  1. The reviewer opens the queue (filters: status, age, capacity, category) and takes an application (assignment).
  2. They check the identity and business evidence (signed-URL document viewing, logged), and representative authority if applicable.
  3. They record a verification result per document.
  4. They decide:
     - **Approve:** triggers WF-BIZ-02. The decision records whether a representative's authority is verified. Refused if the applicant hasn't accepted the seller agreement version required at approval (BR-LEG-02).
     - **Reject:** a reason is required.
     - **Request information:** a message to the applicant; status `INFO_REQUESTED`.
- **Failures:**
  - Conflict of interest is refused (BR-APP-05).
  - The application changed meanwhile → 409.
  - Duplicate or suspected repeat applicant → flag (OD-01).
- **Data:** `BusinessApplication`, `ApplicationDocument`, `ApplicationReview` (decisions and notes), `AuditLog`.
- **Notifications:** applicant emailed on information requests and decisions.
- **AC:**
  - Approval and business creation are atomic.
  - Every document view is logged.
  - Rejected applicants see the reason.

## WF-ADM-04 Verify representative authority and ownership changes

- **Permissions:** `platform.applications.review` / `.decide` (or `platform.businesses.intervene` for existing businesses).
- **Main steps:** review an authority document or an ownership-transfer request for an existing business; approve (membership upgraded to owner-level, or ownership swapped) or reject.
- **AC:** BR-OWN-01 to 06 hold after every outcome.

## WF-ADM-05 Suspend or reinstate a user or business

- **Permissions:** `platform.users.suspend` / `.reinstate`, `platform.businesses.suspend` / `.reinstate`.
- **Main steps:**
  1. Choose the target and enter a reason, plus a linked case if any.
  2. Confirm with step-up.
  3. Effects are applied:
     - **User:** `token_version` bumped; sessions revoked.
     - **Business:** hidden; checkout blocked; workspace read-only.
  4. The target is notified (BR-DP-01).
- **Alternatives:** suspend with notification withheld (a recorded investigation exception).
- **Failures:** target is the owner → refused; target is the actor → refused.
- **AC:**
  - A suspended user's existing access token stops working on its next request.
  - Active orders follow BR-DP-02.

## WF-ADM-06 Manage categories and attributes

- **Permissions:** `platform.categories.manage`.
- **Main steps:** create, rename, move or deactivate categories; define attributes per category (type, required, options); set display order.
- **Failures:** deactivating a category with published listings (BR-CAT-03); circular move.
- **AC:**
  - The tree stays acyclic.
  - Listings reference only active leaf categories for new publications.

## WF-ADM-07 Moderate listings and reviews

- **Permissions:** `platform.listings.moderate`, `platform.reviews.moderate`.
- **Main steps:** a queue of reported items; hide or restore with a reason; notify the business or author; link to a case if any.
- **AC:**
  - Hidden content disappears from public endpoints immediately.
  - Business ratings are recomputed (BR-REV-05).

## WF-ADM-08 Order and payment intervention

- **Permissions:** `platform.orders.view` / `.intervene`, `platform.payments.view`, `platform.refunds.approve`.
- **Main steps:**
  1. Inspect an order with its transactions and history.
  2. Cancel it (any refund per OD-07), approve a pending refund, or resolve a `REVIEW_REQUIRED` payment.
  3. The business is notified.
- **AC:**
  - Interventions appear in the order timeline with "IsokoHub" as the actor (roles §8).
  - Money state still changes only through provider events (BR-PAY-01).

## WF-ADM-09 Handle platform cases

See [support-and-disputes.md WF-SUP-04 and 05](support-and-disputes.md).

## WF-ADM-10 Review the audit log

- **Permissions:** `platform.audit.view`. Staff-activity scope is owner-only (roles §4.3).
- **Main steps:** filter by actor, capacity, action, target, date; open an entry; export (owner only, Proposed).
- **AC:**
  - Entries are read-only.
  - Viewing audit entries about staff requires the owner.

## WF-ADM-11 Transfer platform ownership

- **Actors:** current owner; incoming owner (an active, verified account; with a second factor if FR-ACC-06 is approved).
- **Main steps:**
  1. The owner initiates with step-up.
  2. The incoming owner accepts with step-up.
  3. A waiting period follows (proposed: 72 h), during which the outgoing owner can cancel.
  4. An atomic switch is made.
  5. Both are notified and the transfer is audited.
- **Alternatives:** the outgoing owner becomes platform staff with chosen permissions, or leaves.
- **Failures:** acceptance window expires; cancellation; incoming account suspended.
- **AC:** at no moment are there zero or two owners (BR-ADM-01).

## WF-ADM-12 Recover lost owner access

- **Main steps:**
  1. Normal recovery first: password reset, second-factor recovery codes.
  2. If that fails, the break-glass procedure: identity and legal proof are presented to the infrastructure maintainer, who runs the reassign-owner command. It writes the audit entry and notifies the previous owner's email.
- **Details:** **OD-17**.
- **AC:**
  - The procedure is documented, tested in staging, and unavailable over HTTP.

## WF-ADM-13 Platform settings

- **Permissions:** `platform.settings.manage`; some settings owner-only.
- **Settings:** order auto-cancel time, reservation window, review edit window, invitation expiry, email templates' sender details, emergency "pause new orders".
- **AC:** every change is audited with its old and new values.
