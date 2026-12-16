# Customer workflows

| | |
|---|---|
| **Status** | Target workflows (Proposed unless marked), 2026-12-09 |
| **Labels and decisions** | [product-requirements.md](../requirements/product-requirements.md) |
| **Rules** | [business-rules.md](../requirements/business-rules.md) |

**Scope.** These describe target IsokoHub behaviour, not CampusBite's. Where CampusBite already behaves this way, a *CB* note says so.

**Template.** Each workflow lists: actors · preconditions · main steps · alternatives · failures · permissions · data · notifications and events · final state · acceptance criteria (AC).

**Related documents:**
- Cart, checkout, order, payment and refund flows: [marketplace-and-orders.md](marketplace-and-orders.md)
- Reports: [support-and-disputes.md](support-and-disputes.md)

---

## WF-CUS-01 Register and verify account

- **Actors:** visitor; email service.
- **Preconditions:** none.
- **Main steps:**
  1. The visitor enters name, email, password and, optionally, phone, and accepts the current Terms if the policy requires it at registration (BR-LEG-01, OD-24).
  2. The system creates the account in `PENDING_VERIFICATION` and emails a 6-digit code.
  3. The visitor enters the code; the account becomes `ACTIVE` and they are signed in.
- **Alternatives:**
  - Sign up with Google. A Google-verified email makes the account `ACTIVE` immediately.
  - Resend the code (cooldown applies).
  - Open the emailed link.
- **Failures:** email already registered → "sign in instead"; wrong code (5 attempts); expired code; email delivery failure (the account exists and the code can be resent).
- **Permissions:** none.
- **Data:** `User`, `AuthToken`, `AgreementAcceptance` (if accepted here).
- **Notifications:** verification email; welcome email.
- **Final state:** an active account with the customer capability **only**. No business or platform access.
- **AC:**
  - A registration request that names any role or privilege is ignored (BR-ID-03).
  - An unverified account is refused by every buying endpoint (BR-ID-02).
  - *CB: the verification mechanics exist ([AUTHENTICATION.md](../AUTHENTICATION.md)); role selection is removed.*

## WF-CUS-02 Sign in, sign out, recover access

- **Actors:** customer.
- **Main steps:**
  1. Email and password, or Google, produce a session.
  2. Sign out ends this device's session; "sign out everywhere" ends all.
  3. Forgot password: code → reset ticket → new password; all sessions end.
- **Failures:** wrong password; unknown account (wording depends on OD-10); rate limits; suspended account → "account suspended, contact support".
- **Data:** `User`, sessions or refresh tokens ([authorization-design §2](../architecture/authorization-design.md#2-authentication-and-sessions)).
- **Final state:** signed in, with capabilities loaded from `GET /me`.
- **AC:**
  - Sign-out ends the session on the server: today through `token_version` (sign out everywhere); with refresh-token revocation if AD-07 is approved (TL-14).
  - A suspended account can't obtain a session.

## WF-CUS-03 Manage profile and account

- **Main steps:** edit name and phone; change email (verify the new one, notify the old one); change password (current password today; step-up if that proposal is approved); view active sessions; request data export or account deletion.
- **Alternatives:** a Google-only account adds a password through the reset flow (*CB*).
- **Failures:** new email already used; verification of the new email not completed (the old email stays).
- **Data:** `User`, `AuthToken`, `AuditLog` (email or password changes).
- **Notifications:** "email changed" to the old address; "password changed".
- **Final state:** updated profile; for deletion, account `DEACTIVATED` and personal data anonymised per OD-09.
- **AC:**
  - Deletion is refused while the account is owner-level in an active business, until ownership is transferred or the business is closed.
  - Orders and cases stay intact, anonymised.

## WF-CUS-04 Discover businesses and listings

- **Actors:** visitor or customer.
- **Main steps:**
  1. The home page shows categories, featured or popular listings, and businesses.
  2. Browse the category tree.
  3. Search by text with filters (category, price range, attributes, business, available now, fulfilment option) and sorting.
  4. Results are paginated.
- **Alternatives:** browse a single business's storefront (WF-CUS-05).
- **Failures:** no results → suggestions; search service error → "try again".
- **Data:** `Category`, `Listing`, `ListingVariant`, `Business` (only `ACTIVE`, not hidden).
- **Final state:** a list of visible listings.
- **AC:**
  - Listings of suspended businesses and moderated listings never appear (BR-CAT-08, FR-BIZ-05).
  - "Open now" is computed on the server in the business's time zone (BR-INV-06).
  - Pages are limited and paginated (NFR-05).

## WF-CUS-05 View a business or listing

- **Main steps:**
  1. The business page shows profile, location, hours, fulfilment options, rating and its listings by category.
  2. The listing page shows images, description, attributes, variants with price and availability, and reviews.
- **Alternatives:** a service listing shows duration and description, with no stock (BR-CAT-04).
- **Failures:** listing archived or hidden → 404 with a link to the business; business suspended → 404.
- **AC:**
  - Only available variants can be added to the cart.
  - Out-of-stock variants are shown as unavailable.

## WF-CUS-06 Manage favourites

- **Main steps:** favourite or unfavourite a business (listings: OD-11); view saved businesses.
- **Failures:** target not found → 404 (*CB currently returns 500, TL-10*).
- **AC:** idempotent add and remove.

## WF-CUS-07 Cart, checkout and pay

See [marketplace-and-orders.md WF-ORD-01 to 03](marketplace-and-orders.md).

## WF-CUS-08 Track and manage orders

- **Main steps:**
  1. The customer lists their orders: active or past, paginated.
  2. They open an order and see status, timeline, fulfilment details, payment status and refunds.
  3. Updates appear live.
- **Alternatives:** cancel (WF-ORD-06); request a refund or report a problem (WF-SUP-01); reorder.
- **Data:** `Order`, `OrderItem` snapshots, `PaymentTransaction`, `Refund`.
- **Notifications:** in-app and email on confirmation, ready, completion, cancellation and refund.
- **AC:**
  - Only the ordering customer can see the order.
  - Historical lines show the snapshot, even after the listing changes (BR-ORD-06).

## WF-CUS-09 Write and manage a review

- **Preconditions:** an order `COMPLETED`, with no review yet.
- **Main steps:** rating 1–5, optional text and up to 4 photos; submit; the business rating updates.
- **Alternatives:** edit within the window (BR-REV-02).
- **Failures:** order not completed; duplicate review; invalid image.
- **Data:** `Review`, `MediaAsset`, `Business.rating_*`.
- **Notifications:** the business is notified.
- **AC:**
  - One review per order.
  - Photos are stored in persistent object storage.
  - *CB: exists for the shop and order; storage changes.*

## WF-CUS-10 Report a problem

See [support-and-disputes.md WF-SUP-01](support-and-disputes.md).

## WF-CUS-11 Notifications

- **Main steps:** see the in-app notification list and unread count; mark notifications read; set email preferences for non-essential messages.
- **AC:** essential messages (security, payments, orders) can't be switched off.
