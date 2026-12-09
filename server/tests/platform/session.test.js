// Platform tokens: separate signing key, HS256 pinned, issuer/audience/type/expiry checked,
// and configuration that refuses shared or weak keys. Ordinary sessions are unaffected.
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { test, after } from "node:test";
import {
  Api, prisma, jwt, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, ordinaryToken, platformToken, SERVER_DIR, cleanup,
} from "./harness.js";

const api = new Api();
after(() => cleanup(api));

test("platform session tokens", async (t) => {
  await prepareDatabase();
  await api.start();
  const owner = await makeUser("s-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  const admin = await makeAdmin("s-admin");
  const customer = await makeUser("s-customer");
  const session = await signIn(api, owner, ownerKey);
  const me = (token) => api.call("GET", "/platform/auth/me", { token });
  const base = { typ: "platform", id: owner.id, tv: owner.token_version, mfa: Math.floor(Date.now() / 1000) };

  await check(t, (await me(session)).status === 200, "a real platform session works");
  const decoded = jwt.decode(session, { complete: true });
  await check(
    t,
    decoded.header.alg === "HS256" && decoded.payload.iss === "isokohub-platform" && decoded.payload.aud === "isokohub-platform-api" && decoded.payload.typ === "platform" && decoded.payload.exp - decoded.payload.iat === 8 * 3600,
    "session: HS256, issuer isokohub-platform, audience isokohub-platform-api, typ platform, 8 hours",
    decoded.header,
  );
  await check(t, (await me(platformToken(base))).status === 200, "a token signed like a real one is accepted (control)");

  const refused = async (label, token) => {
    const r = await me(token);
    await check(t, r.status === 401 && r.data?.code === "PLATFORM_SESSION_INVALID", `refused: ${label}`, r);
  };
  await refused("signed with JWT_SECRET (the shop key)", platformToken(base, { secret: process.env.JWT_SECRET }));
  await refused("signed with PLATFORM_SECRET_KEY (the encryption key)", platformToken(base, { secret: process.env.PLATFORM_SECRET_KEY }));
  await refused("signed with a random key", platformToken(base, { secret: crypto.randomBytes(32).toString("hex") }));
  await refused("wrong audience", platformToken(base, { audience: "isokohub-api" }));
  await refused("wrong issuer", platformToken(base, { issuer: "isokohub" }));
  await refused("HS512 with the right key (algorithm pinned to HS256)", platformToken(base, { algorithm: "HS512" }));
  {
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const none = `${enc({ alg: "none", typ: "JWT" })}.${enc({ ...base, iss: "isokohub-platform", aud: "isokohub-platform-api", iat: now, exp: now + 3600 })}.`;
    await refused('alg "none" (unsigned)', none);
  }
  await refused("expired", platformToken({ ...base, exp: Math.floor(Date.now() / 1000) - 5 }));
  await refused("a sign-in ticket used as a session (typ platform_mfa)", platformToken({ typ: "platform_mfa", id: owner.id, tv: owner.token_version, step: "verify" }));
  await refused("no typ", platformToken({ id: owner.id, tv: owner.token_version }));
  await refused("stale token_version", platformToken({ ...base, tv: owner.token_version + 7 }));
  await refused("an ordinary shop session of the same account", ordinaryToken(owner));
  await refused("an ordinary shop session of a customer", ordinaryToken(customer));
  await refused("garbage", "not.a.token");

  // A session used where a ticket is expected.
  const r = await api.call("POST", "/platform/auth/2fa/verify", { body: { ticket: session, code: "123456" } });
  await check(t, r.status === 401 && r.data?.code === "PLATFORM_TICKET_EXPIRED", "a session used as a sign-in ticket → refused", r.data);
  const r2 = await api.call("POST", "/platform/auth/2fa/setup", { body: { ticket: platformToken({ typ: "platform_mfa", id: admin.id, tv: admin.token_version, step: "setup" }, { secret: process.env.JWT_SECRET }) } });
  await check(t, r2.status === 401, "a ticket signed with the shop key → refused", r2.status);

  // The shop side: platform tokens never work there; ordinary sessions keep working.
  await check(t, (await api.call("GET", "/auth/me", { token: session })).status === 401, "platform session refused by the shop API");
  const shop = await api.call("POST", "/auth/login", { body: { email: customer.email, password: "Platform-Test-Pass-1" } });
  await check(t, shop.status === 200 && (await api.call("GET", "/auth/me", { token: shop.data.token })).status === 200, "ordinary customer sessions still work");
  const before = ordinaryToken(await prisma.user.findUnique({ where: { id: customer.id } }));
  await check(t, (await api.call("GET", "/auth/me", { token: before })).status === 200, "an ordinary session issued before is not invalidated");
  {
    const shopToken = jwt.decode(shop.data.token, { complete: true });
    await check(t, shopToken.header.alg === "HS256", "shop sessions are HS256 too");
    const hs512 = jwt.sign({ id: customer.id, role: customer.role, tv: customer.token_version }, process.env.JWT_SECRET, { algorithm: "HS512", expiresIn: "1h" });
    await check(t, (await api.call("GET", "/auth/me", { token: hs512 })).status === 401, "shop API pins HS256 (an HS512 token is refused)");
  }
});

test("configuration refuses missing, short or shared platform keys", async (t) => {
  const run = (overrides) => {
    const env = { ...process.env, ...overrides };
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", "await import('./src/config/env.js'); console.log('CONFIG_OK')"], { cwd: SERVER_DIR, env, encoding: "utf8" });
    return { ok: res.stdout.includes("CONFIG_OK"), text: `${res.stdout}${res.stderr}` };
  };
  const k1 = crypto.randomBytes(32).toString("base64url");
  const k2 = crypto.randomBytes(32).toString("base64url");
  await check(t, run({}).ok, "the test configuration itself is accepted (control)");
  let r = run({ PLATFORM_JWT_SECRET: process.env.JWT_SECRET });
  await check(t, !r.ok && /must all be different/.test(r.text) && !r.text.includes(process.env.JWT_SECRET), "PLATFORM_JWT_SECRET = JWT_SECRET → refused (value not printed)");
  r = run({ PLATFORM_JWT_SECRET: process.env.PLATFORM_SECRET_KEY });
  await check(t, !r.ok && /must all be different/.test(r.text), "PLATFORM_JWT_SECRET = PLATFORM_SECRET_KEY → refused");
  r = run({ PLATFORM_SECRET_KEY: "short-key", PLATFORM_JWT_SECRET: k2 });
  await check(t, !r.ok && /at least 32 characters/.test(r.text) && !r.text.includes("short-key"), "a short key → refused (value not printed)");
  r = run({ PLATFORM_SECRET_KEY: k1, PLATFORM_JWT_SECRET: "" });
  await check(t, !r.ok && /or neither/.test(r.text), "only one of the two platform keys → refused");
  r = run({ PLATFORM_SECRET_KEY: "", PLATFORM_JWT_SECRET: "" });
  await check(t, r.ok, "neither key (development) → starts, Admin Portal off");
  r = run({ PLATFORM_SECRET_KEY: "", PLATFORM_JWT_SECRET: "", NODE_ENV: "production", BREVO_API_KEY: "x", BREVO_SENDER_EMAIL: "a@b.c" });
  await check(t, !r.ok && /required in production/.test(r.text), "neither key in production → refused");
});

test("Admin Portal off when the keys are missing", async (t) => {
  const off = new Api(3980 + crypto.randomInt(9));
  const saved = { a: process.env.PLATFORM_SECRET_KEY, b: process.env.PLATFORM_JWT_SECRET };
  process.env.PLATFORM_SECRET_KEY = "";
  process.env.PLATFORM_JWT_SECRET = "";
  try {
    await off.start();
    const r = await off.call("POST", "/platform/auth/login", { body: { email: "x@example.test", password: "x" } });
    await check(t, r.status === 503 && r.data?.code === "PLATFORM_NOT_CONFIGURED", "sign-in answers 503 PLATFORM_NOT_CONFIGURED", r);
  } finally {
    process.env.PLATFORM_SECRET_KEY = saved.a;
    process.env.PLATFORM_JWT_SECRET = saved.b;
    await off.stop();
  }
});
