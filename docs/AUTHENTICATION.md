# Authentication and email

How sign-up, sign-in, email verification, password reset, Google sign-in and email delivery work in IsokoHub, and how to configure them.

## 1. Architecture at a glance

```
client/src
  stores/auth.js                    the ONLY place the frontend calls /auth
  views/auth/*View.vue              pages: Login, Register, VerifyEmail, ForgotPassword (3 steps), GoogleCallback
  components/auth/                  AuthAlert (messages), GoogleButton, CodeInput (6-digit code),
                                    PasswordInput (password field with show/hide eye button)
  lib/authForm.js                   instant client checks (same wording as the server) + focusField()
  lib/authRedirect.js               where to go after sign-in

server/src
  config/env.js                     reads + validates every environment variable at startup
  routes/auth.js                    HTTP layer only: rate limits, request -> service -> JSON
  services/authService.js           business rules (register, login, verify, reset, Google matching)
  services/authTokens.js            one-time email codes and reset tickets (hashing, expiry, attempts, resend limits)
  services/googleOAuth.js           talks to Google (code exchange, ID-token verification)
  services/email/emailService.js    picks template + delivery; never throws
  services/email/brevoClient.js     talks to the Brevo HTTPS API; knows nothing about auth
  services/email/templates.js       all email wording and HTML
  middleware/auth.js                checks the session token on protected routes
  utils/session.js, validation.js   token signing, public user shape, input validators
```

**Form behaviour (all auth pages):**
- **Validation and submitting:** fields are checked in the browser first, with the server's wording. Forms use `novalidate`, so the browser's own popups don't show. Submit buttons ignore clicks while a request is running.
- **Clearing:** a field is cleared only after its request succeeds; after any error, everything typed stays in place. A wrong value is selected, so typing replaces it.
- **Focus:**
  - Each page focuses its first field when it opens, except on touch screens (`pointer: coarse`), where that would pop the keyboard up unasked.
  - Each step of the forgotten-password flow focuses its own first field: email, then code, then **New password**.
- **Code field:** one input (placeholder `123456`). It accepts typing, pasting (spaces and dashes are dropped) and phone autofill, and submits by itself at 6 digits.
- **Server errors:** 5xx responses show "Something went wrong on our side…", never the raw error. No response at all shows "Can't reach the server…".

Each layer only talks to the one below it. To change email wording, edit `templates.js`. To switch email provider, replace `brevoClient.js`. Neither change touches auth logic.

### Sessions

