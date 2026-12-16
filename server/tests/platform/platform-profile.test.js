// "My profile" for platform accounts: own details only, audited, photo checked, password needs
// the current password AND fresh two-factor, and changing it ends every session.
import { test, after } from "node:test";
import { Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, platformToken, ordinaryToken, bcrypt, PW, cleanup, fresh } from "./harness.js";

const api = new Api();
after(() => cleanup(api));

// 1×1 transparent PNG (real PNG bytes, so the image check passes).
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
async function upload(token, bytes, name, type) {
  const fd = new FormData();
  fd.append("avatar", new Blob([bytes], { type }), name);
  const res = await fetch(`${api.base}/platform/me/avatar`, { method: "POST", headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "10.9.9.9" }, body: fd });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test("platform account profile", async (t) => {
  await prepareDatabase();
  await api.start();
  const owner = await makeUser("pp-owner", { role: "PLATFORM_OWNER", phone: null });
  const ownerKey = await enrolDirectly(owner);
  const admin = await makeAdmin("pp-admin");
  const adminKey = await enrolDirectly(admin);
  const session = await signIn(api, owner, ownerKey);
  const adminSession = await signIn(api, admin, adminKey);

  let r = await api.call("GET", "/platform/me/profile");
  await check(t, r.status === 401, "signed out → refused", r.status);
  r = await api.call("GET", "/platform/me/profile", { token: ordinaryToken(owner) });
  await check(t, r.status === 401, "a marketplace session can't use it", r.status);

  r = await api.call("GET", "/platform/me/profile", { token: session });
  await check(t, r.status === 200 && r.data.profile.email === owner.email && r.data.profile.role === "PLATFORM_OWNER" && r.data.security.twoFactorEnabledAt && r.cache === "no-store", "owner reads their own profile (no-store)", r.data);
  await check(t, !JSON.stringify(r.data).match(/password_hash|totp_secret|token_version/), "no secrets in the profile answer");

  r = await api.call("PATCH", "/platform/me/profile", { token: session, body: { name: "Owner Renamed", phone: "0788 123 456", address: "Kigali, KG 11 Ave", email: "hijack@example.test", role: "CUSTOMER" } });
  const saved = await prisma.user.findUnique({ where: { id: owner.id } });
  await check(t, r.status === 200 && saved.name === "Owner Renamed" && saved.address === "Kigali, KG 11 Ave" && saved.phone, "name, phone and address are saved", r.data);
  await check(t, saved.email === owner.email && saved.role === "PLATFORM_OWNER", "email and role in the body are ignored");
  const audited = await prisma.auditLog.findFirst({ where: { action: "platform.profile.updated", actor_id: owner.id }, orderBy: { id: "desc" } });
  await check(t, audited && JSON.stringify(audited.details).includes("name") && !JSON.stringify(audited.details).includes("Owner Renamed"), "the change is audited by field name, without the values", audited?.details);

  r = await api.call("PATCH", "/platform/me/profile", { token: session, body: { name: "" } });
  await check(t, r.status === 400, "an empty name is refused", r.data);

  r = await api.call("PATCH", "/platform/me/profile", { token: adminSession, body: { name: "Admin Own Name" } });
  const ownerAfter = await prisma.user.findUnique({ where: { id: owner.id } });
  const adminAfter = await prisma.user.findUnique({ where: { id: admin.id } });
  await check(t, r.status === 200 && adminAfter.name === "Admin Own Name" && ownerAfter.name === "Owner Renamed", "an administrator edits only their own profile");

  r = await upload(session, PNG, "me.png", "image/png");
  const withPhoto = await prisma.user.findUnique({ where: { id: owner.id } });
  await check(t, r.status === 200 && withPhoto.avatar_url && r.data.profile.avatarUrl === withPhoto.avatar_url, "a real image is accepted as the photo", r.data);
  r = await api.call("GET", "/platform/auth/me", { token: session });
  await check(t, r.data?.user?.avatarUrl === withPhoto.avatar_url, "the portal header gets the photo from /auth/me", r.data?.user);
  r = await upload(session, Buffer.from("MZ not an image"), "evil.png", "image/png");
  await check(t, r.status === 400, "a non-image named .png is refused", r);
  r = await api.call("DELETE", "/platform/me/avatar", { token: session });
  await check(t, r.status === 200 && !(await prisma.user.findUnique({ where: { id: owner.id } })).avatar_url, "the photo can be removed", r.data);


  // Password: fresh two-factor required.
  const stale = platformToken({ typ: "platform", id: owner.id, tv: ownerAfter.token_version, mfa: Math.floor(Date.now() / 1000) - 3600 });
  r = await api.call("POST", "/platform/me/password", { token: stale, body: { currentPassword: PW, newPassword: "Brand-New-Pass-22" } });
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED", "without fresh two-factor → step-up required", r.data);
  r = await api.call("POST", "/platform/me/password", { token: session, body: { currentPassword: PW, newPassword: "Brand-New-Pass-22" } });
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED" && r.data.always === true, "a fresh sign-in alone doesn't unlock a password change (always-ask action)", r.data);
  // The portal's step-up dialog for this one action (platform/auth/unlocks.js: always.me.password).
  const su = await api.call("POST", "/platform/auth/step-up", { token: session, body: { code: await fresh(owner.id, ownerKey), kind: "always.me.password" } });
  const pwSession = su.data?.token;
  await check(t, su.status === 200 && !!pwSession, "step-up for the password change", su.data);
  r = await api.call("POST", "/platform/me/password", { token: pwSession, body: { currentPassword: "wrong-password", newPassword: "Brand-New-Pass-22" } });
  await check(t, r.status === 400 && r.data?.code === "WRONG_PASSWORD", "a wrong current password is refused", r.data);
  r = await api.call("POST", "/platform/me/password", { token: pwSession, body: { currentPassword: PW, newPassword: "short" } });
  await check(t, r.status === 400, "a too-short new password is refused", r.data);
  r = await api.call("POST", "/platform/me/password", { token: pwSession, body: { currentPassword: PW, newPassword: "Brand-New-Pass-22" } });
  const changed = await prisma.user.findUnique({ where: { id: owner.id } });
  await check(t, r.status === 200 && r.data.signedOut === true && !r.data.token && (await bcrypt.compare("Brand-New-Pass-22", changed.password_hash)), "the password changes; no marketplace token is returned", r.data);
  r = await api.call("GET", "/platform/me/profile", { token: session });
  await check(t, r.status === 401, "the old session ended after the change", r.status);
  await check(t, !!(await prisma.auditLog.findFirst({ where: { action: "platform.password.changed", actor_id: owner.id } })), "the password change is audited");
});
