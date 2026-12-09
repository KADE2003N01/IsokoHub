// Replay protection, code lock-out and sign-in rate limits live in PostgreSQL: they hold
// across two API processes running at once and across a restart. The Owner can't be
// locked out by an attacker who doesn't have the password.
import crypto from "node:crypto";
import { test, after } from "node:test";
import { Api, randomIp, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, fresh, throwaway, PW, mail, cleanup } from "./harness.js";

const a = new Api(3970 + crypto.randomInt(5));
const b = new Api(3975 + crypto.randomInt(5));
after(async () => {
  await b.stop();
  await cleanup(a);
});

const login = (api, email, password, ip) => api.call("POST", "/platform/auth/login", { body: { email, password }, ip });
const ip = randomIp;

test("persistent protections across processes and restarts", async (t) => {
  await prepareDatabase();
  await Promise.all([a.start(), b.start()]);
  const owner = await makeUser("p-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  const admin = await makeAdmin("p-admin");
  const adminKey = await enrolDirectly(admin);

  // ── Replay: a code accepted by one process is refused by the other, and after a restart ──
  let r = await login(a, owner.email, PW);
  const code = await fresh(owner.id, ownerKey);
  r = await a.call("POST", "/platform/auth/2fa/verify", { body: { ticket: r.data.ticket, code } });
  await check(t, r.status === 200, "process A accepts a fresh code", r.status);
  r = await login(b, owner.email, PW);
  const ticketB = r.data.ticket;
  r = await b.call("POST", "/platform/auth/2fa/verify", { body: { ticket: ticketB, code } });
  await check(t, r.status === 400 && r.data?.code === "PLATFORM_CODE_INVALID", "process B refuses the same code (replay across processes)", r.data);
  await a.start(); // restart
  r = await login(a, owner.email, PW);
  r = await a.call("POST", "/platform/auth/2fa/verify", { body: { ticket: r.data.ticket, code } });
  await check(t, r.status === 400, "after a restart the code is still refused", r.status);
  {
    const row = await prisma.platformAuthState.findUnique({ where: { user_id: owner.id } });
    await check(t, Number.isInteger(row?.last_totp_step), "last accepted step stored in PlatformAuthState");
  }
  // Two processes racing with the same new code: exactly one wins.
  {
    const c = await fresh(owner.id, ownerKey);
    const [t1, t2] = await Promise.all([login(a, owner.email, PW), login(b, owner.email, PW)]);
    const res = await Promise.all([
      a.call("POST", "/platform/auth/2fa/verify", { body: { ticket: t1.data.ticket, code: c } }),
      b.call("POST", "/platform/auth/2fa/verify", { body: { ticket: t2.data.ticket, code: c } }),
    ]);
    await check(t, res.filter((x) => x.status === 200).length === 1, "same code sent to both processes at once → exactly one sign-in", res.map((x) => x.status));
  }

  // ── Code lock: 5 wrong codes through A lock the account on B, and after a restart ──
  r = await login(a, admin.email, PW);
  const lockTicket = r.data.ticket;
  for (let i = 0; i < 5; i++) await (i % 2 ? b : a).call("POST", "/platform/auth/2fa/verify", { body: { ticket: lockTicket, code: String(200000 + i) } });
  r = await b.call("POST", "/platform/auth/2fa/verify", { body: { ticket: lockTicket, code: throwaway(adminKey) } });
  await check(t, r.status === 429 && r.data?.code === "PLATFORM_CODE_LOCKED", "5 wrong codes split over A and B → locked on B (even a right code)", r.data);
  await b.start();
  r = await b.call("POST", "/platform/auth/recovery", { body: { ticket: lockTicket, code: "aaaaa-bbbbb" } });
  await check(t, r.status === 429, "still locked after a restart (recovery codes too)", r.status);
  {
    const row = await prisma.platformAuthState.findUnique({ where: { user_id: admin.id } });
    const minutes = (row.locked_until - Date.now()) / 60000;
    await check(t, minutes > 13 && minutes <= 15.1, "the lock is temporary: 15 minutes", minutes);
    await prisma.platformAuthState.update({ where: { user_id: admin.id }, data: { locked_until: new Date(Date.now() - 1000), failed_window_started_at: new Date(Date.now() - 16 * 60000) } });
  }
  r = await b.call("POST", "/platform/auth/2fa/verify", { body: { ticket: lockTicket, code: await fresh(admin.id, adminKey) } });
  await check(t, r.status === 200, "once the lock has expired, a right code works again", r.status);

  // ── Per-IP limit on every sign-in attempt: 10 per 15 min, shared by A and B ──
  {
    const addr = ip();
    const statuses = [];
    for (let i = 0; i < 10; i++) statuses.push((await login(i % 2 ? b : a, mail(`nobody-${i}`), "wrong-pass-123", addr)).status);
    r = await login(a, mail("nobody-x"), "wrong-pass-123", addr);
    await check(t, statuses.every((s) => s === 401) && r.status === 429 && r.data?.code === "RATE_LIMITED", "11th attempt from one address (spread over A and B) → 429", { statuses, last: r.status });
    await a.start();
    r = await login(a, mail("nobody-y"), "wrong-pass-123", addr);
    await check(t, r.status === 429, "…still limited after a restart", r.status);
    r = await login(a, mail("nobody-y"), "wrong-pass-123", ip());
    await check(t, r.status === 401, "another address is not affected", r.status);
  }

  // ── Per email + address: 5 failed passwords ──
  {
    const addr = ip();
    for (let i = 0; i < 5; i++) await login(i % 2 ? b : a, admin.email, "wrong-pass-123", addr);
    r = await login(a, admin.email, PW, addr);
    await check(t, r.status === 429 && r.data?.code === "TOO_MANY_FAILED_LOGINS", "5 failed passwords for an email from one address → even the right one refused there", r.data);
    r = await login(b, admin.email, PW, ip());
    await check(t, r.status === 200 && r.data.step === "verify", "the same account from a clean address still signs in", r.status);
  }

  // ── Per email over all addresses: 20 failures, then only clean addresses may try ──
  {
    const used = [];
    for (let i = 0; i < 20; i++) {
      const addr = ip();
      used.push(addr);
      await login(i % 2 ? b : a, owner.email, `wrong-pass-${i}`, addr);
    }
    r = await login(a, owner.email, PW, used[3]);
    await check(t, r.status === 429 && r.data?.code === "TOO_MANY_FAILED_LOGINS", "after 20 failures from 20 addresses, an address that already failed is refused", r.data);
    r = await login(b, owner.email, "wrong-pass-again", ip());
    await check(t, r.status === 401, "a new address gets one try (wrong password → counted)", r.status);
    r = await login(a, owner.email, PW, ip());
    await check(t, r.status === 200 && r.data.step === "verify", "the Owner, from a clean address with the right password, is NOT locked out", r.data?.step);
  }

  // ── Stored keys reveal nothing ──
  {
    const rows = await prisma.authRateLimit.findMany({ take: 500, orderBy: { reset_at: "desc" } });
    await check(t, rows.length > 0 && rows.every((x) => /^[0-9a-f]{64}$/.test(x.key)), "rate-limit keys are SHA-256 hashes (no email or IP stored)", rows.length);
  }
});
