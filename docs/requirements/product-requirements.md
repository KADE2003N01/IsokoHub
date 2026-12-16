# IsokoHub product requirements

| | |
|---|---|
| **Status** | Draft for owner review, 2026-12-09 |
| **Related** | [user-roles-and-permissions.md](user-roles-and-permissions.md), [business-rules.md](business-rules.md), [../workflows/](../workflows/), [../architecture/](../architecture/), [../implementation/development-roadmap.md](../implementation/development-roadmap.md) |
| **Current system** | [../assessment/](../assessment/) (CampusBite codebase) |

## Labels used in all planning documents

| Label | Meaning |
|---|---|
| **[Confirmed]** | Agreed product direction. Change only with the owner's approval. |
| **[Proposed]** | A recommendation from planning. Not approved until the owner accepts it. |
| **[Open OD-nn]** | An unresolved business decision. The decision register in [section 12](#12-open-business-decisions) is the single source; other documents refer to it by ID. |
| **[Assumption A-nn]** | Taken as true for planning purposes; needs owner review ([section 13](#13-assumptions-needing-owner-review)). |

Requirement IDs (`FR-…`, `NFR-…`) are stable. Workflows (`WF-…`) and business rules (`BR-…`) refer to them.

## 1. Vision and objectives

**Vision [Confirmed].** IsokoHub is a real-world, multi-vendor marketplace where customers discover and buy **products and services** from many kinds of verified businesses through one trusted platform. Those businesses include retail, groceries, electronics, fashion, furniture and home furnishings, construction supplies, food, and categories added over time.

**Objectives:**

| ID | Objective | Label |
|---|---|---|
| OBJ-1 | Customers can find, compare and buy from many verified businesses in one checkout | Confirmed |
| OBJ-2 | Only approved businesses sell. Applicants are verified, and representatives prove their authority. | Confirmed |
| OBJ-3 | Businesses run their own operations: listings, orders, staff and permissions | Confirmed |
| OBJ-4 | The platform is governed by one exclusive owner, through accountable administrators with granular, audited permissions | Confirmed |
| OBJ-5 | Customer problems reach the right party (vendor, IsokoHub or both) and are tracked to resolution in one case | Confirmed |
| OBJ-6 | The catalogue and business model can extend to new categories and business types without redesign | Confirmed |
| OBJ-7 | Money handling is trustworthy: payments are verified by the provider, never by the customer's own claim | Proposed (follows from the assessment, TL-02) |

**CampusBite** (the starting codebase) was a student food pre-ordering prototype. Its campus, student and food-only assumptions are **not** requirements; see [../assessment/current-architecture.md §5](../assessment/current-architecture.md#5-built-in-assumptions-source).

## 2. Users and stakeholders

| Actor | Description | Label |
|---|---|---|
| Visitor | Not signed in; can browse public catalogue | Confirmed |
| Customer | Registered person who buys | Confirmed |
| Business applicant | Person applying to sell, as owner or as authorised representative | Confirmed |
| Business owner | Verified owner of an approved business | Confirmed |
| Authorised representative | Acts for the owner; owner-level privileges only after their authority is verified | Confirmed |
| Business employee (member) | Individual account invited by a business, with business-scoped permissions | Confirmed |
| Platform support staff | Platform staff who handle cases. A **permission profile** of platform staff, not a separate system role ([roles §4](user-roles-and-permissions.md#4-platform-staff-support-staff-and-administrators)). | Proposed |
| Platform administrator | Platform staff with granular permissions assigned by the owner | Confirmed |
| Exclusive platform owner | Exactly one; appoints administrators; intervenes exceptionally | Confirmed |
| External: payment provider, email/SMS provider, object storage | Integrated services | Confirmed (providers open: OD-03, OD-12, OD-21) |

One person can hold several of these at once: for example a customer who is also an employee of two businesses. Roles are therefore **capabilities and memberships**, not a single account type ([roles §1](user-roles-and-permissions.md#1-model-account-capabilities-memberships)).

## 3. Marketplace scope

- **[Confirmed]** Products **and** services, sold by multiple independent businesses.
- **[Confirmed]** Extensible categories: a hierarchy that platform administrators can grow. Category-specific attributes (for example size for fashion, dimensions for furniture) are configurable rather than hard-coded.
- **[Confirmed]** No food-, student- or campus-specific behaviour is built into core models. Food becomes one category among many. Prep time, pickup slots and similar food conventions are handled by generic fulfilment and availability settings.
- **[Proposed]** First release: one country (Rwanda), one currency (RWF), stored with a currency code so it can extend later.

## 4. Core platform capabilities

| ID | Capability | Label |
|---|---|---|
| CAP-01 | Identity: accounts, verification, sign-in, sessions, recovery | Confirmed (largely exists: [AUTHENTICATION.md](../AUTHENTICATION.md)) |
| CAP-02 | Authorisation: platform permissions and business-scoped permissions, deny by default | Confirmed |
| CAP-03 | Business onboarding: application, verification, approval, suspension | Confirmed |
| CAP-04 | Business workspace: profile, listings, inventory, orders, staff, promotions, analytics | Confirmed |
| CAP-05 | Catalogue and search across businesses | Confirmed |
| CAP-06 | Multi-vendor cart and checkout producing per-business orders | Confirmed |
| CAP-07 | Payments through approved arrangements with verified callbacks; refunds | Confirmed (provider and model: OD-03, OD-04, OD-07) |
| CAP-08 | Fulfilment: pickup first; delivery foundation | Proposed (delivery model: OD-05) |
| CAP-09 | Reviews, favourites, promotions | Confirmed |
| CAP-10 | Support cases with vendor and/or platform recipients and escalation | Confirmed |
| CAP-11 | Platform administration console | Confirmed |
| CAP-12 | Audit trail of sensitive actions | Confirmed |
| CAP-13 | Notifications: in-app and email | Proposed (channels: OD-12) |
| CAP-14 | Persistent media storage for images and documents | Proposed |

## 5. Functional requirements

Each area lists its requirements. Detailed behaviour is in [business-rules.md](business-rules.md) and the [workflows](../workflows/).

### 5.1 Accounts and identity (FR-ACC)

| ID | Requirement | Label |
|---|---|---|
| FR-ACC-01 | Register with email and password, or with Google; email must be verified before an account can buy, apply or act | Confirmed (exists) |
| FR-ACC-02 | Sign in, sign out, sign out everywhere, password change and reset | Confirmed (exists) |
| FR-ACC-03 | Manage profile: name, phone, and a change of email with re-verification | Confirmed (email change: Proposed) |
| FR-ACC-04 | Registration never grants business or platform privileges; the client can't choose a privileged role | Confirmed (fixes TL-03) |
| FR-ACC-05 | A customer can request account deactivation or deletion; data is retained or anonymised according to policy | Proposed (retention: OD-09) |
| FR-ACC-06 | Platform staff accounts use stronger sign-in: a second factor and step-up for sensitive actions | Proposed |

### 5.2 Business onboarding (FR-BIZ)

| ID | Requirement | Label |
|---|---|---|
| FR-BIZ-01 | A verified user can submit a business application as **owner** or **authorised representative** | Confirmed |
| FR-BIZ-02 | The application captures business identity, contact, category, location, and evidence documents | Confirmed (evidence list: OD-06) |
| FR-BIZ-03 | A representative supplies proof of authority; owner-level privileges are granted only after it is verified | Confirmed |
| FR-BIZ-04 | Platform staff with permission review applications: approve, reject with a reason, or request more information | Confirmed |
| FR-BIZ-05 | Only approved, active businesses appear publicly and can sell | Confirmed |
| FR-BIZ-06 | Platform staff can suspend and reinstate a business, with a reason, audited; suspension hides listings and blocks new orders | Confirmed |
| FR-BIZ-07 | Approved businesses manage their profile, hours, fulfilment options and open or paused state | Confirmed |
| FR-BIZ-08 | Changes to legal identity fields after approval need platform re-review | Proposed |

### 5.3 Business staff (FR-STF)

| ID | Requirement | Label |
|---|---|---|
| FR-STF-01 | Owner-level members invite employees by email; each employee uses their own account | Confirmed |
| FR-STF-02 | Invitations expire, can be revoked before acceptance, and must be accepted by the invited verified account | Confirmed |
| FR-STF-03 | Owner-level members assign business-scoped permissions per member (presets offered by the UI) | Confirmed |
| FR-STF-04 | Members can be suspended or removed; access ends immediately | Confirmed |
| FR-STF-05 | A member can belong to more than one business | Proposed (owning several businesses is separate: OD-01) |

### 5.4 Catalogue (FR-CAT)

| ID | Requirement | Label |
|---|---|---|
| FR-CAT-01 | Platform administrators manage a category hierarchy and category-specific attribute definitions | Confirmed |
| FR-CAT-02 | Businesses create **product** and **service** listings in allowed categories | Confirmed |
| FR-CAT-03 | Listings support variants (for example size or colour), each with its own price, SKU and stock | Confirmed |
| FR-CAT-04 | Listings support several ordered images | Confirmed |
| FR-CAT-05 | Listing lifecycle: draft → published → unpublished → archived. Archived listings stay in order history. | Proposed |
| FR-CAT-06 | Platform staff can moderate (hide) listings that break rules, with a reason, audited | Confirmed |
| FR-CAT-07 | Customers search and filter listings across businesses (text, category, price, attributes, business, availability), with pagination | Confirmed |
| FR-CAT-08 | Service listings: fixed-price services in the first release; appointment booking deferred | Proposed (OD-14) |

### 5.5 Inventory and availability (FR-INV)

| ID | Requirement | Label |
|---|---|---|
| FR-INV-01 | Each variant either tracks stock quantity or is marked as not stock-tracked (made to order, services) | Proposed |
| FR-INV-02 | Stock is reserved during checkout and released if payment fails or expires | Proposed |
| FR-INV-03 | Businesses can mark variants available or unavailable, and the business as open or paused | Confirmed |
| FR-INV-04 | Opening hours: weekly schedule, including times past midnight; holidays deferred | Proposed |

### 5.6 Cart, checkout and orders (FR-ORD)

| ID | Requirement | Label |
|---|---|---|
| FR-ORD-01 | One cart can hold items from several businesses | Confirmed |
| FR-ORD-02 | Checkout revalidates prices, availability and stock on the server, and splits into **one order per business** | Confirmed |
| FR-ORD-03 | The customer chooses fulfilment per business order (pickup, or delivery when enabled) | Confirmed (delivery: OD-05) |
| FR-ORD-04 | Orders follow a generic status lifecycle ([marketplace-and-orders.md](../workflows/marketplace-and-orders.md)) | Proposed |
| FR-ORD-05 | Customers track orders and see full history; order lines keep snapshots of name, variant, price and image | Confirmed (snapshots: Proposed, fixes TL-20) |
| FR-ORD-06 | Customers can cancel before the business confirms; afterwards cancellation follows policy | Proposed (policy: OD-07) |
| FR-ORD-07 | Businesses confirm, process, prepare and complete orders, or cancel them with a reason | Confirmed |
| FR-ORD-08 | An order can't be completed while unpaid, unless an approved payment arrangement records payment at fulfilment | Proposed (cash: OD-16; fixes TL-06) |

### 5.7 Payments and refunds (FR-PAY)

| ID | Requirement | Label |
|---|---|---|
| FR-PAY-01 | Payments go through approved provider(s). An order is marked paid **only** from a verified provider confirmation, never from the customer's claim. | Confirmed (provider: OD-03) |
| FR-PAY-02 | Every payment attempt, confirmation, failure and refund is stored as a transaction record | Proposed |
| FR-PAY-03 | Refunds, full or partial, are requested, approved according to policy, executed through the provider and recorded | Confirmed (policy: OD-07) |
| FR-PAY-04 | Commission and payouts to businesses | **Open: OD-04** |
| FR-PAY-05 | Payment callbacks are authenticated, idempotent and reconciled | Proposed |
| FR-PAY-06 | Non-production environments use a sandbox payment adapter that can never run in production | Proposed |

### 5.8 Reviews, favourites and promotions (FR-REV)

| ID | Requirement | Label |
|---|---|---|
| FR-REV-01 | Customers review a business after a completed order: rating, text, photos. One review per order. | Confirmed (exists) |
| FR-REV-02 | Businesses reply to reviews | Confirmed (exists) |
| FR-REV-03 | Customers and businesses can report reviews; platform staff moderate | Proposed |
| FR-REV-04 | Customers favourite businesses (and listings: OD-11) | Confirmed / Open |
| FR-REV-05 | Businesses create promotion codes (percentage or fixed amount, limits, expiry); platform-funded promotions are OD-15 | Confirmed / Open |

### 5.9 Support and reports (FR-SUP)

| ID | Requirement | Label |
|---|---|---|
| FR-SUP-01 | A customer opens a report addressed to the vendor, IsokoHub or both. "Both" creates **one** case with two recipient assignments. | Confirmed |
| FR-SUP-02 | Reports can reference an order, a listing or a business, and carry evidence attachments | Confirmed |
| FR-SUP-03 | Original report, evidence, responses, internal notes, status changes and escalations are preserved | Confirmed |
| FR-SUP-04 | Vendors handle ordinary business issues; customers or vendors can escalate to IsokoHub | Confirmed |
| FR-SUP-05 | IsokoHub staff investigate, assign and resolve platform cases; the owner is involved only through explicit exceptional escalation | Confirmed |
| FR-SUP-06 | Internal notes are never visible to the customer; a vendor never sees IsokoHub internal notes | Proposed |
| FR-SUP-07 | A case can lead to actions such as a refund, business suspension or review removal; each action is linked and audited | Proposed |

### 5.10 Platform administration (FR-ADM)

| ID | Requirement | Label |
|---|---|---|
| FR-ADM-01 | Exactly one platform owner exists at all times | Confirmed |
| FR-ADM-02 | The owner appoints and removes platform staff and assigns granular permissions | Confirmed |
| FR-ADM-03 | Staff can't grant themselves permissions, promote themselves, or replace or remove the owner | Confirmed |
| FR-ADM-04 | Owner transfer and owner recovery follow controlled, audited procedures | Confirmed (procedure details: OD-17) |
| FR-ADM-05 | Admin console: users, businesses, applications, listings, categories, orders, payments and refunds, cases, reviews, audit log, settings, each behind its own permission | Confirmed |
| FR-ADM-06 | Account suspension and reinstatement for users, with a reason | Confirmed |
| FR-ADM-07 | Every sensitive action records actor, capacity, target, reason, time and request origin in an append-only audit log | Confirmed |

### 5.11 Notifications (FR-NOT)

| ID | Requirement | Label |
|---|---|---|
| FR-NOT-01 | In-app notifications persist and can be marked read | Proposed |
| FR-NOT-02 | Email for account, application, order, payment and case events | Proposed |
| FR-NOT-03 | SMS or push | Open: OD-12 |
| FR-NOT-04 | Live updates on open screens (existing SSE approach) | Proposed |

### 5.12 Legal agreements (FR-LEG)

These are requirements for the **mechanism** only. Legal wording, consumer-rights obligations and jurisdictional review are outstanding and are not drafted here.

| ID | Requirement | Label |
|---|---|---|
| FR-LEG-01 | Customers accept the applicable Terms before the account or purchasing action that the approved policy names (OD-24) | Proposed (requested in planning review) |
| FR-LEG-02 | Business applicants accept the applicable seller/business agreement before their application is submitted or approved, per the approved policy (OD-24) | Proposed (requested in planning review) |
| FR-LEG-03 | Each acceptance records the document type, the exact version accepted and the timestamp, linked to the account and, for seller agreements, the application and later the business | Proposed |
| FR-LEG-04 | Agreement documents are versioned; publishing a new version can require renewed acceptance, according to a policy still to be decided (OD-24) | Proposed |
| FR-LEG-05 | Legal wording and jurisdictional review are completed before public launch | Proposed (launch prerequisite) |

## 6. Non-functional requirements

| ID | Requirement | Label |
|---|---|---|
| NFR-01 | **Security:** OWASP ASVS level 2 used as the review baseline; deny-by-default authorisation enforced on the server for every request | Proposed |
| NFR-02 | **Privacy:** collect only necessary data; show customer contact details to a business only while needed for its order; comply with Rwanda's personal data protection law (Law No. 58/2021), confirmed by legal review | Proposed |
| NFR-03 | **Auditability:** append-only audit log for sensitive actions, kept per retention policy (OD-09) | Confirmed |
| NFR-04 | **Reliability:** payment, inventory and order state changes are transactional and idempotent; no money state changes without a provider confirmation | Proposed |
| NFR-05 | **Performance:** p95 under 500 ms for catalogue and search reads and under 1 s for checkout, at first-release volume; paginated lists | Proposed (targets need confirming) |
| NFR-06 | **Scalability:** the API can run as more than one instance once shared state (realtime, rate limits, jobs) is externalised | Proposed |
| NFR-07 | **Accessibility:** WCAG 2.1 AA; mobile-first responsive UI | Proposed (carries over CampusBite practice) |
| NFR-08 | **Localisation-ready:** UI strings extractable; English first | Proposed (languages: OD-19) |
| NFR-09 | **Maintainability:** modular backend with service layers; automated tests per [testing-strategy.md](../implementation/testing-strategy.md) | Proposed |
| NFR-10 | **Environment safety:** tests and seeds can never run against shared or production databases | Confirmed (from TL-01) |
| NFR-11 | **Observability:** structured logs with request IDs; error monitoring; health checks | Proposed |
| NFR-12 | **Data durability:** managed PostgreSQL backups with point-in-time recovery for production; object storage for media | Proposed |

## 7. Security and privacy expectations

- **[Confirmed]** Platform and business permissions are separate. Holding one never implies the other.
- **[Confirmed]** Sensitive actions are audited ([roles §7](user-roles-and-permissions.md#7-sensitive-operations)).
- **[Proposed, needs owner approval]** Step-up confirmation (recent re-authentication) for sensitive actions.
- **[Proposed, needs owner approval]** A second factor for platform staff and the owner. For owner-level business members it is only an optional, encouraged setting; it is not proposed as mandatory.
- **[Proposed]** Session hardening: short-lived access tokens plus revocable refresh tokens ([authorization-design.md §2](../architecture/authorization-design.md#2-authentication-and-sessions)). If approved, it would replace the current 7-day tokens in `localStorage` (TL-14); until then the existing authentication in [AUTHENTICATION.md](../AUTHENTICATION.md) remains the system in force.
- **[Proposed]** Business documents and evidence stay in private storage, readable only by authorised parties through short-lived signed links.
- **[Proposed]** Payment card or mobile-money credentials are never stored by IsokoHub; only provider references are.

## 8. First-release scope [Proposed]

**In scope:**
- FR-ACC (except FR-ACC-05's retention details)
- FR-BIZ, FR-STF
- FR-CAT, with services as fixed-price listings
- FR-INV
- FR-ORD, with pickup fulfilment, and business-arranged delivery only if OD-05 is decided in time
- FR-PAY-01/02/03/05/06 with **one** provider (blocked until OD-03)
- FR-REV
- FR-SUP
- FR-ADM
- FR-NOT-01/02/04
- FR-LEG

**Launch blockers (decisions needed before public launch):**
- OD-03 payment provider
- OD-04 payment flow, commission and payouts
- OD-06 verification evidence
- OD-07 refund policy
- OD-09 retention
- OD-17 owner recovery procedure, OD-18 initial categories, OD-20 tax and invoicing, OD-21 storage provider, OD-23 case categories, OD-24 agreement acceptance policy
- legal review: privacy (NFR-02) and agreement wording (FR-LEG-05)

The full list, with what each decision blocks, is in [§12](#12-open-business-decisions).

**Not blockers for building:** the sandbox adapter (FR-PAY-06) lets every flow be built and tested before OD-03 is decided.

## 9. Future capabilities

These are not planned for the first release. An item linked to an open decision stays open: that decision can bring it into scope.

- multiple branches (OD-02)
- multiple businesses per owner (OD-01)
- appointment booking for services (OD-14)
- platform-operated delivery (OD-05)
- automated payouts (OD-04)
- SMS and push (OD-12)
- listing-level reviews and favourites (OD-11)
- platform-funded promotions (OD-15)
- multiple languages (OD-19)
- customer–business chat outside cases
- recommendations
- native mobile apps

## 10. Explicit exclusions

These are out of scope until the owner decides otherwise:
- multi-currency and cross-border selling (the data model keeps currency codes so this can be added; A-01)
- auctions
- subscriptions
- loyalty points
- advertising and sponsored listings
- B2B wholesale pricing
- customer-to-customer selling
- storing payment credentials
- campus-, student- or food-only behaviour in core models

## 11. Carried over from CampusBite

The existing system provides these; they are adapted, not copied. See [../assessment/technical-limitations.md §2](../assessment/technical-limitations.md#2-transformation-gap-analysis).

- **Kept:** the authentication stack, email service, review and photo features, promo engine core, live updates (SSE), conditional-update concurrency patterns, and the UI kit.
- **Retired:** the student role, pickup slots tied to prep minutes, kitchen statuses, simulated "I've approved it" payment, public academic `/insights`, and the `CB-` order codes.

## 12. Open business decisions

This register is the **single source**. Other documents cite these IDs. None of these decisions has been made; where a phase can proceed, it does so with a **reversible default** that the decision can change.

**Columns:** *Docs* = blocks completion of the planning documents. *Implementation* = the phase that can't be **finished** without it (a phase can usually start on the default). *Launch* = must be decided before public launch.

No open decision blocks completion of the planning documents.

| ID | Decision | Architectural implication | Docs | Implementation | Launch |
|---|---|---|---|---|---|
| OD-01 | Can one person own several independent businesses? | Schema supports it: memberships are per user per business. The choice is an application rule. | No | No. Default: a second application is flagged for manual review (BR-APP-09). | No |
| OD-02 | Multiple branches or locations per business? | A `BusinessLocation` table, one location per business in the first release. Branches would add rows, plus stock and orders per location. | No | No. Default: one location. | No |
| OD-03 | Payment provider(s) (MTN MoMo, Airtel Money, an aggregator, cards) | A provider adapter interface; webhook endpoint per provider | No | **P7** | **Yes** |
| OD-04 | Collection model, commission and payouts: does the platform collect and pay out, or do businesses collect directly? Rates? Schedule? | Payment scope (checkout or order), ledger, commission and payout entities | No | **P7** | **Yes** |
| OD-05 | Delivery model: business-arranged, platform couriers, third party, or none at first | Fulfilment method, delivery address, fees and tracking | No | Delivery part of **P8** only; pickup proceeds | Only if delivery is in launch scope |
| OD-06 | Verification evidence by business type and capacity (registration certificate, TIN, national ID, letter of authority …) | Document types configured as data, not code | No | No (P3 is built with configurable types) | **Yes** |
| OD-07 | Refund and cancellation policy: who approves, time limits, partial refunds, who bears fees | Configurable approval step plus permissions | No | **P7** (P6 builds refund records and sandbox execution with a configurable placeholder rule for testing; that rule is not an approved policy) | **Yes** |
| OD-08 | Existing Neon sample/development data and CampusBite history: migrate, archive or discard | Whether legacy migration scripts are needed ([database-design §9](../architecture/database-design.md#9-migration-from-campusbite)) | No | **P1** (choice of migration path, before the role column is replaced) | Yes (indirectly) |
| OD-09 | Data retention and deletion periods: accounts, orders, cases, audit, documents, agreement acceptances | Anonymisation jobs; retention fields | No | P11 (retention jobs) | **Yes** |
| OD-10 | Keep or remove sign-in's "no account with this email" message (account enumeration) | Small change in authentication | No | No. Default: current behaviour. | No |
| OD-11 | Listing-level reviews and favourites | Extra review and favourite targets | No | No | No |
| OD-12 | Notification channels beyond email and in-app: SMS, push; provider | Channel adapters | No | No (email and in-app proceed) | No |
| OD-13 | Keep any public usage metrics (CampusBite `/insights`, `/orders/:id/ease`)? | Keep, replace or remove the endpoints | No | No. Default: they stay until decided, and are retired with the legacy order endpoints in P6 only if the decision is to remove them. | No |
| OD-14 | Appointment booking for services | Availability, capacity and booking entities | No | No (services are fixed-price listings meanwhile) | No |
| OD-15 | Platform-funded or cross-business promotions | Promotion ownership and cost allocation | No | No | No |
| OD-16 | Allow pay-at-pickup or cash on delivery? | "Record payment at fulfilment" flow and permission | No | No. Default: off. | No |
| OD-17 | Owner recovery and transfer specifics: trusted contacts, legal proof, waiting period | Break-glass procedure and tooling | No | No (P1 builds the mechanism; the procedure is filled in later) | **Yes** |
| OD-18 | Initial category tree and attributes | Category seed data | No | No (P5 builds the management tools; demo categories in development) | **Yes** |
| OD-19 | Languages (English, Kinyarwanda, French) | i18n library and content model | No | No | No |
| OD-20 | Tax and invoicing obligations | Invoice and receipt entities; business tax fields | No | No (may add fields to P6/P7 data) | **Yes** |
| OD-21 | Object storage provider | Storage adapter configuration | No | No (P2 develops against a local emulator); needed to deploy P2 to staging | **Yes** |
| OD-22 | Can platform staff grant platform permissions (delegated), or only the owner? | Permission-grant rules | No | No. **Proposed default: owner only**, pending owner approval. | No |
| OD-23 | Customer report categories and response-time targets (SLAs) | Case categories and timers | No | No (P9 uses configurable defaults) | **Yes** |
| OD-24 | Agreement acceptance policy: which actions require customer Terms acceptance (registration, first purchase or both), when the seller agreement is accepted, and when updated versions require renewed acceptance | Acceptance checks and re-acceptance prompts ([§5.12](#512-legal-agreements-fr-leg)) | No | No (P1/P3 build versioned acceptance; defaults: Terms at registration, seller agreement at application submission) | **Yes** |

## 13. Assumptions needing owner review

Assumptions are planning conveniences, not decisions. The design avoids hard-coding any of them.

| ID | Assumption | How the design treats it | Owner decision needed? | Blocks |
|---|---|---|---|---|
| A-01 | The **initial** market is Rwanda, priced in RWF | Every amount carries a currency code; business time zone and phone formats are per-record settings; nothing assumes RWF in logic. Multi-currency selling stays excluded (§10) until decided. | Confirm the initial market | Nothing |
| A-02 | **Established context:** the current Neon database holds sample/development data, not real customer data (stated by the project owner) | What happens to that data remains **OD-08** | OD-08 only | P1 via OD-08 |
| A-03 | First-release customers are expected to be individuals | **Not a restriction.** The customer is an account, so organisation buyers, invoices on account or B2B pricing can be added later without remodelling | Only if business buyers are wanted at launch | Nothing |
| A-04 | Any active, verified account can act as a customer; there is no separate customer sign-up type | **Proposed model**, not a confirmed business decision. Buying eligibility is one server-side check, so extra conditions (e.g. Terms acceptance, OD-24) can be added | **Yes** | Nothing (P1 implements the check) |
| A-05 | One business has one approved legal identity; trading names are display fields | **Not locked:** legal identity changes go through re-review (BR-OWN-07); groups or several entities per business can be modelled later alongside OD-01/OD-02 | Yes, before multi-entity businesses are needed | Nothing |
| A-06 | The web SPA is the current first-party client | The API stays client-neutral (JSON, Bearer access tokens, versioned under `/api/v1`). Only refresh-token delivery is browser-specific; a non-browser flow can be added for future mobile or partner clients | Only if another client is planned | Nothing |
| A-07 | Platform support staff are platform staff holding a support permission profile | **Least privilege:** support staff hold only the case and view permissions they need; broader powers are separate grants | No | Nothing |
| A-08 | Render and Neon are the **current development** hosting | **Proposed** for the first release, **not** approved production infrastructure. Plan levels, cost and production hosting need owner approval | **Yes** | P11 (production environment) |
