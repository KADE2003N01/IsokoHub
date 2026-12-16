// Changing the role-wide sign-in two-factor policies (Stage 2; decisions D1–D6, 2026-12-16).
// Reading and enforcement live in loginPolicy.js; this module is the only writer.
//
//   status(actor)                 owner (portal) or terminal: both policies, as they apply now
//   change(actor, input, req)     owner (portal) or terminal; one atomic save for one or both roles
//   processExpired()              worker: records automatic restoration, sends pending notices
//
// Relaxing a policy (sign-in without the code) needs, in the SAME request:
//   - the owner's password (always, portal and terminal);
//   - the owner's current authenticator code (portal: checked here; terminal: the CLI already
//     checked it, actor.ownerVerified);
//   - a reason (5–500 characters);
//   - a duration of 15, 30, 60 or 240 minutes, or "indefinite", which also needs the typed
//     confirmation phrase.
// A policy that is already relaxed is never extended: it must be restored first (409).
// Restoring (code required again) needs only a reason: it can only strengthen sign-in, and the
// owner may have lost the phone. In the terminal it needs no owner code (emergency restoration),
// but still the interactive terminal, typed confirmation, operator name and reason.
//
// Every change and every automatic restoration is audited (platform.login_2fa_policy.*) in the
// same transaction as the write. Notices go out after the commit: Owner policy → the owner;
// Admin policy → the owner and every ACTIVE administrator (D6). Delivery is tracked per
// recipient inside the policy row and retried by the worker (at most 5 attempts).
//
// Nothing here touches authenticator secrets, recovery codes or security keys. Ends of timed
// relaxations come from the database clock. Policy changes are serialized with a transaction-
// scoped advisory lock, so two owners/terminals can't interleave a read-check-write.
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import prisma from "../../utils/prisma.js";
import { AppError } from "../../utils/errors.js";
import * as audit from "../audit.js";
import * as email from "../../services/email/emailService.js";
import * as mfa from "./mfaState.js";
import { authorize, auditActor, auditDetails, parseReason, CONFLICT } from "../actors.js";
import { POLICY_KEYS, UNTIL_FORMAT, current } from "./loginPolicy.js";

export const ROLE_NAMES = Object.freeze({ owner: "PLATFORM_OWNER", admin: "PLATFORM_ADMIN" });
const NAME_OF_ROLE = { PLATFORM_OWNER: "owner", PLATFORM_ADMIN: "admin" };
const LABEL = { PLATFORM_OWNER: "Platform Owner", PLATFORM_ADMIN: "Platform Admin" };
export const DURATION_MINUTES = Object.freeze([15, 30, 60, 240]);
export const INDEFINITE = "indefinite";
export const CONFIRMATION_PHRASE = "DISABLE SIGN-IN CODES UNTIL RESTORED";
const LOCK_KEY = "isokohub.login_2fa_policy";
const NOTICE_MAX_ATTEMPTS = 5;
const NOTICE_RETRY_SECONDS = 120;

