# Admin Portal security (Stage A + A.1)

How the IsokoHub Admin Portal (`/admin/login`, API under `/api/v1/platform`) protects platform accounts, and how to operate it: keys, the owner's emergency recovery, administrator management and the known limits.

Audience: whoever runs the IsokoHub server (the Platform Owner and anyone maintaining the backend).

---

## 1. Accounts and roles

| Role | Created by | Can do |
|---|---|---|
| `PLATFORM_OWNER` | `npm run owner:bootstrap` (terminal, once) | Everything, including managing administrators. Exactly one per database (unique index). |
| `PLATFORM_ADMIN` | `npm run admin:add` (terminal) | Only the permissions given at appointment. Never manages admins, never acts on the owner. |

**Terminal provisioning checks.** `owner:bootstrap`, `admin:add` and `owner:recover` first print the target database (host / database / schema) and check, before any prompt or write:
- every local migration is applied (and no unknown one);
- the migration 5 objects exist and both audit triggers are enabled;
- the platform keys are set.

`admin:add` also refuses until the owner is active, has finished authenticator setup and still holds unused recovery codes, and it asks for the owner's **current authenticator code** (single use, counted toward lock-out) before appointing. The audit record names the owner as actor and the terminal operator in `actor_label`.

There is no public sign-up and no HTTP route that creates an owner or an admin, changes permissions, or changes or replaces the owner. Permission editing and invitations are planned for Stage C.

Platform accounts can't use the shop: shop login and Google sign-in refuse them, and an ordinary shop session of a platform account is refused everywhere.

## 2. Sign-in

1. **Password** at `/admin/login`. Wrong email, wrong password and non-platform accounts all get the same answer.
2. **Two-factor (TOTP)** from an authenticator app (Google Authenticator, Microsoft Authenticator or any RFC 6238 app): 6 digits, 30 seconds, SHA1. On the first sign-in the account sets it up by scanning a QR code; two-factor is turned on only after a correct code. A one-time **recovery code** can replace the authenticator.
3. The session lasts **8 hours**. Sensitive owner actions also need a two-factor code entered **within the last 10 minutes** ("step-up").

After a two-factor reset (section 5 or 6), setup also needs a **one-time enrolment PIN** in addition to the password.

### Protections

| Threat | Protection | Where |
|---|---|---|
| Password guessing from one address | 10 sign-in attempts per address per 15 min | PostgreSQL (`AuthRateLimit`) |
| Guessing one account from one address | 5 failed passwords per email + address per 15 min | PostgreSQL |
| Guessing one account from many addresses | 20 failed passwords per email per 15 min. After that, only addresses **without** a failure for that email in the window may try. | PostgreSQL |
| Code guessing | 20 code requests per address per 15 min; per account, 5 wrong codes (authenticator, recovery code or PIN) lock its codes for 15 minutes | PostgreSQL (`PlatformAuthState`) |
| Code replay | A code is accepted only if its 30-second step is **newer** than the last accepted step for that account (atomic conditional update) | PostgreSQL |
| Token forgery or confusion | Platform tokens: HS256 only, own key `PLATFORM_JWT_SECRET`, issuer `isokohub-platform`, audience `isokohub-platform-api`, type checked (`platform_mfa` ticket ≠ `platform` session), expiry checked, `token_version` re-checked on every request | `src/platform/auth/session.js`, `guard.js` |
| Stolen database rows | TOTP secrets encrypted (AES-256-GCM, key derived from `PLATFORM_SECRET_KEY`); recovery codes and PINs stored only as keyed HMAC-SHA256 hashes | `totp.js`, `enrollmentPin.js` |
| Tampering with history | Audit log is append-only in the database (trigger), see section 8 | migration `5_platform_auth_hardening` |

All counters live in PostgreSQL, so they hold across restarts and across several API processes. Every change is a single atomic SQL statement. Rate-limit keys are SHA-256 hashes: the table holds no email or IP address in clear. If the rate-limit table can't be reached, the sign-in request is **refused** (it fails closed).

**Why the Owner can't be locked out by an attacker.** Every counter expires after 15 minutes; nothing locks an account permanently. The all-addresses limit never blocks an address that hasn't failed for that email. So during an attack the Owner can still sign in with the right password from their own network. The per-account code lock needs the correct password first: an outsider can't trigger it. If something does go wrong, terminal recovery (section 5) also clears the code lock and the all-addresses counter.

