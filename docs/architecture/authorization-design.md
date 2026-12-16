# Authentication and authorisation design

| | |
|---|---|
| **Status** | **Proposed**, 2026-12-09 |
| **Requirements** | [../requirements/user-roles-and-permissions.md](../requirements/user-roles-and-permissions.md) |
| **Data** | [database-design.md §2–3](database-design.md#2-identity-and-platform-governance) |
| **Existing authentication** | [../AUTHENTICATION.md](../AUTHENTICATION.md) (kept; changes below) |

## 1. What stays from CampusBite

These are kept as they are:
- email and password with bcrypt
- 6-digit hashed codes (`AuthToken`)
- password reset tickets
- Google OAuth on the server, with state cookie
- per-IP and per-email rate limits
- `token_version` revocation
- `publicUser()` never exposing hashes
- the email-service layering

**What changes:**
- **Removed:** `role` in the token and the registration body; the `requireRole` / `requireVendor` approach. This follows from confirmed requirements (FR-ACC-04, separate platform and business permissions).
- **Proposed, not approved:** replacing token storage in `localStorage` with the session design in §2.

## 2. Authentication and sessions

**Status: Proposed (AD-07), needs owner approval.** The **current** authentication (7-day JWT in `localStorage` with `token_version` revocation, [AUTHENTICATION.md](../AUTHENTICATION.md)) remains the system in force. Nothing in this section is approved because it appears here. Step-up and second-factor rows are separate proposals (FR-ACC-06).

| Element | Design |
|---|---|
| Access token | JWT, **15 minutes**, payload `{ sub, tv, sid }` (user ID, token version, session ID). No roles or permissions. Held **in memory** by the SPA; sent as `Authorization: Bearer`. |
| Refresh token | Random 256-bit value; **hash** stored in `Session`; sent as an `httpOnly`, `Secure`, `SameSite=Lax` cookie scoped to `/api/v1/auth/refresh`; rotated on every use; reuse of an old token revokes the session (theft detection). Lifetime 30 days sliding (proposed). |
| Other clients | A-06: today only the browser SPA. A future mobile or partner client would receive its refresh token through a separate, explicit non-cookie flow; nothing else in this design is browser-specific. |
| CSRF | The refresh endpoint only accepts `POST` with a custom header and checks `Origin` against `CLIENT_URL`. All other endpoints use Bearer tokens, so CSRF doesn't apply. |
| Cross-site deployment | **Unverified:** browsers may treat a frontend and an API on different `onrender.com` subdomains as cross-site (this would be the case if `onrender.com` is on the public suffix list), in which case `SameSite=Lax` cookies wouldn't be sent. This must be checked against an authoritative source before relying on it. **Deployment options, not requirements:** a custom domain serving `app.` and `api.` subdomains; proxying `/api` through the frontend host; or `SameSite=None; Secure` with a strict `Origin` check. The choice is a deployment decision. |
| Revocation | Sign out → session revoked. Sign out everywhere, password change or reset, suspension → `token_version++` and all sessions revoked. `authenticate` checks `tv` and account status on every request, as today. |
| Step-up | **Proposed (roles §7):** `POST /auth/step-up` (password, or a second factor for staff) sets `Session.stepped_up_at`. Sensitive routes require it to be less than 5 minutes old (roles §7). |
| Second factor | **Proposed (FR-ACC-06):** TOTP with recovery codes for platform staff and the owner; optional (encouraged, never mandatory under this proposal) for owner-level business members. Enrolment and recovery codes use the existing `AuthToken` style hashing. |
| Account status | `PENDING_VERIFICATION` can only call verification endpoints; `SUSPENDED` / `DEACTIVATED` → 401 with a code. |

**Migration from today, if approved:**
- The current 7-day bearer tokens are invalidated once, by bumping `token_version`.
- Sign-in returns an access token in the body and sets the refresh cookie.
- `useApi` gains a single-flight refresh on 401.

## 3. Authorisation model

### 3.1 Contexts and checks

Every route declares exactly one context:

| Context | How it is resolved | Loaded per request |
|---|---|---|
| `public` | none | n/a |
| `self` (customer and account) | `req.user` active and verified | account |
| `business` | `:businessId` path parameter; active membership of `req.user` in an `ACTIVE` business (or `SUSPENDED` for allow-listed read and finish routes) | membership + permission set (owner-level = all) |
| `platform` | Active `PlatformStaff`, or the owner; second factor satisfied in this session if FR-ACC-06 is approved | staff permission set (owner = all + owner-only) |

### 3.2 Route declaration (illustrative)

```js
router.patch(
  "/businesses/:businessId/orders/:orderId/status",
  guard({ context: "business", permission: "orders.process" }),
  validate(updateOrderStatusSchema),
  handler(orders.changeStatus)          // service also checks order.business_id === ctx.businessId
);
router.post(
  "/admin/businesses/:businessId/suspend",
  guard({ context: "platform", permission: "platform.businesses.suspend", stepUp: true, reason: true }),
  validate(suspendSchema),
  handler(business.suspend)             // writes AuditLog inside the transaction
);
```

**`guard` is the only authorisation entry point.** It:
1. Builds the **actor context** `{ userId, capacity, businessId?, permissions, isOwner, steppedUp }` and passes it to services.
2. Returns 403 when the permission is missing. It returns 404 instead when the resource belongs to another business or customer, so existence isn't revealed.
3. Logs every denial at warning level with the request ID.

### 3.3 Policy layers

1. **Permission:** does the actor hold `X` in this context? (`guard`)
2. **Ownership or scope:** does the target belong to the context? (service: `where: { id, business_id: ctx.businessId }`; customer: `customer_id: ctx.userId`). This continues today's pattern (`ownOrder`, `ownItem`).
3. **State:** is the action allowed in the target's state? (service: transition maps, conditional updates)
4. **Relationship rules:**
   - no self-grant (R-P2, BR-STF-03)
   - grant only what you hold (R-B1)
   - no action on owner-level members by non-owner-level members
   - nothing against the platform owner (R-P3)
   - conflict of interest (BR-APP-05, BR-ADM-05)

   These are implemented as named policy functions with unit tests.

### 3.4 Permission catalogue in code

- `permissions.js` per module exports constants and descriptions. A central registry merges them, and is the source for:
  - validating stored grants (unknown strings are rejected)
  - the admin and business UI permission pickers and presets
  - the **authorisation test matrix** ([testing-strategy §4](../implementation/testing-strategy.md#4-api-authorisation-tests))
- A start-up check fails if any mounted route lacks a `guard` declaration (fail closed).

### 3.5 Caching

- Membership and permission sets are loaded per request: one indexed query each.
- An optional per-request memo; no cross-request cache in the first release. Changes therefore take effect on the next request (R-B4, R-P5).

## 4. Platform owner mechanics

| Mechanism | Design |
|---|---|
| Uniqueness | Rule **[Confirmed]**: exactly one owner (BR-ADM-01). Mechanism **[Proposed, to be validated]**: `PlatformOwner` singleton row (`CHECK id = 1`, `user_id` unique) |
| Bootstrap | `scripts/bootstrap-owner.js --email` (refuses if a row exists; writes `AuditLog` with capacity `SYSTEM`). Never exposed over HTTP. |
| Transfer | `OwnerTransfer` state machine (WF-ADM-11). Final step `UPDATE PlatformOwner SET user_id = :to WHERE id = 1 AND user_id = :from` inside a transaction with audit. |
| Break-glass recovery | `scripts/reassign-owner.js`: requires the maintainer's database access, a typed confirmation, and a reference to the recorded identity and legal evidence (OD-17); notifies the previous owner's email; audited. |
| Protection | Services refuse any platform action whose target user is the owner, other than by the owner (R-P3). The owner's account can't be suspended through the API. |

## 5. Business-side mechanics

- **Owner-level** = membership `kind = OWNER`, or `kind = REPRESENTATIVE` with `authority_verified_at` set. Owner-level members implicitly hold every business permission. `OWNER`-kind-only actions are checked separately (roles §5.3).
- **Membership changes** run in one transaction:
  1. lock the `Business` row
  2. apply the change
  3. assert the owner-level invariant (BR-OWN-02)
  4. write `AuditLog` (capacity `BUSINESS`)
  5. emit an outbox event, which disconnects the affected member's realtime channels
- **Business suspension:** the guard permits only routes flagged `allowWhenSuspended` (read, finish or cancel existing orders, respond to cases).

## 6. Audit integration

- `audit.record(tx, { actor, action, target, reason, changes })` is called **inside** the same transaction as the change.
- The list of audited actions is the union of roles §7 and every `platform.*` mutation.
- Reads of sensitive data are also recorded: application documents, case threads by platform staff, staff audit views.
- Access: `platform.audit.view` for platform-wide entries, except staff-activity entries, which are owner-only. Owner-level business members can read their own business's audit trail (Proposed).

## 7. Frontend responsibilities

- `GET /me` returns account, status, memberships with permissions, platform capability and owner flag.
- Router guards and menus use it for display only; every rule is enforced on the server.
- Business routes include `:businessId`. Switching business resets the `businessContext` store and reconnects the realtime channels.
- Sensitive actions open a step-up dialog when the API returns `403 { code: "STEP_UP_REQUIRED" }`.

## 8. Threats addressed

| Threat | Control |
|---|---|
| Privilege escalation through the client | No role or permission in requests or tokens; permissions loaded on the server (fixes TL-03) |
| Cross-business data access | Scope check in every service query; authorisation matrix tests |
| Staff abuse | Granular grants, no self-grant, second factor, step-up, audit, owner-only staff management |
| Owner lock-out or takeover | Singleton, transfer with waiting period, break-glass offline |
| Token theft | Short access token kept in memory; rotating refresh token with reuse detection (fixes TL-14) |
| Shared IP rate-limit buckets behind a proxy | `TRUST_PROXY` set explicitly and verified at start-up in production (TL-09) |
| Enumeration | Generic answers on recovery flows (kept); sign-in wording per OD-10 |