const VALIDATION = (msg) => new AppError(msg, 400, "VALIDATION");
const REAUTH_FAILED = () => new AppError("Your password is incorrect. Nothing was changed.", 400, "PLATFORM_REAUTH_FAILED");
const UTC_ISO = Prisma.sql`'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/** Who may change: the owner in the portal (never an admin), or the terminal (see header). */
function authorizeChange(actor, { relaxes }) {
  if (actor?.kind === "terminal") {
    // Relaxing is granting (the owner's code, checked by the CLI); restoring is a removal.
    return authorize(actor, { kind: relaxes ? "grant" : "remove" });
  }
  return authorize(actor, { ownerOnly: true, kind: relaxes ? "grant" : "remove" });
}

// ── Input ──
function parseDuration(raw) {
  if (raw === INDEFINITE) return { mode: "indefinite", minutes: null };
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
  if (!DURATION_MINUTES.includes(n)) throw VALIDATION(`Choose how long: ${DURATION_MINUTES.join(", ")} minutes, or "${INDEFINITE}".`);
  return { mode: "timed", minutes: n };
}

/** -> [{ role, key, required, mode?, minutes? }] in a fixed order (owner, admin). */
function parseChanges(input) {
  if (!input || typeof input !== "object") throw VALIDATION("Nothing to change.");
  const out = [];
  for (const name of Object.keys(input)) {
    if (!["owner", "admin", "password", "code", "reason", "confirmation"].includes(name)) throw VALIDATION(`Unknown field "${name}".`);
  }
  for (const [name, role] of Object.entries(ROLE_NAMES)) {
    const want = input[name];
    if (want === undefined) continue;
    if (!want || typeof want !== "object" || typeof want.required !== "boolean") throw VALIDATION(`"${name}.required" must be true or false.`);
    if (want.required) {
      if (want.duration !== undefined) throw VALIDATION(`"${name}.duration" only applies when the code is no longer required.`);
      out.push({ role, name, key: POLICY_KEYS[role], required: true });
    } else {
      out.push({ role, name, key: POLICY_KEYS[role], required: false, ...parseDuration(want.duration) });
    }
  }
  if (!out.length) throw VALIDATION('Say which policy to change: "owner", "admin" or both.');
  return out;
}

// ── Re-authentication (relaxing only) ──
async function ownerRow(actor) {
  const id = actor.kind === "terminal" ? actor.owner?.id : actor.id;
  const u = id ? await prisma.user.findUnique({ where: { id } }) : null;
  if (!u || u.role !== "PLATFORM_OWNER") throw new AppError("Only the platform owner can do this.", 403, "PLATFORM_OWNER_ONLY");
  return u;
}

async function reauthenticate(actor, input, req) {
  const owner = await ownerRow(actor);
  await mfa.assertNotLocked(owner.id);
  const password = typeof input.password === "string" ? input.password : "";
  if (!password) throw VALIDATION("Enter your password to confirm this change.");
  const ok = owner.password_hash ? await bcrypt.compare(password, owner.password_hash) : false;
  if (!ok) {
    await audit.record({ actor: auditActor(actor), action: "platform.login_2fa_policy.reauth_failed", target: { type: "User", id: owner.id }, details: auditDetails(actor, { step: "password" }), req });
    const { lockedNow } = await mfa.noteFailure(owner.id);
    if (lockedNow) await audit.record({ actor: auditActor(actor), action: "platform.codes.locked", target: { type: "User", id: owner.id }, details: { minutes: mfa.LOCK_MINUTES, after: "policy_password" }, req });
    throw REAUTH_FAILED();
  }
  if (actor.kind !== "terminal") {
    // Imported here: authService imports this module's sibling loginPolicy.js, not this one,
    // but keeping the import lazy avoids any start-up cycle through guard.js.
    const { checkTotp } = await import("./authService.js");
    await checkTotp(owner, input.code, req, "login_2fa_policy");
  } else if (!actor.ownerVerified) {
    throw new AppError("This needs the platform owner's current authenticator code.", 403, "OWNER_CODE_REQUIRED");
  }
  await mfa.clearFailures(owner.id);
}

// ── Reading (owner view) ──
async function rows(db = prisma) {
  const list = await db.platformSetting.findMany({ where: { key: { in: Object.values(POLICY_KEYS) } } });
  return new Map(list.map((r) => [r.key, r]));
}

/** Both policies as they apply now, plus who changed them last and why. Never writes. */
export async function status(actor, db = prisma) {
  authorize(actor, { ownerOnly: true, kind: "read" });
  const [effective, stored, admins] = await Promise.all([
    current(db),
    rows(db),
    db.user.findMany({ where: { role: "PLATFORM_ADMIN", platform_admin: { is: { status: "ACTIVE" } } }, select: { totp_enabled_at: true } }),
  ]);
  const policies = {};
  for (const [name, role] of Object.entries(ROLE_NAMES)) {
    const v = stored.get(POLICY_KEYS[role])?.value;
    const meta = v && typeof v === "object" && !Array.isArray(v) ? v : {};
    const e = effective[role];
    policies[name] = {
      role,
      required: e.required,
      relaxedUntil: e.until,
      indefinite: e.indefinite,
      mode: e.required ? null : meta.mode ?? (e.indefinite ? "indefinite" : "timed"),
      lastChange: meta.changed_at ? {
        at: meta.changed_at,
        by: meta.changed_by ?? null,
        via: meta.via ?? null,
        cause: meta.cause ?? (meta.required === false ? "relaxed" : "restored"),
        reason: meta.reason ?? null,
        // The end the last relaxation had (or will have); for "relaxed" with required: true
        // the exception has ended and the worker hasn't recorded the restoration yet.
        until: meta.until ?? null,
        mode: meta.mode ?? null,
      } : null,
      // The code is required again because a timed exception ended, not yet recorded by the worker.
      endedUnrecorded: e.required && meta.required === false,
      noticePending: !!(meta.notice && !meta.notice.done),
    };
  }
  return {
    policies,
    activeAdmins: admins.length,
    activeAdminsWithoutAuthenticator: admins.filter((a) => !a.totp_enabled_at).length,
    options: { durationsMinutes: DURATION_MINUTES, indefinite: INDEFINITE, confirmationPhrase: CONFIRMATION_PHRASE },
  };
}

// ── Writing ──
async function recipientsFor(tx, role) {
  const owner = await tx.user.findFirst({ where: { role: "PLATFORM_OWNER" }, select: { id: true } });
  const ids = owner ? [owner.id] : [];
  if (role === "PLATFORM_ADMIN") {
    const admins = await tx.user.findMany({ where: { role: "PLATFORM_ADMIN", platform_admin: { is: { status: "ACTIVE" } } }, select: { id: true }, orderBy: { id: "asc" } });
    ids.push(...admins.map((a) => a.id));
  }
  return ids;
}

const noticeOf = (recipients) => ({ recipients, sent_to: [], attempts: 0, done: false });

/** Writes one policy row from SQL so every time comes from the database clock. Returns the stored value. */
async function writePolicy(tx, { key, required, mode = null, minutes = null, cause, actorLabel, actorId, via, reason, previous, recipients }) {
  const event = crypto.randomUUID();
  const notice = JSON.stringify(noticeOf(recipients));
  const prev = previous == null ? null : JSON.stringify(previous);
  const [row] = await tx.$queryRaw`
    INSERT INTO "PlatformSetting" ("key", "value", "updated_by_id", "updated_at")
    VALUES (${key},
      jsonb_strip_nulls(jsonb_build_object(
        'required', ${required}::boolean,
        'mode', ${mode}::text,
        'minutes', ${minutes}::int,
        'changed_at', to_char(now() AT TIME ZONE 'UTC', ${UTC_ISO})
      )) || jsonb_build_object(
        'until', CASE WHEN ${required}::boolean OR ${minutes}::int IS NULL THEN NULL
                      ELSE to_char((now() + make_interval(mins => ${minutes}::int)) AT TIME ZONE 'UTC', ${UTC_ISO}) END,
        'cause', ${cause}::text,
        'changed_by', ${actorLabel}::text,
        'changed_by_id', ${actorId}::int,
        'via', ${via}::text,
        'reason', ${reason}::text,
        'event', ${event}::text,
        'previous', ${prev}::jsonb,
        'notice', ${notice}::jsonb
      ),
      ${actorId}::int, (now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updated_by_id" = EXCLUDED."updated_by_id", "updated_at" = EXCLUDED."updated_at"
    RETURNING "value"`;
  return row.value;
}

/** The previous value, without its bookkeeping, for the audit trail inside the new value. */
const summaryOf = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { notice, previous, event, ...rest } = value;
  return rest;
};

/**
 * One save for one or both roles. `input`: { owner?: { required, duration? }, admin?: {...},
 * password?, code?, reason, confirmation? }. `session.passwordOnly`: the caller's own session
 * (portal) has no confirmed second factor; restoring its role ends it on the next request.
 */
export async function change(actor, input = {}, req = null, session = {}) {
  const wanted = parseChanges(input);
  const relaxes = wanted.some((w) => !w.required);
  authorizeChange(actor, { relaxes });
  const reason = parseReason(input.reason);
  if (wanted.some((w) => w.mode === "indefinite")) {
    const typed = typeof input.confirmation === "string" ? input.confirmation.trim() : "";
    if (typed !== CONFIRMATION_PHRASE) {
      throw new AppError(`Turning off sign-in codes until they are restored by hand needs the confirmation phrase, typed exactly: ${CONFIRMATION_PHRASE}`, 400, "CONFIRMATION_REQUIRED");
    }
  }

  // Early answer for a relaxation that can't happen, before any password or code is used up.
  const before = await current();
  for (const w of wanted) {
    if (!w.required && before[w.role].required === false) {
      throw CONFLICT(`${LABEL[w.role]} sign-in already doesn't ask for the code${before[w.role].until ? ` (until ${before[w.role].until})` : " (until restored)"}. Restore it first; a relaxation is never extended.`);
    }
  }
  if (relaxes) await reauthenticate(actor, input, req);

  const who = auditActor(actor);
  const via = actor.kind === "terminal" ? "terminal" : "portal";
  const changed = [];
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK_KEY}))`;
    const now = await current(tx);
    const stored = await rows(tx);
    for (const w of wanted) {
      const was = now[w.role];
      if (!w.required && was.required === false) throw CONFLICT(`${LABEL[w.role]} sign-in already doesn't ask for the code. Restore it first; a relaxation is never extended.`);
      if (w.required && was.required === true) continue; // already enforced: nothing to do
      const value = await writePolicy(tx, {
        key: w.key,
        required: w.required,
        mode: w.required ? null : w.mode,
        minutes: w.required ? null : w.minutes,
        cause: w.required ? "restored" : "relaxed",
        actorLabel: who.label ?? null,
        actorId: who.id ?? null,
        via,
        reason,
        previous: summaryOf(stored.get(w.key)?.value),
        recipients: await recipientsFor(tx, w.role),
      });
      await audit.record({
        actor: who,
        action: w.required ? "platform.login_2fa_policy.restored" : "platform.login_2fa_policy.relaxed",
        target: { type: "PlatformSetting", id: w.key },
        reason,
        details: auditDetails(actor, {
          role: w.role,
          before: { required: was.required, until: was.until },
          after: { required: w.required, until: value.until ?? null, mode: value.mode ?? null, minutes: value.minutes ?? null },
          credentials_preserved: true,
          ...(w.required ? { password_only_sessions_end: true } : { step_up_still_required: true }),
          notify: value.notice.recipients.length,
        }),
        req,
      }, tx);
      changed.push({ role: w.role, policy: NAME_OF_ROLE[w.role], required: w.required, until: value.until ?? null, mode: value.mode ?? null, key: w.key, event: value.event });
    }
  });

  const notifications = {};
  for (const c of changed) notifications[c.policy] = await deliverNotices(c.key, c.event);
  const ownSessionEnds = !!session.passwordOnly && actor.kind !== "terminal" && changed.some((c) => c.required && c.role === actor.role);
  return {
    message: changed.length
      ? changed.map((c) => (c.required
        ? `${LABEL[c.role]} sign-in asks for the authenticator code again.`
        : `${LABEL[c.role]} sign-in no longer asks for the code ${c.until ? `until ${c.until}` : "until you restore it"}. Sensitive actions still ask for a code; authenticators, recovery codes and security keys are unchanged.`)).join(" ")
      : "Nothing changed: the code was already required.",
    changed: changed.map(({ key, event, ...rest }) => rest),
    notifications,
    ...(ownSessionEnds && { yourSessionEnds: true }),
    ...(await status(actor)),
  };
}

