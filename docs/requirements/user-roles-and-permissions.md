# User roles and permissions

| | |
|---|---|
| **Status** | Draft for owner review, 2026-12-09 |
| **Labels** | As defined in [product-requirements.md](product-requirements.md#labels-used-in-all-planning-documents) |
| **Technical design** | [../architecture/authorization-design.md](../architecture/authorization-design.md) |

**Today (CampusBite)** each `User` has one `role` (`STUDENT` or `VENDOR`), and a vendor owns exactly one shop ([assessment](../assessment/database-assessment.md#7-dependency-hotspots-what-touches-vendor-and-menuitem)). That model is replaced.

## 1. Model: account, capabilities, memberships

```
                         ┌─────────────────────────────┐
                         │ User account (one per person)│
                         │ verified email, status       │
                         └──────────────┬──────────────┘
         default capability             │
   ┌────────────────────────┬───────────┼────────────────────────┐
   ▼                        ▼           ▼                        ▼
 Customer             Business memberships          Platform staff record     Platform owner
 (any active,         0..n, one per business:       0..1: granular platform    0..1 (exactly one
 verified account)    OWNER / REPRESENTATIVE /      permissions granted by     account platform-wide)
                      MEMBER + business-scoped      the owner
                      permissions
```

**[Proposed] Three independent dimensions:**

1. **Account.** Every person has one account. Any active, verified account can act as a **customer**: there is no "customer role" to assign (A-04).
2. **Business memberships.** A user may hold memberships in several businesses. Each membership has a **kind** (`OWNER`, `REPRESENTATIVE`, `MEMBER`), a status and a set of **business permissions**. Those permissions only apply inside that business. Whether one person may *own* several independent businesses is **OD-01**; the model allows it, and a business rule enforces whatever is decided.
3. **Platform staff and owner.** A user may have one platform staff record carrying **platform permissions**. Exactly one user is the **platform owner**.

**[Confirmed] Separation:**
- Platform permissions never grant business permissions, and business permissions never grant platform permissions.
- A platform administrator who needs to act inside a business does so through an explicit, audited **platform intervention** using a platform permission ([§8](#8-platform-interventions-in-a-business)). They don't do it by becoming a member.

**Acting context.** Every request runs in exactly one context: **customer**, **business (`businessId`)** or **platform**. The backend decides which permissions apply from the route and the context. A business context requires an active membership; the platform context requires an active staff record or the owner ([authorization-design §3](../architecture/authorization-design.md#3-authorisation-model)).

## 2. Role definitions

| Role | How obtained | Can | Cannot | Label |
|---|---|---|---|---|
| **Visitor** | n/a | Browse public catalogue and businesses | Buy, review, report | Confirmed |
| **Customer** | Verified, active account (A-04) and any agreement acceptance the policy requires (OD-24) | Cart, checkout, orders, payments, reviews, favourites, reports, own profile | Anything business or platform | Confirmed (capability); eligibility rule: A-04 |
| **Business applicant** | Submits an application | View and edit own draft or returned application; respond to information requests | Sell; access a business workspace | Confirmed |
| **Business owner** | Application approved as owner (identity verified) → `OWNER` membership | Everything in the business, including owner-only actions (§5.3) | Platform actions; changes to legal identity without re-review | Confirmed |
| **Authorised representative** | Application as representative → `REPRESENTATIVE` membership. **Owner-level only once authority is verified**; until then limited as decided at approval. | Same as owner-level, except actions reserved to the `OWNER` kind (§5.3) | Remove or demote an `OWNER` membership; transfer ownership | Confirmed (exact limits Proposed) |
| **Business employee (member)** | Accepts an invitation → `MEMBER` membership | Exactly the business permissions granted | Grant themselves permissions; manage owner-level members | Confirmed |
| **Platform support staff** | Platform staff with a support permission profile | Handle cases and view the data needed for them | Anything outside the granted permissions | Proposed (A-07) |
| **Platform administrator** | Platform staff with broader permissions, granted by the owner | Granted platform permissions only | Grant themselves permissions; manage staff (unless OD-22 allows delegation); affect the owner | Confirmed |
| **Platform owner** | Bootstrap, then the transfer procedure | All platform permissions, plus owner-only actions (§4.3) | Act inside a business without an intervention record; bypass audit | Confirmed |

## 3. Account states

| State | Meaning |
|---|---|
| `PENDING_VERIFICATION` | Email not yet verified. Can only verify, resend, or sign out. |
| `ACTIVE` | Normal |
| `SUSPENDED` | Set by the platform with a reason. All sessions are revoked, and no context works. Business memberships remain but are inactive while the account is suspended. |
| `DEACTIVATED` | Closed at the user's request. Data is retained or anonymised per OD-09. |

Today, verification is a timestamp (`User.email_verified_at`) and there is no status ([AUTHENTICATION.md](../AUTHENTICATION.md)). A status field is **Proposed**.

## 4. Platform staff, support staff and administrators

### 4.1 Platform permissions [Proposed catalogue]

Permissions are fixed strings defined in code. Assignment is data. The UI offers **profiles** (for example *Support agent*, *Onboarding reviewer*, *Catalogue moderator*, *Finance*, *Senior administrator*) that pre-fill a set of permissions. A profile is a convenience, not a separate role.

| Area | Permissions |
|---|---|
| Users | `platform.users.view`, `platform.users.suspend`, `platform.users.reinstate` |
| Applications | `platform.applications.view`, `platform.applications.review` (request information, verify documents), `platform.applications.decide` (approve or reject) |
| Businesses | `platform.businesses.view`, `platform.businesses.suspend`, `platform.businesses.reinstate`, `platform.businesses.intervene` (§8) |
| Catalogue | `platform.categories.manage`, `platform.listings.moderate` |
| Orders and payments | `platform.orders.view`, `platform.orders.intervene`, `platform.payments.view`, `platform.refunds.approve`, `platform.payouts.manage` (OD-04) |
| Cases | `platform.cases.view`, `platform.cases.handle`, `platform.cases.assign`, `platform.cases.escalate_owner` |
| Reviews and promotions | `platform.reviews.moderate`, `platform.promotions.manage` (OD-15) |
| Governance | `platform.audit.view`, `platform.settings.manage`, `platform.staff.view` |

### 4.2 Assignment rules [Confirmed unless marked]

- **R-P1:** **[Confirmed]** The owner appoints platform administrators. **[Proposed default, OD-22 open]** Only the owner grants or revokes platform permissions and appoints or removes staff; whether this can be delegated is **OD-22**. If it is ever allowed, a delegate could never grant a permission they don't hold, and never to themselves.
- **R-P2:** No one can change their own platform permissions or staff status. The owner's permissions are implicit, not stored as grants.
- **R-P3:** No staff member can affect the owner record or owner account: not suspend, change email or credentials, or remove.
- **R-P4:** Every grant, revocation, appointment and removal is audited with a reason.
- **R-P5 [Proposed, needs owner approval]:** platform staff and the owner use a second factor (FR-ACC-06). New grants take effect on the next request; revocations take effect immediately.

### 4.3 Owner-only actions

- appoint platform staff **[Confirmed]**; remove platform staff **[Proposed default, OD-22]**
- grant or revoke platform permissions **[Proposed default, OD-22]**
- initiate owner transfer **[Confirmed: transfer must be considered; procedure Proposed, OD-17]**
- read the staff-activity audit [Proposed]
- emergency platform settings (for example pausing new orders platform-wide) [Proposed]

### 4.4 Owner transfer and recovery

- **Transfer** [Proposed procedure]:
  1. The owner initiates, with step-up re-authentication.
  2. The target must be an active, verified account (with a second factor, if that proposal is approved).
  3. The target accepts.
  4. A waiting period follows, during which the outgoing owner can cancel.
  5. The change is made atomically, keeping exactly one owner at every moment.
  6. Both are notified, and the transfer is audited.
- **Recovery** when the owner has lost access [Proposed, details **OD-17**]:
  - First, normal account recovery (password reset, second-factor recovery codes).
  - If that fails, an offline **break-glass procedure**. A server-side administrative script, run by the infrastructure maintainer with documented legal or identity proof, reassigns the owner. It is logged to the audit log and notifies the previous owner's email.
  - The API never exposes this procedure.

## 5. Business permissions

### 5.1 Catalogue [Proposed]

| Area | Permissions |
|---|---|
| Profile | `business.profile.edit`, `business.settings.manage` (hours, fulfilment options), `business.status.toggle` (open or pause) |
| Listings | `listings.view`, `listings.manage` (create and edit drafts), `listings.publish`, `inventory.manage` |
| Orders | `orders.view`, `orders.process` (confirm, progress, complete), `orders.cancel`, `orders.payment.record` (OD-16) |
| Money | `refunds.initiate`, `finance.view` (OD-04) |
| Engagement | `promotions.manage`, `reviews.reply` |
| Support | `cases.view`, `cases.respond`, `cases.escalate` |
| Insight | `analytics.view` |
| Staff | `staff.view`, `staff.manage` |

**UI presets [Proposed]:** *Manager* (everything except owner-only), *Sales staff* (`orders.*`, `listings.view`), *Catalogue editor* (`listings.*`, `inventory.manage`), *Support* (`cases.*`, `orders.view`), *Viewer* (`*.view`).

### 5.2 Owner-level members

`OWNER` memberships and **verified** `REPRESENTATIVE` memberships are *owner-level*. They implicitly hold every business permission.

### 5.3 Reserved to the `OWNER` kind [Proposed]

These actions are reserved to the `OWNER` kind, or to a representative whose verified authority explicitly covers them:
- transfer ownership
- add or remove representatives
- close the business
- change payout or bank details (OD-04)
- change legal identity (which also triggers platform re-review)

### 5.4 Business assignment rules

- **R-B1:** A member with `staff.manage` can grant only permissions they hold themselves, never to themselves, and never to or over an owner-level membership.
- **R-B2:** A business always has at least one active owner-level membership. Removing the last one is refused, and recovery goes to the platform ([support-and-disputes](../workflows/support-and-disputes.md)).
- **R-B3:** Ownership disputes, including a representative versus the actual owner, are platform cases. A representative can never remove an `OWNER`.
- **R-B4:** Permission changes take effect on the next request; removals and suspensions take effect immediately and end live connections for that business.

## 6. Invitations

| Step | Rule |
|---|---|
| Create | An owner-level member, or one with `staff.manage`, invites an email address with an initial permission set. An invitation is a one-time, hashed token (reusing the `AuthToken` pattern) with an **expiry** (proposed: 7 days). |
| Accept | The invitee signs in, or registers and verifies, **with the same email address**, and accepts. The membership is then created. Accepting with a different email is refused. |
| Decline | Marks the invitation declined |
| Expire | An expired invitation can't be accepted; the inviter can re-send, which creates a new token |
| Revoke | The inviter, or any owner-level member, revokes a pending invitation; its token is invalidated |
| Limits | One pending invitation per email per business. A rate limit applies per business. |

All steps are audited in the business's audit scope. Platform staff appointments follow the same mechanics with platform scope (owner as inviter).

## 7. Sensitive operations

Sensitive operations always produce an **audit** entry **[Confirmed]**. **[Proposed, needs owner approval]:** they also require **step-up** (re-authentication within the last 5 minutes) and a **reason** where shown. The Step-up and Reason columns below are part of that proposal.

| Operation | Step-up | Reason | Extra |
|---|---|---|---|
| Owner transfer | yes | yes | Acceptance + waiting period |
| Grant or revoke platform permissions; appoint or remove staff | yes | yes | |
| Suspend or reinstate a user or business | yes | yes | Notify the affected party |
| Approve or reject an application | no | reject: yes | |
| Platform intervention in a business or order | yes | yes | Visible to the business |
| Approve or execute a refund | yes | yes | Policy OD-07 |
| Change payout details | yes | n/a | Notify all owner-level members (OD-04) |
| Business ownership transfer; add or remove a representative | yes | yes | Platform review (Proposed) |
| Change business member permissions; remove a member | no (owner-level: yes for removing an owner-level member) | optional | |
| Change account email or password | yes | n/a | Notify the old email |
| Escalate a case to the owner | no | yes | |

## 8. Platform interventions in a business

Platform staff with `platform.businesses.intervene` or `platform.orders.intervene` can perform listed corrective actions on a business's data: hide a listing, cancel an order, correct profile data. Each one:
- states a reason
- links to a case when one exists
- is recorded with **acting capacity = platform**
- is visible to the business's owner-level members

Interventions don't create memberships and don't give access to the business workspace.

## 9. Suspension and revocation summary

| What is suspended | Effect |
|---|---|
| User account | All sessions are revoked (`token_version`); every context is denied. Pending orders follow policy; open cases continue for the other parties. |
| Business | Hidden from the catalogue; no new orders. Existing orders are handled per policy. Members can still sign in as customers. The business workspace becomes read-only, except for case responses and order completion or cancellation [Proposed]. |
| Business membership | That business context is denied immediately |
| Platform staff | Platform context is denied immediately |
| Invitation | The token can't be used |

## 10. Backend authorisation requirements

These summarise [authorization-design.md](../architecture/authorization-design.md):

1. Every route declares its **context** and **required permission(s)**; routes without a declaration fail closed. Tests enforce this.
2. Business routes take an explicit `businessId`. Membership and permissions are loaded on the **server** per request; a client-supplied role is never trusted.
3. Resource ownership is checked against the context: an order must belong to the business in the route, or to the customer.
4. The session token carries identity and token version only, never roles or permissions.
5. Every authorisation failure returns 403, or 404 where revealing existence would leak data, and is logged. Sensitive successes are audited.
6. Frontend guards mirror the backend for usability only, using the capabilities returned by `GET /me`.