`TRUST_PROXY` must be set correctly in production (Render: `1`). Otherwise every request appears to come from the proxy and the per-address limits act as a global limit.

## 3. Keys (`server/.env` locally, Render → Environment in production)

| Variable | Purpose | If changed |
|---|---|---|
| `PLATFORM_SECRET_KEY` | Encrypts TOTP secrets; keys the recovery-code and PIN hashes | **Every enrolled account loses two-factor and its recovery codes.** Rotate only together with a planned re-enrolment of every account (section 5 for the owner, section 6 for admins). |
| `PLATFORM_JWT_SECRET` | Signs Admin Portal sign-in tickets and sessions only | Every Admin Portal session ends; nothing else changes. Safe to rotate at any time. |
| `JWT_SECRET` | Shop sessions and email codes (not the portal) | Unchanged by Stage A.1 |

Rules the server enforces at startup (it names the problem but never prints a value):
- set both platform keys or neither (neither = Admin Portal off, answers `503 PLATFORM_NOT_CONFIGURED`);
- each key must be at least 32 characters;
- all three keys must be different;
- in production, both platform keys are required.

Generate each key separately, in your own terminal, and paste it straight into `server/.env` (never into chat, tickets or commits):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Use different values locally and in production. Keep a copy of the production `PLATFORM_SECRET_KEY` in a password manager: losing it means everyone re-enrols.

## 4. Recovery codes

Ten codes are shown once at enrolment. Each works once; every use is audited. A signed-in account can replace its set (Overview → Recovery codes), which needs a current authenticator code; every earlier code stops working. A password reset never changes two-factor or recovery codes.

## 5. Owner emergency recovery (terminal only)

Use this only when the Owner has lost **both** the authenticator and every recovery code. If the Owner still has one recovery code, they should sign in with it and replace the codes instead.

There is deliberately **no HTTP route** for this. It needs shell access to the server and its database credentials.