// ── Notices ──
function noticeContent(value, role) {
  const who = LABEL[role];
  const restored = value.required === true;
  const expired = value.cause === "expired";
  const until = value.until ? `${value.until.replace("T", " ").replace(/\.\d+Z$/, " UTC")}` : null;
  const lines = restored
    ? [
      expired
        ? `The temporary exception has ended: ${who} sign-in asks for the authenticator code again.`
        : `${who} sign-in asks for the authenticator code again.`,
      "Sessions that were signed in with the password alone have ended; sign in again with your authenticator code.",
    ]
    : [
      `${who} sign-in no longer asks for the authenticator code ${until ? `until ${until}` : "until the Platform Owner restores it"}.`,
      "Sensitive actions still ask for a fresh authenticator code. Authenticators, recovery codes and security keys are unchanged.",
    ];
  if (value.reason && !expired) lines.push(`Reason recorded: ${value.reason}`);
  lines.push("If you did not expect this security change, contact the Platform Owner using a trusted channel.");
  return {
    kind: `platform-login-2fa-${restored ? (expired ? "expired" : "restored") : "relaxed"}-${NAME_OF_ROLE[role]}`,
    subject: restored ? `IsokoHub: ${who} sign-in code required again` : `IsokoHub security change: ${who} sign-in code paused`,
    heading: restored ? "Sign-in code required again" : "Sign-in code temporarily not required",
    lines,
    link: email.appUrl("/admin/login"),
    linkLabel: "Open the Admin Portal",
  };
}

