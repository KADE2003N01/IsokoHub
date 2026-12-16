// Presence (online status and last seen) on the throwaway database, for all 5 roles.
// Heartbeats, several devices, sign-out, tab-close tickets, timeouts, sessions ending, suspension,
// cleanup keeping last seen, who may see whose status, and input checks. Run-scoped users only:
// their presence rows go with them (ON DELETE CASCADE).
import { test, after } from "node:test";
import crypto from "node:crypto";
import { Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, ordinaryToken, cleanup, EXTERNAL_SERVICE_KEYS } from "./harness.js";

const api = new Api();
after(() => cleanup(api));
const LEAK = /prisma|invalid `|constraint|foreign key|P20\d\d|\bat \w+ \(|postgres/i;
const device = () => crypto.randomBytes(24).toString("base64url");

test("Presence: online status and last seen", async (t) => {
  await check(t, EXTERNAL_SERVICE_KEYS.every((k) => process.env[k] === ""), "safety: every external-service credential is blank");
  const { db } = await prepareDatabase();
  await check(t, /^platform_test_/.test(db), `safety: throwaway database (${db})`);
  await api.start();
  // Same keys and database as the API process (the harness set them before this import).
  const presence = await import("../../src/services/presence.js");

  const owner = await makeUser("pr-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  const admin = await makeAdmin("pr-admin", { permissions: ["customers.view"] });
  const adminKey = await enrolDirectly(admin);
  const customer = await makeUser("pr-customer");
  const vendor = await makeUser("pr-vendor", { role: "VENDOR" });
  const candidate = await makeUser("pr-candidate", { role: "CANDIDATE" });
  const never = await makeUser("pr-never");
  const ownerSession = await signIn(api, owner, ownerKey);
  const adminSession = await signIn(api, admin, adminKey);
  const cTok = ordinaryToken(customer);
  const answers = [];
  const call = async (...a) => { const r = await api.call(...a); answers.push(r); return r; };
  const beat = (tok, dev) => call("POST", "/presence/beat", { token: tok, body: { deviceId: dev } });
  const look = (tok, ids) => call("GET", `/platform/presence?ids=${ids.join(",")}`, { token: tok });
  const statusOf = async (id) => (await look(ownerSession, [id])).data?.presence?.[id];
  const rows = (userId) => prisma.presenceDevice.findMany({ where: { user_id: userId }, orderBy: { id: "asc" } });

  // ── Before anything: never seen ──
  let s = await statusOf(never.id);
  await check(t, s && s.online === false && s.lastSeenAt === null, "an account that never signed in: offline, never seen", s);

  // ── Heartbeat (marketplace) ──
  const d1 = device();
  let r = await beat(cTok, d1);
  await check(t, r.status === 200 && typeof r.data?.ticket === "string" && r.data?.beatSeconds === 30, "customer heartbeat → 200 with a leave ticket", r.data && { ...r.data, ticket: r.data.ticket ? "[ticket]" : null });
  const ticket1 = r.data?.ticket;
  let dev = await rows(customer.id);
  await check(t, dev.length === 1 && /^[a-f0-9]{64}$/.test(dev[0].device_hash) && dev[0].channel === "MARKETPLACE" && dev[0].ended_at === null, "one device row: hashed id, marketplace channel, live");
  await check(t, !JSON.stringify(dev).includes(d1), "the raw device id is never stored");
  s = await statusOf(customer.id);
  await check(t, s?.online === true && !!s.lastSeenAt && new Date(s.onlineUntil) > new Date(s.lastSeenAt), "the customer shows online, with an online-until time", s);
  const seen1 = (await prisma.userPresence.findUnique({ where: { user_id: customer.id } }))?.last_seen_at;
  await check(t, !!seen1, "last seen is recorded");

  // Writes are throttled: an immediate second beat changes nothing
  const before = dev[0].last_beat_at.getTime();
  r = await beat(cTok, d1);
  dev = await rows(customer.id);
  await check(t, r.status === 200 && dev[0].last_beat_at.getTime() === before, "a beat within 20 s doesn't write again (throttled)");

  // Each role beats on its own channel
  for (const [label, u] of [["vendor", vendor], ["candidate", candidate]]) {
    r = await beat(ordinaryToken(u), device());
    await check(t, r.status === 200 && (await statusOf(u.id))?.online === true, `${label} heartbeat → online`, r.data?.error);
  }
  for (const [label, tok, u] of [["owner", ownerSession, owner], ["admin", adminSession, admin]]) {
    r = await call("POST", "/platform/presence/beat", { token: tok, body: { deviceId: device() } });
    const row = (await rows(u.id))[0];
    await check(t, r.status === 200 && row?.channel === "PLATFORM" && (await statusOf(u.id))?.online === true, `${label} heartbeat (Admin Portal) → online`, r.data?.error);
  }

  // ── Several devices: offline only when the last one ends ──
  const d2 = device();
  await beat(cTok, d2);
  r = await call("POST", "/presence/end", { token: cTok, body: { deviceId: d1 } });
  await check(t, r.status === 200, "sign-out on device 1 → 200");
  dev = await rows(customer.id);
  await check(t, dev.find((x) => x.end_reason === "LOGOUT") && dev.some((x) => x.ended_at === null), "device 1 ended (LOGOUT), device 2 still live");
  await check(t, (await statusOf(customer.id))?.online === true, "still online while another device is live");

  // ── Tab closed: the leave beacon (text body, no Authorization header) ──
  const d2Ticket = (await prisma.presenceDevice.count({ where: { user_id: customer.id, ended_at: null } })) && (await (async () => {
    await prisma.presenceDevice.updateMany({ where: { user_id: customer.id, ended_at: null }, data: { last_beat_at: new Date(Date.now() - 25_000), first_beat_at: new Date(Date.now() - 60_000) } }); // let a write through
    return (await beat(cTok, d2)).data?.ticket;
  })());
  const leave = async (body) => {
    const res = await fetch(`${api.base}/presence/leave`, { method: "POST", headers: { "content-type": "text/plain" }, body });
    return res.status;
  };
  await check(t, (await leave("forged.ticket")) === 204 && (await statusOf(customer.id))?.online === true, "a forged leave ticket → 204 and changes nothing");
  const [b64, sig] = String(d2Ticket).split(".");
  const tampered = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b64, "base64url")), u: vendor.id })).toString("base64url")}.${sig}`;
  await check(t, (await leave(tampered)) === 204 && (await statusOf(vendor.id))?.online === true, "a ticket edited to name another account → ignored");
  await check(t, (await leave(d2Ticket)) === 204, "the real leave ticket → 204");
  s = await statusOf(customer.id);
  await check(t, s?.online === false && !!s.lastSeenAt, "after the last device leaves: offline, with a last seen time", s);
  await check(t, Date.now() - new Date(s.lastSeenAt).getTime() < 60_000, "last seen is the moment it left");
  await check(t, (await leave(ticket1)) === 204, "an already-ended device's ticket is harmless");

  // A new beat brings it back
  r = await beat(cTok, d2);
  await check(t, r.status === 200 && (await statusOf(customer.id))?.online === true, "a returning device is online again");

  // ── Timeout and cleanup (the database clock decides) ──
  await prisma.$executeRawUnsafe(`UPDATE "PresenceDevice" SET "last_beat_at" = (now() AT TIME ZONE 'UTC') - interval '91 seconds', "first_beat_at" = LEAST("first_beat_at", (now() AT TIME ZONE 'UTC') - interval '91 seconds') WHERE "user_id" = $1 AND "ended_at" IS NULL`, customer.id);
  s = await statusOf(customer.id);
  await check(t, s?.online === false, "no beat for 91 s → offline, even before cleanup runs", s);
  const sw = await presence.sweep();
  dev = await rows(customer.id);
  await check(t, !sw.skipped && dev.some((x) => x.end_reason === "TIMEOUT"), "cleanup ends it with reason TIMEOUT", sw);

  // Ended rows older than 24 h are deleted, but last seen stays
  await prisma.$executeRawUnsafe(`UPDATE "PresenceDevice" SET "ended_at" = (now() AT TIME ZONE 'UTC') - interval '25 hours', "last_beat_at" = (now() AT TIME ZONE 'UTC') - interval '25 hours', "first_beat_at" = (now() AT TIME ZONE 'UTC') - interval '26 hours' WHERE "user_id" = $1`, customer.id);
  await presence.sweep();
  await check(t, (await rows(customer.id)).length === 0, "ended device rows are deleted after 24 h");
  s = await statusOf(customer.id);
  await check(t, s?.online === false && !!s.lastSeenAt, "last seen survives the cleanup", s);

  // ── Sessions ending: password change / sign out everywhere, suspension ──
  const v2 = await prisma.user.update({ where: { id: vendor.id }, data: { token_version: { increment: 1 } } });
  await check(t, (await statusOf(vendor.id))?.online === false, "token_version bumped (signed out everywhere) → offline at once");
  r = await beat(ordinaryToken(vendor), device());
  await check(t, r.status === 401, "the old session can't beat any more → 401", r.status);
  await presence.sweep();
  await check(t, (await rows(vendor.id)).some((x) => x.end_reason === "REVOKED"), "cleanup records it as REVOKED");
  r = await beat(ordinaryToken(v2), device());
  await check(t, r.status === 200 && (await statusOf(vendor.id))?.online === true, "a new session is online again");

  await prisma.user.update({ where: { id: candidate.id }, data: { suspended_at: new Date(), suspended_reason: "presence test" } });
  await check(t, (await statusOf(candidate.id))?.online === false, "a suspended account shows offline at once");
  r = await beat(ordinaryToken(candidate), device());
  await check(t, r.status === 403, "a suspended account can't beat → 403", r.status);
  await presence.sweep();
  await check(t, (await rows(candidate.id)).some((x) => x.end_reason === "SUSPENDED"), "cleanup records it as SUSPENDED");

  await prisma.platformAdmin.update({ where: { user_id: admin.id }, data: { status: "SUSPENDED" } });
  await check(t, (await statusOf(admin.id))?.online === false, "a suspended administrator shows offline at once");
  await prisma.platformAdmin.update({ where: { user_id: admin.id }, data: { status: "ACTIVE" } });

  // ── At most 10 live devices per account and channel ──
  const many = await makeUser("pr-many");
  const mTok = ordinaryToken(many);
  for (let i = 0; i < 11; i++) await beat(mTok, device());
  dev = await rows(many.id);
  await check(t, dev.filter((x) => !x.ended_at).length === 10 && dev.filter((x) => x.end_reason === "REPLACED").length === 1, "an 11th device replaces the oldest (10 live)", dev.map((x) => x.end_reason));

  // ── Who may see whose status ──
  r = await look(adminSession, [customer.id, vendor.id, candidate.id, owner.id]);
  const shown = Object.keys(r.data?.presence || {}).map(Number);
  await check(t, r.status === 200 && shown.length === 1 && shown[0] === customer.id, "an admin with customers.view sees only customers' status", shown);
  r = await look(ownerSession, [customer.id, vendor.id, candidate.id, admin.id, owner.id]);
  await check(t, Object.keys(r.data?.presence || {}).length === 5, "the owner sees every role", Object.keys(r.data?.presence || {}));
  r = await call("GET", `/platform/presence?ids=${customer.id}`, { token: cTok });
  await check(t, r.status === 401, "a marketplace token can't read status → 401", r.status);
  r = await call("GET", `/platform/presence?ids=${customer.id}`);
  await check(t, r.status === 401, "no token → 401", r.status);
  r = await call("GET", `/platform/customers?pageSize=100`, { token: adminSession });
  const row = r.data?.items?.find((x) => x.id === customer.id);
  await check(t, row && "presence" in row && "avatarUrl" in row, "the customer list carries each row's photo and status", row && Object.keys(row));

  // ── Input checks ──
  r = await look(ownerSession, Array.from({ length: 101 }, (_, i) => i + 1));
  await check(t, r.status === 400, "more than 100 ids → 400", r.status);
  r = await call("GET", "/platform/presence?ids=1,abc", { token: ownerSession });
  await check(t, r.status === 400, "a malformed id → 400", r.status);
  r = await call("GET", "/platform/presence?ids=99999999999", { token: ownerSession });
  await check(t, r.status === 400, "an id beyond the database range → 400", r.status);
  for (const bad of ["", "short", "x".repeat(65), "has spaces in it 1234567890", 42]) {
    r = await call("POST", "/presence/beat", { token: cTok, body: { deviceId: bad } });
    await check(t, r.status === 400 && r.data?.code === "PRESENCE_BAD_DEVICE", `a malformed device id (${JSON.stringify(bad).slice(0, 12)}) → 400`, r.status);
  }
  r = await call("POST", "/presence/beat", { body: { deviceId: device() } });
  await check(t, r.status === 401, "a visitor can't beat → 401", r.status);
  r = await call("POST", "/presence/beat", { token: ownerSession, body: { deviceId: device() } });
  await check(t, r.status === 401, "an Admin Portal token can't use the marketplace beat → 401", r.status);
  r = await call("POST", "/platform/presence/beat", { token: cTok, body: { deviceId: device() } });
  await check(t, r.status === 401, "a marketplace token can't use the Admin Portal beat → 401", r.status);

  // Rate limit: 6 beats a minute per account and device
  const rl = device();
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await beat(mTok, rl)).status);
  await check(t, codes.slice(0, 6).every((c) => c === 200) && codes.slice(6).every((c) => c === 429), "a 7th beat within a minute → 429", codes);

  await check(t, answers.every((a) => a.status < 500), "no request answered with a server error", answers.filter((a) => a.status >= 500).map((a) => a.data));
  await check(t, !answers.some((a) => LEAK.test(JSON.stringify(a.data))), "no answer exposes database details");
});