1. **Verify the person's identity independently**: in person, or on a phone number or channel you already knew. Never rely only on the message asking for the recovery, and never on email alone.
2. On the server, in an interactive terminal (from `server/`):
   ```bash
   npm run owner:recover -- --email owner@example.com
   ```
   The command:
   - refuses to run without an interactive terminal (it can't be piped or scripted);
   - shows the database host and the owner account, then asks for the owner's email (typed), your full name, the reason, and the confirmation `I VERIFIED THE OWNER`.
3. In one transaction it:
   - removes the owner's authenticator secret and turns two-factor off;
   - deletes every recovery code;
   - ends every owner session;
   - clears the code lock;
   - creates a **one-time enrolment PIN valid for 30 minutes**;
   - writes `platform.owner.recovered` to the audit log with your name and reason.

   It never changes the password, email or role.
4. The PIN is printed **once**. Only its keyed hash is stored. Give it to the owner over a trusted channel.
5. The owner signs in at `/admin/login` with their **password**, enters the PIN, scans the new QR code, enters a code, and saves the new recovery codes. The PIN works once, and 5 wrong entries end it. If it expires, run the command again: a new run replaces the previous PIN.

If the owner has also forgotten the password: they use "Forgot password" first (the email reset never touches two-factor), then follow step 5.

## 6. Administrator management (owner only)

API: `/api/v1/platform/admins`. Every route needs the **owner's** session. Every change also needs a two-factor code from the last 10 minutes and a **reason** (5–500 characters, kept in the audit log). Admins can't call any of these, not even on themselves.

| Action | Effect |
|---|---|
| `GET /admins`, `GET /admins/:id` | Status, permissions, two-factor state, recovery codes left, pending PIN, code lock. Never a secret or hash. |
| `POST /admins/:id/suspend` | `ACTIVE → SUSPENDED`; sessions end at once |
| `POST /admins/:id/restore` | `SUSPENDED → ACTIVE` (they sign in again) |
| `POST /admins/:id/revoke` | `ACTIVE/SUSPENDED → REVOKED`, **permanent**: sessions end; authenticator and recovery codes are removed; history is kept. Reappointment needs a new appointment of a **new** account (`admin:add` refuses a revoked one). |
| `POST /admins/:id/sessions/end` | Ends every session; status unchanged |
| `POST /admins/:id/2fa/reset` | Removes the authenticator and recovery codes, ends sessions, returns a **one-time enrolment PIN** (30 minutes) **once** to the owner, who passes it on over a trusted channel. The admin then re-enrols with password + PIN. Not for revoked admins. |

The owner is never a valid target (404), and status changes are conditional on the locked row: two simultaneous requests can't both apply. Every change is audited with the before and after state. There is no endpoint to appoint an admin, edit permissions or change the owner.

## 7. Audit log

Recorded actions include:
- `platform.login.*`, `platform.2fa.*`, `platform.codes.locked`;
- `platform.recovery_code.*`, `platform.recovery_codes.regenerated`;
- `platform.enrollment_pin.failed`, `platform.step_up`, `platform.logout`;
- `platform.owner.recovered`, `platform.admin.*`;
- `platform.password.reset_requested`, `platform.password.reset`;
- `platform.shop_login.refused`, `platform.google_login.refused`;
- `owner.bootstrap`, `admin.add`.

Each row stores:
- the actor (`actor_id`, and `actor_label`, their email or `terminal: <name>` at the time);
- the role, target, reason, details and client IP.

No password, code, PIN, key or token is ever written to it.

### Written reasons: required vs routine

Actions that are security-related, hard to undo, or affect someone's rights always require a reason of 5–500 characters (`parseReason`, `platform/actors.js`). Examples: suspend or reinstate, approve or reject, delete, permissions and responsibilities, two-factor resets, owner security, enforcement, purges.

Routine actions use `routineReason` (`platform/reasons.js`). While the owner setting **"Written reason optional for routine actions"** (`audit.routine_reason_optional`, Security group, default ON) is ON, their reason may be left empty; the audit row is still written, with `reason = null`. Turning the setting OFF makes them require a reason again. Routine actions: ending sessions (admins, customers, business owners, staff), resending an admin invitation, sending a customer password reset, staff invitations, business private notes, categories, deleting a collection, replacing or resetting site images, publishing page content, deleting used media, Admin Portal copy, support assignment, notes and "in progress", vacancy announce, archive, unarchive and document removal, investigation housekeeping (open, assign, note, evidence, findings, close, reopen), storage quotas, restoring quarantined files, manual backups, sync requeue and import-error resolution, and non-Security platform settings.

The Admin Portal shows the reason box as "(optional)" for these. `GET /platform/auth/me` returns `routineReasonOptional`.

## 8. Append-only audit records

Migration `5_platform_auth_hardening` adds database triggers that refuse:
- `DELETE` of any audit row;
- `TRUNCATE` of the table, including `TRUNCATE … CASCADE` from another table;
- any `UPDATE`, except the one PostgreSQL makes itself when an actor's account is deleted (`actor_id → NULL`).

`actor_label` keeps the attribution after that.

**Limits.** A database superuser, or the table owner (on Neon that is also the role the application connects as), can still disable or drop the triggers, or restore an older branch or backup. The triggers stop mistakes and tampering through the application. They don't protect against someone holding the database owner's credentials: protect those credentials, and consider exporting the audit log to separate storage later.

**Seeding.** `npm run db:seed` no longer uses `TRUNCATE`. It only runs on a database it can prove holds nothing but its own sample data, and it refuses when:
- `NODE_ENV` is `production`;
- the audit log has any record;
- any platform account (owner or admin) exists;
- any user's email is not a seed address (`@campusbite.test`).

When allowed, it deletes the sample rows in one transaction (never touching `AuditLog`) and restarts the id sequences. It never truncates or resets a shared database; to start over there, use a fresh Neon branch.

## 9. Logging

- 500 errors are logged as name, code, the first line of the message (emails and connection strings redacted) and stack frames. They never include the full Prisma error, whose message can quote query values.
- Prisma's own warnings and errors are printed the same way.
- Secrets are never printed by the platform code or the terminal commands, except the enrolment PIN, which `owner:recover` prints once on purpose.

## 10. Testing

```bash
# from server/, against an ISOLATED database only (e.g. a Neon test branch)
PLATFORM_TEST_DATABASE_URL="<test branch URL>" npm run test:platform
npm run test:platform:unit   # no database
```

The harness:
- refuses to run if `PLATFORM_TEST_DATABASE_URL` uses the same host as `DATABASE_URL`/`DIRECT_URL` in `server/.env`;
- uses random keys of its own and throwaway `platformtest+…@example.test` accounts;
- starts the API with `TRUST_PROXY=1`, sending each request from its own test address.

Optional: point `PLATFORM_TEST_QR_TOOLS` at a folder (outside the project) holding `jsqr` and `pngjs` to also decode the QR image the way a phone does.

| File | Covers |
|---|---|
| `auth.test.js` | the 118 Stage A checks (sign-in, isolation, setup, recovery codes, step-up, password reset, audit) |
| `session.test.js` | token validation (wrong key, issuer, audience, algorithm, `none`, expired, type confusion), configuration rules |
| `persistence.test.js` | replay, lock-out and rate limits across two API processes and a restart; owner not locked out |
| `admins.test.js` | owner-only admin operations, step-up, reasons, targets, races, 2FA reset with PIN, permanent revocation |
| `recovery.test.js` | terminal recovery: TTY refusal, identity checks, PIN expiry, single use, failures, sessions, audit |
| `audit.test.js` | append-only trigger (DELETE, UPDATE, TRUNCATE), `actor_label` after deletion, shop-side events, safe 500 logs |
| `provisioning.test.js` | terminal checks before prompts, one-owner rule, owner code for `admin:add`, seed guard (on a throwaway database it creates and drops) |
| `totp.unit.test.js` | RFC 6238 vectors, drift window, encryption, hashing |

**Never** pass a real database to `prisma migrate diff --shadow-database-url` or `migrate dev`: Prisma resets the shadow database.

## 11. Applying migration 5 to a database

Migration 5 only adds:
- the `AuditLog.actor_label` column (backfilled from existing actors);
- the `PlatformAuthState` and `AuthRateLimit` tables and the `AuthRateLimit` index;
- two trigger functions and two triggers.

It changes or removes nothing existing. To apply it: back up or branch the database first, then run `npm run db:deploy` with that database's credentials. Run `npm run db:status` before and after.

## 12. Temporary two-factor suspension and Operations CLI

The Operations CLI is `npm run ops -- help` (area help: `npm run ops -- help <area>`); every
registered command also has a direct `npm run <command>` alias. Check the printed database target
before any write: aliases use the environment configured for the current process. Read-only
commands use a PostgreSQL connection configured `default_transaction_read_only=on`; writes show
the database target, require a real interactive terminal, a typed confirmation and a reason.
Restoring or granting access also requires the Owner's current authenticator code. List commands
print bordered tables by default, or one card per record when the table is wider than the terminal
(`--layout table|cards` chooses); `--json` keeps machine-readable output available. Progress and
prompts use stderr. Password and authenticator prompts display only asterisks, never the entered
characters. Personal data is masked unless the Owner reveals it, and secrets are never shown (section 13).

This section describes the CLI as it works today. On 2026-12-14 the Platform Owner approved a
unified CLI requirement, **not yet implemented**. It covers an interactive numbered menu
(`npm run ops`), direct execution of every command, and one complete command registry with
discovery commands. It keeps the same services, authorization, environment rules, safety steps and
audit described here. The requirement is specified once, in
`docs/implementation/stage0-validation-report.md` §G.11.

There can be only one platform Owner. `owner:bootstrap` is for the initial setup when no Owner
exists; it must not be used to create a second one. If the existing Owner has not enrolled 2FA,
sign in as that Owner at `/admin/login` and complete the first-time authenticator setup before
appointing an Admin. A desktop authenticator can generate the TOTP code; a smartphone is not
required. Save the recovery codes when they are issued. Admin onboarding is separately authorized
by the Owner and requires the Admin to complete their own 2FA setup. No CLI command bypasses these
requirements.

The Owner may temporarily suspend their own two-factor enforcement, and may do so for an active
administrator, for a whole number of 1–72 hours. The Owner's current authenticator code is
required to start or end the suspension. Existing authenticator secrets and recovery codes are
preserved. The suspension expiry and all enforcement decisions use PostgreSQL
`CURRENT_TIMESTAMP`; the API checks it during sign-in and on every platform session request.
When the suspension is active, only reads and logout are allowed. A session created during the
suspension cannot pass step-up or remain valid after expiry; the account must sign in again with
two-factor. A worker records expiry and attempts the restoration notice, but enforcement does not
depend on that worker. The Owner's lost-authenticator procedure remains the separate
`owner:recover` / `owner:reset-2fa` process.

Temporary suspension fields are added by `a_temporary_platform_2fa`. Rehearse all migrations on
an isolated Neon branch; do not apply them to the shared development database without approval.

## 13. Personal data in the terminal, and the administrator journey

### Masked by default, revealed only by the Owner

Every terminal command masks personal data: email addresses (including pending email changes and
platform emails), phone numbers (including an applicant's alternative phone), postal addresses and
IP addresses. Example: `ka***@gm***.com`, `*******768`, `KG *** (27 characters)`, `196.12.*.*`.
Names stay visible.

The platform Owner may reveal them on a **read** command:

```bash
npm run customer:list -- --show-private
npm run customer:show -- --id 42 --show-private
npm run ops -- vendor:list --show-private --json
```

`--show-email` is the older spelling and now goes through the same check. A reveal:

1. reads the data on the read-only connection, as always;
2. needs an interactive terminal (refused before any prompt otherwise), then asks for the
   operator's name and the **Owner's current authenticator code**: the same check as every
   Owner-approved command (single use, wrong codes count toward the Owner's lock-out);
3. writes one audit record **before** anything unmasked is printed: action
   `platform.personal_data.revealed`, actor = the Owner, `actor_label` = `terminal: <operator>`,
   details = command, categories (`email`, `phone`, `address`, `ip`), record ids and count. The
   values themselves are never recorded. If the code is wrong or the record can't be written,
   nothing is shown.

The power is `personal_data.reveal`, an owner-only permission: it can never be granted to an
administrator (`resolvePermissions` refuses it). Write commands refuse `--show-private`; their
previews are always masked. The check and the audit write run in a separate helper process
(`scripts/ops/reveal.js`) on the normal connection, because read commands keep their read-only one.
The code reaches that process over stdin, never the command line.

### Never shown, to anyone

Passwords and password hashes, reset and session tokens, JWTs, sign-in tickets, TOTP secrets and
manual keys, recovery-code values and their hashes, enrolment PINs (except the one-time print of the
command that issues one), WebAuthn challenges and credential ids, and every key or connection
string. They are replaced by `[redacted]` in tables and JSON, revealed or not. Counts and yes/no
flags about them stay visible (`recoveryCodesLeft: 9`, `hasPassword: true`). For these, use the
management actions instead: `owner:recovery-codes:regenerate`, `admin:reset-2fa`,
`admin:password-reset`, `*:sessions:revoke`.

### Full lists

`customer:list`/`customer:search`, `vendor:list`/`vendor:search`, `admin:list`/`admin:search` and
`owner:list` show every recorded field (activity, verification, suspension, approval, security
counts, last platform sign-in from the audit log). Filters, ordering, paging and `--json` are those
of the existing services; the extra fields come from `src/platform/reports/directory.js`
(terminal-only, read-only; the Admin Portal API is unchanged). Customer and vendor sign-ins are
**not recorded** by IsokoHub, and the lists say so instead of guessing.

### Administrator journey and recruitment pipeline (read-only)

```bash
npm run admin:journey -- --application 12      # a recruited candidate, steps 1–17
npm run admin:journey -- --id 140              # any administrator (direct: steps 1–11 are N/A)
npm run recruitment:pipeline -- --stage review --vacancy-id 3 --from 2026-12-01 --to 2026-12-31
```

Each step is DONE, WAITING (with who must act), NOT STARTED, FAILED (rejected, declined, expired,
revoked or not sent) or UNKNOWN (no record proves it). Nothing is inferred from a later stage: an
interview that was scheduled but never marked completed stays WAITING even after approval. Step 13
is the email provider (Brevo) accepting the invitation, which is not inbox delivery and not the
applicant accepting it (step 14). Interviews and assessments have no result field yet; see
[recruitment-outcomes-proposal.md](implementation/recruitment-outcomes-proposal.md).