async function deliveryAddress(userId) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, role: true, platform_admin: { select: { signin_email: true, linked_user: { select: { email: true } } } } },
  });
  if (!u) return null;
  const to = u.role === "PLATFORM_ADMIN" ? u.platform_admin?.signin_email || u.email || u.platform_admin?.linked_user?.email : u.email;
  return to ? { id: u.id, name: u.name || "", email: to } : null;
}

/**
 * Sends the notices of one policy event to every recipient not reached yet. Only one process at
 * a time works on an event (claimed with a conditional update). Never throws.
 */
export async function deliverNotices(key, event) {
  try {
    const [claimed] = await prisma.$queryRaw`
      UPDATE "PlatformSetting"
      SET "value" = jsonb_set(jsonb_set("value", '{notice,attempts}', to_jsonb(COALESCE(("value"->'notice'->>'attempts')::int, 0) + 1)),
                             '{notice,claimed_at}', to_jsonb(to_char(now() AT TIME ZONE 'UTC', ${UTC_ISO})))
      WHERE "key" = ${key}
        AND "value"->>'event' = ${event}
        AND jsonb_typeof("value"->'notice') = 'object'
        AND COALESCE(("value"->'notice'->>'done')::boolean, false) = false
        AND COALESCE(("value"->'notice'->>'attempts')::int, 0) < ${NOTICE_MAX_ATTEMPTS}
        AND (NOT ("value"->'notice' ? 'claimed_at')
             OR (CASE WHEN "value"->'notice'->>'claimed_at' ~ ${UNTIL_FORMAT}
                      THEN ("value"->'notice'->>'claimed_at')::timestamptz < now() - (${NOTICE_RETRY_SECONDS} * INTERVAL '1 second')
                      ELSE true END))
      RETURNING "value"`;
    if (!claimed) return { status: "not_claimed" };
    const value = claimed.value;
    const role = Object.keys(POLICY_KEYS).find((r) => POLICY_KEYS[r] === key);
    const content = noticeContent(value, role);
    const sentBefore = new Set(value.notice.sent_to || []);
    let sent = sentBefore.size;
    let failed = 0;
    for (const id of value.notice.recipients || []) {
      if (sentBefore.has(id)) continue;
      const to = await deliveryAddress(id);
      const delivery = to ? await email.sendNotice(to, content).catch(() => null) : null;
      if (delivery?.via) {
        sent++;
        await prisma.$executeRaw`
          UPDATE "PlatformSetting"
          SET "value" = jsonb_set("value", '{notice,sent_to}', COALESCE("value"->'notice'->'sent_to', '[]'::jsonb) || to_jsonb(${id}::int))
          WHERE "key" = ${key} AND "value"->>'event' = ${event}`;
      } else {
        failed++;
      }
    }
    const done = failed === 0;
    const gaveUp = !done && (value.notice.attempts ?? 0) >= NOTICE_MAX_ATTEMPTS;
    if (done || gaveUp) {
      await prisma.$executeRaw`
        UPDATE "PlatformSetting" SET "value" = jsonb_set("value", '{notice,done}', 'true'::jsonb)
        WHERE "key" = ${key} AND "value"->>'event' = ${event}`;
    }
    if (gaveUp) {
      await audit.record({ actor: { id: null, role: "SYSTEM", label: "system: sign-in policy notices" }, action: "platform.login_2fa_policy.notice_failed", target: { type: "PlatformSetting", id: key }, details: { event, sent, failed, attempts: value.notice.attempts } });
    }
    return { status: done ? "sent" : gaveUp ? "gave_up" : "retrying", sent, failed };
  } catch (error) {
    console.error(`[login-2fa-policy] Notice delivery failed for ${key} (${error?.name || "Error"}).`);
    return { status: "error" };
  }
}

