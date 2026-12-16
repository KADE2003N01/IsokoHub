// Owner-only administrator management: suspend, restore, permanent revoke, end sessions,
// two-factor reset with a one-time enrolment PIN. Admins can't use any of it, the owner
// is never a target, sensitive actions need a reason and their KIND unlocked by a two-factor
// check (platform/auth/unlocks.js, owner decision 2026-12-11): suspend/restore/end sessions use
// the lasting "admins.access" unlock; revoke and 2FA reset are always-ask kinds (a code for that
// action, valid ALWAYS_SECONDS). A fresh sign-in alone unlocks nothing.
import { test, after } from "node:test";
import {
  Api, prisma, totp, check, remember, secretsSeen, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, platformToken, PW, cleanup,
} from "./harness.js";

const api = new Api();
after(() => cleanup(api));

test("owner-only administrator management", async (t) => {
  await prepareDatabase();
  await api.start();
  const owner = await makeUser("a-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  const adminA = await makeAdmin("a-admin-a");
  let keyA = await enrolDirectly(adminA);
  await prisma.recoveryCode.createMany({ data: totp.newRecoveryCodes(3).map((c) => ({ user_id: adminA.id, code_hash: totp.hashRecoveryCode(adminA.id, c) })) });
  const powerful = await makeAdmin("a-admin-all", { permissions: ["customers.view", "orders.view", "vendors.view", "payments.view"] });
  const keyP = await enrolDirectly(powerful);
  const customer = await makeUser("a-customer");

  const ownerSession = await signIn(api, owner, ownerKey);
  let sessionA = await signIn(api, adminA, keyA);
  const sessionP = await signIn(api, powerful, keyP);
  const post = (path, token, body = { reason: "Routine security test" }) => api.call("POST", path, { token, body });
  // Unlocks one kind on top of `token` (the portal's step-up dialog); kinds already unlocked are kept.
  const unlock = async (token, kind) => {
    const u = await api.call("POST", "/platform/auth/step-up", { token, body: { code: await fresh(owner.id, ownerKey), kind } });
    if (u.status !== 200 || !u.data?.token) throw new Error(`step-up for ${kind} failed: ${JSON.stringify(u.data)}`);
    return u.data.token;
  };
  const A = `/platform/admins/${adminA.id}`;

  // ── Who may call it ──
  let r = await api.call("GET", "/platform/admins");
  await check(t, r.status === 401, "no session → 401", r.status);
  r = await api.call("GET", "/platform/admins", { token: sessionP });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", "an admin (even with many permissions) can't list admins", r.data);
  for (const action of ["suspend", "restore", "revoke", "sessions/end", "2fa/reset"]) {
    r = await post(`/platform/admins/${adminA.id}/${action}`, sessionP);
    await check(t, r.status === 403 && r.data?.code === "PLATFORM_OWNER_ONLY", `an admin can't ${action} another admin`, r.data);
  }
  r = await post(`/platform/admins/${powerful.id}/suspend`, sessionP);
  await check(t, r.status === 403, "an admin can't act on themselves either", r.status);
  r = await post(`/platform/admins/${owner.id}/revoke`, sessionP);
  await check(t, r.status === 403, "an admin can't act on the owner", r.status);
  for (const [method, path] of [["PATCH", `${A}`], ["PUT", `${A}/permissions`], ["POST", `${A}/permissions`], ["POST", "/platform/admins"], ["POST", `/platform/admins/${owner.id}/transfer`]]) {
    r = await api.call(method, path, { token: ownerSession, body: { permissions: ["platform.settings"] } });
    await check(t, r.status === 404, `no endpoint: ${method} ${path.replace(/\d+/, ":id")} (no free-form permission editor, no owner change; appointments use /admins/appointments)`, r.status);
  }

  // ── Fresh two-factor and reason ──
  const staleOwner = platformToken({ typ: "platform", id: owner.id, tv: owner.token_version, mfa: Math.floor(Date.now() / 1000) - 11 * 60 });
  r = await api.call("GET", "/platform/admins", { token: staleOwner });
  await check(t, r.status === 200, "viewing needs no fresh 2FA", r.status);
  r = await post(`${A}/suspend`, staleOwner);
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED", "a change with 2FA older than 10 minutes → STEP_UP_REQUIRED", r.data);
  r = await post(`${A}/suspend`, ownerSession, { reason: "Routine security test" });
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED" && r.data.kind === "admins.access", "a fresh sign-in alone doesn't unlock suspending (per-action unlock) → STEP_UP_REQUIRED", r.data);
  const ownerAccess = await unlock(ownerSession, "admins.access");
  r = await post(`${A}/suspend`, ownerAccess, {});
  await check(t, r.status === 400 && r.data?.code === "REASON_REQUIRED", "no reason → 400", r.data);
  r = await post(`${A}/suspend`, ownerAccess, { reason: "  x " });
  await check(t, r.status === 400 && r.data?.code === "REASON_REQUIRED", "a too-short reason → 400", r.data);

  // ── Targets ──
  for (const [label, id] of [["the owner", owner.id], ["a customer", customer.id], ["a missing account", 99999999], ["a non-number", "abc"], ["a decimal", "1.5"]]) {
    r = await post(`/platform/admins/${id}/suspend`, ownerAccess);
    await check(t, r.status === 404 && r.data?.code === "ADMIN_NOT_FOUND", `target is ${label} → 404`, r.data);
  }
  r = await post(`/platform/admins/${owner.id}/2fa/reset`, await unlock(ownerAccess, "always.admins.reset_2fa"));
  await check(t, r.status === 404, "the owner's own 2FA can't be reset over HTTP", r.status);
  {
    const o = await prisma.user.findUnique({ where: { id: owner.id } });
    await check(t, o.role === "PLATFORM_OWNER" && o.totp_enabled_at && o.token_version === owner.token_version, "the owner account is unchanged");
  }

  // ── View ──
  r = await api.call("GET", "/platform/admins", { token: ownerSession });
  const listed = r.data?.admins?.find((x) => x.id === adminA.id);
  await check(t, r.status === 200 && listed?.status === "ACTIVE" && listed.twoFactorEnabled === true && listed.recoveryCodesLeft === 3, "owner lists admins with status, 2FA and recovery-code count", listed);
  await check(t, !JSON.stringify(r.data).match(/password_hash|totp_secret|code_hash|enrollment_pin_hash/), "the list holds no hashes or secrets");
  await check(t, !r.data.admins.some((x) => x.id === owner.id), "the owner isn't listed as an admin");
  r = await api.call("GET", A, { token: ownerSession });
  await check(t, r.status === 200 && r.data.admin.email === adminA.email, "owner views one admin", r.status);

  // ── Suspend / restore ──
  r = await post(`${A}/suspend`, ownerAccess, { reason: "Investigating unusual activity" });
  await check(t, r.status === 200 && r.data.admin.status === "SUSPENDED", "suspend → SUSPENDED", r.data?.admin?.status);
  r = await api.call("GET", "/platform/auth/me", { token: sessionA });
  await check(t, r.status === 401 || r.status === 403, "the suspended admin's live session stops at once", r.status);
  r = await api.call("POST", "/platform/auth/login", { body: { email: adminA.email, password: PW } });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_ACCESS_DISABLED", "the suspended admin can't sign in", r.data);
  r = await post(`${A}/suspend`, ownerAccess);
  await check(t, r.status === 409 && r.data?.code === "ADMIN_STATE_CONFLICT", "suspending again → 409", r.data);
  {
    const a = await prisma.auditLog.findFirst({ where: { action: "platform.admin.suspended", target_id: String(adminA.id) }, orderBy: { id: "desc" } });
    await check(
      t,
      a && a.actor_id === owner.id && a.actor_label === owner.email && a.actor_role === "PLATFORM_OWNER" && a.reason === "Investigating unusual activity" && a.details.before.status === "ACTIVE" && a.details.after.status === "SUSPENDED" && a.ip,
      "audited with actor, actor_label, reason, before/after and IP",
      a,
    );
  }
  r = await post(`${A}/restore`, ownerAccess, { reason: "Investigation closed" });
  await check(t, r.status === 200 && r.data.admin.status === "ACTIVE", "restore → ACTIVE", r.data?.admin?.status);
  r = await api.call("GET", "/platform/auth/me", { token: sessionA });
  await check(t, r.status === 401, "a session from before the suspension stays ended", r.status);
  r = await post(`${A}/restore`, ownerAccess);
  await check(t, r.status === 409, "restoring an active admin → 409", r.status);
  sessionA = await signIn(api, adminA, keyA);
  await check(t, (await api.call("GET", "/platform/auth/me", { token: sessionA })).status === 200, "the restored admin signs in again");

  // Two owner tabs at once: exactly one suspension applies.
  {
    const res = await Promise.all([post(`${A}/suspend`, ownerAccess), post(`${A}/suspend`, ownerAccess)]);
    await check(t, res.map((x) => x.status).sort().join() === "200,409", "two simultaneous suspensions → one 200, one 409", res.map((x) => x.status));
    await post(`${A}/restore`, ownerAccess);
    sessionA = await signIn(api, adminA, keyA);
  }

  // ── End sessions ──
  r = await post(`${A}/sessions/end`, ownerAccess, { reason: "Lost laptop" });
  await check(t, r.status === 200, "end sessions → 200", r.status);
  r = await api.call("GET", "/platform/auth/me", { token: sessionA });
  await check(t, r.status === 401, "the admin's session ended", r.status);
  await check(t, (await prisma.platformAdmin.findUnique({ where: { user_id: adminA.id } })).status === "ACTIVE", "…and the admin stays ACTIVE");

  // ── Two-factor reset with a one-time PIN ──
  sessionA = await signIn(api, adminA, keyA);
  r = await post(`${A}/2fa/reset`, ownerAccess, { reason: "Admin lost their phone" });
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED" && r.data.always === true, "2FA reset is an always-ask action: the lasting unlock isn't enough", r.data);
  r = await post(`${A}/2fa/reset`, await unlock(ownerAccess, "always.admins.reset_2fa"), { reason: "Admin lost their phone" });
  const pin = r.data?.enrollmentPin;
  remember(pin);
  await check(t, r.status === 200 && /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(pin || "") && r.data.pinValidMinutes === 30 && r.cache === "no-store", "2FA reset → a 12-character PIN, valid 30 minutes, no-store", { ...r.data, cache: r.cache });
  {
    const u = await prisma.user.findUnique({ where: { id: adminA.id } });
    const st = await prisma.platformAuthState.findUnique({ where: { user_id: adminA.id } });
    const codes = await prisma.recoveryCode.count({ where: { user_id: adminA.id } });
    await check(t, u.totp_secret_enc === null && u.totp_enabled_at === null && codes === 0, "authenticator removed and every recovery code deleted");
    await check(t, /^[0-9a-f]{64}$/.test(st.enrollment_pin_hash) && !st.enrollment_pin_hash.includes(pin.replace(/-/g, "")), "only a keyed hash of the PIN is stored");
    const minutes = (st.enrollment_pin_expires_at - Date.now()) / 60000;
    await check(t, minutes > 29 && minutes <= 30.1, "PIN expires in 30 minutes", minutes);
  }
  r = await api.call("GET", "/platform/auth/me", { token: sessionA });
  await check(t, r.status === 401, "the admin's sessions ended", r.status);
  r = await api.call("GET", A, { token: ownerSession });
  await check(t, r.data.admin.enrollmentPinPending === true && !JSON.stringify(r.data).includes(pin), "the owner's view shows a PIN is pending, never the PIN", r.data?.admin);

  // The admin re-enrols: password, then PIN, then a new authenticator.
  r = await api.call("POST", "/platform/auth/login", { body: { email: adminA.email, password: PW } });
  await check(t, r.status === 200 && r.data.step === "setup" && r.data.pinRequired === true, "sign-in → setup with pinRequired", r.data);
  const ticket = r.data.ticket;
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket } });
  await check(t, r.status === 400 && r.data?.code === "PLATFORM_PIN_INVALID" && !r.data.qrDataUrl, "setup without the PIN → refused, no QR code", r.data);
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket, pin: "AAAA-BBBB-CCCC" } });
  await check(t, r.status === 400 && r.data?.code === "PLATFORM_PIN_INVALID", "a wrong PIN → refused", r.data);
  r = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket, pin: pin.toLowerCase().replace(/-/g, " ") } });
  await check(t, r.status === 200 && r.data.qrDataUrl, "the right PIN (any case/spacing) → a new QR code", r.status);
  remember(r.data.manualKey, r.data.otpauthUrl);
  const newKeyA = r.data.manualKey;
  r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket, code: await fresh(adminA.id, newKeyA) } });
  await check(t, r.status === 400 && r.data?.code === "PLATFORM_PIN_INVALID", "confirming without the PIN → refused", r.data);
  r = await api.call("POST", "/platform/auth/2fa/confirm", { body: { ticket, code: await fresh(adminA.id, newKeyA), pin } });
  await check(t, r.status === 200 && r.data.token && r.data.recoveryCodes?.length === 10, "PIN + a code from the new authenticator → enrolled, signed in, new recovery codes", r.status);
  remember(r.data?.recoveryCodes);
  keyA = newKeyA;
  {
    const st = await prisma.platformAuthState.findUnique({ where: { user_id: adminA.id } });
    await check(t, st.enrollment_pin_hash === null && st.enrollment_pin_expires_at === null, "the PIN is consumed (single use)");
  }
  r = await api.call("POST", "/platform/auth/login", { body: { email: adminA.email, password: PW } });
  await check(t, r.data?.step === "verify" && !r.data.pinRequired, "next sign-in: normal 2FA, no PIN", r.data);
  {
    const fails = await prisma.auditLog.count({ where: { action: "platform.enrollment_pin.failed", target_id: String(adminA.id) } });
    const reset = await prisma.auditLog.findFirst({ where: { action: "platform.admin.2fa_reset", target_id: String(adminA.id) } });
    await check(t, fails === 3 && reset?.details?.recovery_codes_invalidated === 3 && reset.details.had_two_factor === true && reset.reason === "Admin lost their phone", "reset and the 3 wrong/missing PINs are audited", { fails, details: reset?.details });
  }

  // ── Permanent revocation ──
  sessionA = await signIn(api, adminA, keyA);
  r = await post(`${A}/revoke`, await unlock(ownerAccess, "always.admins.revoke"), { reason: "Left the company" });
  await check(t, r.status === 200 && r.data.admin.status === "REVOKED", "revoke → REVOKED", r.data?.admin?.status);
  r = await api.call("GET", "/platform/auth/me", { token: sessionA });
  await check(t, r.status === 401 || r.status === 403, "the revoked admin's session ends at once", r.status);
  const ownerAll = await unlock(await unlock(ownerAccess, "always.admins.revoke"), "always.admins.reset_2fa");
  for (const action of ["restore", "suspend", "revoke", "2fa/reset"]) {
    r = await post(`${A}/${action}`, ownerAll);
    await check(t, r.status === 409 && /permanently revoked|doesn't apply/.test(r.data?.error), `revoked is final: ${action} → 409`, r.data);
  }
  {
    const u = await prisma.user.findUnique({ where: { id: adminA.id }, include: { platform_admin: true } });
    const codes = await prisma.recoveryCode.count({ where: { user_id: adminA.id } });
    await check(t, u.totp_secret_enc === null && codes === 0 && u.platform_admin.status === "REVOKED", "revocation removes the authenticator and recovery codes");
    const history = await prisma.auditLog.count({ where: { target_id: String(adminA.id) } });
    await check(t, history >= 8, "the admin's audit history is kept", history);
  }
  r = await api.call("POST", "/platform/auth/login", { body: { email: adminA.email, password: PW } });
  await check(t, r.status === 403 && r.data?.code === "PLATFORM_ACCESS_DISABLED", "the revoked admin can't sign in", r.data);

  // ── No PIN or other secret reaches the audit log ──
  {
    const rows = await prisma.auditLog.findMany({ where: { OR: [{ target_id: { in: [adminA.id, owner.id, powerful.id].map(String) } }, { actor_id: owner.id }] } });
    const text = JSON.stringify(rows).replace(/[\s-]/g, "").toUpperCase();
    const leaks = [...secretsSeen].filter((s) => s.length >= 8 && text.includes(s.replace(/-/g, "").toUpperCase()));
    await check(t, rows.length > 10 && leaks.length === 0, `audit rows (${rows.length}) contain no PIN, key or recovery code`, { leaks: leaks.length });
  }
});