- A successful sign-in returns a signed **JWT**, which the frontend stores and sends as `Authorization: Bearer …`. Because the browser never sends it automatically (it isn't a cookie), CSRF attacks don't apply to the API.
- Lifetime: `JWT_EXPIRES_IN` (default 7 days).
- Every token carries the user's `token_version`. `middleware/auth.js` checks it against the database on each request, so bumping it **revokes all older tokens**. That happens on:
  - password change (the current device gets a fresh token),
  - password reset,
  - **Sign out everywhere**,
  - linking Google to an account whose email was never confirmed.
- **Log out** on one device just deletes the token from that browser. A copy of the token stolen before then would keep working until it expires or until "Sign out everywhere" is used.
- If the API answers 401 to a signed-in request, the frontend signs out and opens the login page with "Your session has expired".

### Database

The migration `server/prisma/migrations/1_auth_email_google` adds:
- to `User`:
  - `email_verified_at`;
  - `google_id` (unique);
  - `token_version`;
  - and lets `password_hash` be empty (Google-only accounts).
- a new `AuthToken` table, which holds the one-time email codes (verification and password reset).

Accounts that existed before this migration were marked verified so nobody was locked out.

## 2. Flows

### Registration
1. `POST /auth/register` with `{ name, email, password, role, phone? }` creates a customer or vendor account. Careers applicants may instead call `POST /auth/register/candidate` with `{ name, email, password, phone? }`; the server forces the `CANDIDATE` role and ignores any supplied role. The password must be 8–72 characters.
2. The email is trimmed and lower-cased (`normaliseEmail` in `server/src/utils/validation.js`, used everywhere), then checked for duplicates. A duplicate gets 409 `EMAIL_TAKEN`: "An account with this email already exists. Please sign in instead." The password is hashed with bcrypt (cost 12).
   - **Simultaneous sign-ups:** the check above is only for a friendly message. The real guarantee is the database's unique index on `User.email`. If two requests race past the check, the second insert fails with Prisma error `P2002`, which is turned into the same 409, never a 500. Tested with 5 parallel sign-ups: one succeeds, four get 409, one row exists.
   - Missing fields get their own messages: "Name is required", "Email is required", "Password is required".
3. The account is created **unverified**, and a 6-digit code is emailed.
4. The response is `{ status: "VERIFICATION_REQUIRED", email, emailVia }`. No session token is issued yet. Both registration routes use the same email-verification flow. `emailVia` is:
   - `"brevo"`: Brevo accepted the email;
   - `"console"`: development mode, the email was printed in the server terminal and not sent;
   - `null`: sending failed. The page tells the user and offers "Send a new code".

Candidate accounts are restricted to careers, their own application records and private application documents. They cannot use customer order APIs, vendor workspaces or business-staff endpoints. Applying never grants platform administration privileges; appointment remains a separate Owner-controlled onboarding flow. The regular registration endpoint deliberately continues to allow only customer and vendor roles.

### Email verification (one-time code)
- **One mechanism:** a 6-digit code, shown in the email both as text and inside a one-click link (`/verify-email?email=…&code=…`).
- **Expiry:** `EMAIL_VERIFICATION_EXPIRES_IN` (default 15m).
- **One-time use:** a code works once, and a new code cancels the old one.
- **Attempt limit:** 5 wrong guesses cancel the code.
- **Resend limits:** at most 1 email per minute and 5 per hour per account. There's also a per-IP rate limit.
- **Storage:** only an HMAC-SHA256 of the code (keyed with `JWT_SECRET`) is stored.
- **Code in the link:** the one-click link carries the email address and the code in its URL (`/verify-email?email=…&code=…`). That URL may be recorded in the browser's history and, depending on the hosting provider's request-logging behaviour, in the frontend host's request logs. Anyone who obtains an unused, unexpired code could use it to confirm that unverified account and be signed in to it. The code's expiry (`EMAIL_VERIFICATION_EXPIRES_IN`), single use and 5-attempt limit narrow this window but do not remove it. See [§7](#7-known-security-limitations).
- **On success:** the email is marked verified, a welcome email is sent, and the user is signed in.

Why a code and not only a link? A code also works when the email is opened on a phone and the sign-up happened on a laptop. Password reset uses the same kind of code.

### Sign-in
- `POST /auth/login` answers each case differently, so people know what to do next:

  | Case | Status, code | Message |
  |---|---|---|
  | email or password missing | 400 `EMAIL_REQUIRED` / `PASSWORD_REQUIRED` | "Email is required" / "Enter your password" |
  | no account with that email | 401 `ACCOUNT_NOT_FOUND` | "We couldn't find an account with that email. Check it, or create an account." |
  | account has no password (Google only) | 401 `GOOGLE_ACCOUNT` | use "Continue with Google", or reset the password to add one |
  | wrong password | 401 `INVALID_PASSWORD` | "Incorrect password. Try again or reset it." |
  | 10 failed tries for one email in 15 min | 429 `TOO_MANY_FAILED_LOGINS` | wait 15 minutes or reset the password |

  Every case still makes one bcrypt comparison (a dummy hash for unknown emails), so response times don't differ.
- **Account enumeration: a security decision that must be reviewed before public launch.** Separate "no account" and "wrong password" messages let anyone check whether an email address is registered. This behaviour was chosen for usability during the prototype; it has not been approved for a public launch. The current behaviour is unchanged and is limited by:
  - the per-IP limit (30 sign-in requests per 15 minutes);
  - a per-email limit on failed sign-ins (10 per 15 minutes, counted on the normalised email, successful sign-ins not counted). This also stops password guessing against one account from many addresses;
  - password reset and resend-code answers stay generic, so those endpoints reveal nothing extra.

  To switch back to one shared message, make `NO_ACCOUNT` and `WRONG_PASSWORD` in `authService.js` return the same text and code.
- **Account status:** the `User` table has a suspended/disabled column for ordinary accounts; platform accounts have separate portal controls.
- **Owner switch:** Admin Portal → Settings → Sign-up. "New accounts must confirm their email" (`accounts.email_verification_required`, ON/OFF, default ON) plus "Account types that must confirm their email" (`accounts.email_verification_roles`, checkboxes Customer / Shop-Seller / Candidate, default all ticked). An account must confirm its email only when the switch is ON **and** its type is ticked. Otherwise `POST /auth/register` answers `status: "SIGNED_IN"` with a session and sends no code, the account can sign in (and a candidate can apply), and it can confirm later from its account settings ("Confirm your email" card: the code box appears after "Send code"). If the rule later covers an unconfirmed account, it is asked for a code at its next sign-in. `GET /auth/signup-options` returns `{ emailVerificationRequired: { CUSTOMER, VENDOR, CANDIDATE } }` for the sign-up page.
- Sign-up asks for the password twice ("Confirm your password", checked in the browser only).
- Correct password but unverified email: 403 `EMAIL_NOT_VERIFIED` with `codeSent`. A code that is still valid is kept (signing in never silently replaces it); a new code is emailed only when no usable code is left (expired, used or locked, and subject to the resend limits). The page moves to "Confirm your email", where the user asks for a new code themselves with "Send a new code".

### Forgotten password (6-digit code)
Three steps on one page (`/forgot-password`):

1. **Email.** `POST /auth/forgot-password { email }` always gives the same answer, whether or not the email has an account. If it does, a 6-digit code is emailed. The email is sent in the background so the response time doesn't reveal the difference.
2. **Code.** `POST /auth/reset-password/verify { email, code }`.
   - **Expiry:** `PASSWORD_RESET_EXPIRES_IN` (default 10m).
   - **One-time use:** the code works once, and a new code cancels older ones.
   - **Attempt limit:** 5 wrong guesses cancel it.
   - **Resend:** by calling step 1 again, at most once a minute and 5 times an hour.
   - **Same answer every time:** a wrong code, an expired code, a used-up code and an unknown email all get the identical response (`RESET_CODE_INVALID`), so the endpoint can't reveal accounts.
   - **On success** it returns `{ resetToken, expiresInMinutes: 10 }`.
3. **New password.** `POST /auth/reset-password { resetToken, password }`.
   - **The reset token is single-use.** It's a signed, 10-minute ticket carrying the account's `token_version`. Changing the password bumps that number, so the same ticket can't be used twice.
   - **It isn't a login.** Session checks reject it, and a login token can't be used as a reset ticket.
   - **On success:** the password is hashed with bcrypt, all sessions are revoked, any unused reset codes are cancelled, a security notice is emailed, and the user is signed in.

Only an HMAC of each code is stored. Codes never appear in API responses or logs, except in development's console-email mode, which exists to show the email.

Old reset-link emails (from before codes) open `/reset-password`, which now redirects to this page with an explanation.

### Google sign-in
This is the server-side OAuth 2.0 authorization-code flow. The client **secret** never leaves the server.

1. The button navigates to `GET /api/v1/auth/google?role=…&redirect=…`.
2. The server stores a random `state`, plus the role and return path, in a 10-minute `HttpOnly`, `SameSite=Lax` cookie, then redirects to Google.
3. Google redirects to `GOOGLE_CALLBACK_URL`. The server:
   - checks `state` (CSRF protection);
   - exchanges the code using the secret;
   - verifies the ID token with Google's `tokeninfo` endpoint (it must be issued to *our* client id by Google and not expired).
4. Account matching:
   - **Same Google account** (`google_id`): sign in.
   - **Same email, and Google says the email is verified**: link Google to that account.
     - If the existing account had **never confirmed its email**, its password is removed and its sessions revoked, because someone else may have registered that address.
     - A "Google sign-in added" security email is sent.
   - **Otherwise:** create a new verified account, with no password and the role chosen on the page (default Student).
   - **Refused:**
     - Google accounts whose email Google hasn't verified;
     - an email already linked to a *different* Google account.
5. The server redirects to `CLIENT_URL/auth/google#token=…`. The `#fragment` is never sent to any server, and the page removes it immediately.

Cancelling on Google's screen comes back as "Google sign-in was cancelled."

### Rate limits (per IP, 15 minutes; plus one per email for failed sign-ins)

| Endpoints | Limit |
|---|---|
| login, register, Google | 30 |
| verify code, reset check/submit | 30 |
| resend code, forgot password (anything that sends email) | 10 |
| failed sign-ins **per email address** (not per IP) | 10 |

The reset-code and reset-password endpoints share the 30-per-15-minutes limit with code verification.

## 3. Email delivery (Brevo HTTP API)

- `brevoClient.js` sends `POST https://api.brevo.com/v3/smtp/email` over HTTPS with the `api-key` header. It uses a 10-second timeout, and every failure becomes an `EmailDeliveryError` whose message names the HTTP status, never the key.
- `emailService.js` never throws. A failed email is logged (`Email "verify-email" to user #12 failed: …`) and reported to the caller, so sign-up still succeeds and the user can resend.
- "Accepted by Brevo" does not mean "in the inbox": emails can still bounce or land in spam. Check Brevo's **Transactional → Logs** for the real outcome.
- **Without Brevo keys (development only)**, emails are printed in the API's terminal and *not sent*. Production refuses to start without them.
- Platform Admin invitations also record `CREATED`, `SENDING`, `ACCEPTED_BY_PROVIDER`, `NOT_SENT`, or `FAILED`, along with the safe error code and Brevo message ID when available. Existing invitations from before tracking was added show `UNKNOWN` rather than implying that they were never sent. The Owner Portal shows email status separately from the invitation's pending/accepted/expired/revoked state. There is no delivery webhook configured, so the app does not claim `DELIVERED`; use Brevo Transactional Logs to confirm a message's later delivery or bounce result.
- Production `CLIENT_URL` entries must be HTTPS origins (no paths, query strings, or fragments); the first origin is used in email links. The frontend's `VITE_API_URL` must point to the deployed API over HTTPS and end in `/api/v1`.

### Templates (`server/src/services/email/templates.js`)

| Template | Sent when |
|---|---|
| Verification code | sign-up, resend, sign-in attempt while unverified |
| Password reset code | forgot password (and resend) |
| Welcome | email confirmed, or new Google account |
| Password changed (security) | password changed or reset |
| Google sign-in added (security) | Google linked to an existing account |
| Platform Admin invitation | The Owner appoints an administrator; the single-use link verifies mailbox access, then starts password and mandatory 2FA onboarding |

Each template has an HTML version (single-column, inline styles, works on phones and in dark-mode clients) and a plain-text version. Links are built from `CLIENT_URL`.

## 4. Configuration

All variables live in `server/.env` locally (git-ignored) and in the Render backend's **Environment** tab in production. `server/.env.example` documents each one. The server validates them at startup and lists any problem by **name only**.

| Variable | Required | Notes |
|---|---|---|
| `NODE_ENV` | Render: `production` | Production also requires Brevo and a 32+ character `JWT_SECRET` |
| `PORT` | no (3001) | Render sets this itself |
| `CLIENT_URL` | yes in production | HTTPS frontend origins, comma-separated. All may call the API (CORS); the first is used for links in emails and after Google sign-in |
| `DATABASE_URL`, `DIRECT_URL` | yes | Neon pooled and direct links (see the README) |
| `JWT_SECRET` | yes | Long random string. Changing it signs everyone out and cancels codes already emailed |
| `JWT_EXPIRES_IN` | no (7d) | |
| `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` | production | Both or neither |
| `BREVO_SENDER_NAME` | no (IsokoHub) | |
| `EMAIL_VERIFICATION_EXPIRES_IN` | no (15m) | Format `15m` or `1h` |
| `PASSWORD_RESET_EXPIRES_IN` | no (10m) | Lifetime of the reset code |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | Both or neither. Without them the Google button is hidden |
| `GOOGLE_CALLBACK_URL` | with Google | Must end in `/api/v1/auth/google/callback` and match Google Console exactly |
| `TRUST_PROXY` | Render: `1` | So rate limits see real client IPs |
| `PLATFORM_SECRET_KEY` | production (Admin Portal) | 32+ characters, distinct from the other keys. Encrypts two-factor secrets; changing it forces every platform account to re-enrol. See `docs/PLATFORM_SECURITY.md` |
| `PLATFORM_JWT_SECRET` | production (Admin Portal) | 32+ characters, distinct. Signs Admin Portal sessions only; changing it signs everyone out of the portal |

The frontend has **no secrets**. Its only variable is `VITE_API_URL`, the public API address.

### Getting a Brevo API key
1. Sign in at brevo.com, then go to **SMTP & API → API Keys** and generate a new key. Give it permission to send **transactional emails**; a key without that permission gets `403 permission_denied … "transactional.email"`.
2. Under **Senders, Domains & Dedicated IPs → Senders**, add and verify the address you'll send from. That address is `BREVO_SENDER_EMAIL`. For better deliverability, also authenticate your domain (DKIM/SPF) there.
3. If you enable **Authorised IPs** on the account, add your server's IP, or Brevo will refuse the requests.
4. Put the key in `server/.env` (and later in Render). Never paste it into chat or commit it.

### Getting Google OAuth credentials
1. Go to console.cloud.google.com and create or select a project.
2. **APIs & Services → OAuth consent screen**: app name IsokoHub, your support email, scopes `openid`, `email`, `profile`. While the app is in *Testing*, add your Google accounts as test users.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application.**
   - Authorized JavaScript origins: `http://localhost:5173`, plus your Render frontend URL later.
   - Authorized redirect URIs:
     - `http://localhost:3001/api/v1/auth/google/callback` (local, straight to the API);
     - `https://YOUR-API.onrender.com/api/v1/auth/google/callback` (Render, add later).
4. Copy the Client ID and Client secret into `server/.env` and set `GOOGLE_CALLBACK_URL` to the matching redirect URI.

## 5. Testing

From `server/`:

```bash
npm run test:auth    # 91 checks; starts its own API, uses throwaway accounts, cleans up
npm run test:smoke   # existing ordering / realtime checks (needs the demo seed)
PLATFORM_TEST_DATABASE_URL=… npm run test:platform   # Admin Portal security suite: isolated test database only (docs/PLATFORM_SECURITY.md §10)
```

**Local or development database only.** Both tests write to the database that `DATABASE_URL` in `server/.env` points to: `test:auth` creates and deletes accounts and auth tokens, and `test:smoke` creates real orders. Never run them with Neon or production credentials.

`test:auth` forces console email mode (it never sends real email and never uses your Google credentials). It reads the codes and links from the printed emails. It covers:
- registration and validation;
- duplicate emails;
- unverified sign-in;
- wrong and correct codes, the attempt limit and reuse;
- protected routes and roles;
- forgot password by code: wrong, expired, reused and used-up codes, resend cooldown, single-use reset token;
- session revocation on reset, password change and sign out everywhere;
- Google start and callback handling (state cookie, cancel, open-redirect protection);
- Google account-matching rules;
- Brevo failures: a real call with a bad key, a simulated network failure, and sign-up while Brevo is failing.

What it cannot test: a real Google login (that needs a person at Google's screen) and real inbox delivery. Test those by hand once the credentials are set.

## 6. Render (when you deploy)

Backend service → **Environment**:

```
NODE_ENV=production
TRUST_PROXY=1
CLIENT_URL=https://YOUR-FRONTEND.onrender.com
DATABASE_URL=…            (Neon pooled)
DIRECT_URL=…              (Neon direct)
JWT_SECRET=…              (new 64+ char random value, not the local one)
BREVO_API_KEY=…
BREVO_SENDER_EMAIL=…
BREVO_SENDER_NAME=IsokoHub
GOOGLE_CLIENT_ID=…
GOOGLE_CLIENT_SECRET=…
GOOGLE_CALLBACK_URL=https://YOUR-API.onrender.com/api/v1/auth/google/callback
PLATFORM_SECRET_KEY=…     (new random value, 32+ chars, not the local one; keep a safe copy)
PLATFORM_JWT_SECRET=…     (new random value, 32+ chars, different from every other key)
```

- **Backend build command:** `npm install && npm run db:deploy`. This applies pending migrations and never resets data.
- **Never include a seed command in the Render build or start command**: not `npm run db:seed`, `npm run db:seed:nearby` or `node prisma/seed.js`. `db:seed` empties every table (`TRUNCATE … RESTART IDENTITY CASCADE`) and would wipe the production database on every deploy. The start command should only start the API.
- A fresh, empty database can receive every migration through `db:deploy`. The production database's current migration state, however, has not been verified. Do not run, baseline or resolve migrations against production until its state has been separately assessed and explicitly approved (see README §4).
- **Frontend:** set `VITE_API_URL=https://YOUR-API.onrender.com/api/v1` (it must end in `/api/v1`), and add a rewrite of `/*` to `/index.html` so links such as `/verify-email` and `/reset-password` open the app.
- **Google Console:** add the Render redirect URI and the frontend origin.

## 7. Known security limitations

These are existing behaviours, documented so they are reviewed before any public launch. None is changed by this document.

- **Vendor self-registration is unrestricted.** `POST /auth/register` accepts `role: "VENDOR"` from any visitor (and Google sign-in accepts `role=VENDOR` for new accounts). After confirming their email, that person can create a shop (`POST /vendor/profile`) and open it for orders (`PATCH /vendor/status`) without any approval, invitation or identity check. Before public launch, vendor accounts need an approval or invitation step.
- **Account enumeration on sign-in.** Sign-in reveals whether an email is registered. See [Sign-in](#sign-in).
- **Verification codes in links.** The verification link puts the code in the URL. See [Email verification](#email-verification-one-time-code).