// ── Automatic restoration ──
/**
 * Records every timed relaxation whose end has passed (database clock) as restored, audits it as
 * SYSTEM, then sends its notices and retries pending ones. Enforcement never waits for this:
 * loginPolicy.current() already treats an ended relaxation as required.
 */
export async function processExpired() {
  const expired = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK_KEY}))`;
    const ended = await tx.$queryRaw`
      SELECT "key", "value" FROM "PlatformSetting"
      WHERE "key" IN (${Prisma.join(Object.values(POLICY_KEYS))})
        AND jsonb_typeof("value") = 'object'
        AND "value"->'required' = 'false'::jsonb
        AND (CASE WHEN jsonb_typeof("value"->'until') = 'string' AND "value"->>'until' ~ ${UNTIL_FORMAT}
                  THEN ("value"->>'until')::timestamptz <= CURRENT_TIMESTAMP
                  ELSE false END)`;
    const out = [];
    for (const row of ended) {
      const role = Object.keys(POLICY_KEYS).find((r) => POLICY_KEYS[r] === row.key);
      const value = await writePolicy(tx, {
        key: row.key,
        required: true,
        cause: "expired",
        actorLabel: "system: automatic restoration",
        actorId: null,
        via: "system",
        reason: null,
        previous: summaryOf(row.value),
        recipients: await recipientsFor(tx, role),
      });
      await audit.record({
        actor: { id: null, role: "SYSTEM", label: "system: automatic 2FA policy restoration" },
        action: "platform.login_2fa_policy.expired",
        target: { type: "PlatformSetting", id: row.key },
        reason: row.value.reason ?? null,
        details: { role, relaxed_at: row.value.changed_at ?? null, ended_at: row.value.until, restored_at: value.changed_at, password_only_sessions_end: true },
      }, tx);
      out.push({ key: row.key, event: value.event });
    }
    return out;
  });
  for (const e of expired) await deliverNotices(e.key, e.event);
  // Retry notices still pending from earlier changes (another process may have been interrupted).
  const pending = await prisma.$queryRaw`
    SELECT "key", "value"->>'event' AS "event" FROM "PlatformSetting"
    WHERE "key" IN (${Prisma.join(Object.values(POLICY_KEYS))})
      AND jsonb_typeof("value"->'notice') = 'object'
      AND COALESCE(("value"->'notice'->>'done')::boolean, false) = false`;
  for (const p of pending) if (p.event) await deliverNotices(p.key, p.event);
  return { restored: expired.length };
}

export function startWorker() {
  const tick = () => {
    processExpired().catch((error) => {
      console.error(`[login-2fa-policy] Expiry processing failed (${error?.name || "Error"}${error?.code ? `/${error.code}` : ""}).`);
    });
  };
  tick();
  const timer = setInterval(tick, 30_000);
  timer.unref();
  return timer;
}
