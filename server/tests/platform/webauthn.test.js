// G9: security keys / passkeys (WebAuthn) as an additional second factor, tested with a
// software authenticator (P-256 / ES256 via node:crypto, "none" attestation). Covers
// registration (step-up required), sign-in and step-up with a key, single-use challenges,
// the signature counter, wrong/foreign keys counting as failures, revocation, and keys
// being revoked by a 2FA reset. TOTP keeps working throughout.
import crypto from "node:crypto";
import { test, after } from "node:test";

process.env.WEBAUTHN_RP_ID = "localhost";
process.env.WEBAUTHN_ORIGINS = "http://localhost:5173";
const { Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, fresh, platformToken, PW, cleanup } = await import("./harness.js");

const RP_ID = "localhost";
const ORIGIN = "http://localhost:5173";
const api = new Api();
after(() => cleanup(api));

// ── Minimal CBOR encoder (maps, ints, byte and text strings) ──
function cborHead(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}
function cbor(v) {
  if (Number.isInteger(v)) return v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([cborHead(2, v.length), v]);
  if (typeof v === "string") return Buffer.concat([cborHead(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (v instanceof Map) return Buffer.concat([cborHead(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error("cbor: unsupported");
}
const b64u = (b) => Buffer.from(b).toString("base64url");
const sha256 = (b) => crypto.createHash("sha256").update(b).digest();

class SoftKey {
  constructor() {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.priv = privateKey;
    const jwk = publicKey.export({ format: "jwk" });
    this.cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
    this.id = crypto.randomBytes(32);
    this.counter = 0;
  }
  client(type, challenge) {
    return Buffer.from(JSON.stringify({ type, challenge, origin: ORIGIN, crossOrigin: false }));
  }
  counterBytes(n) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  }
  attest(options) {
    const idLen = Buffer.alloc(2);
    idLen.writeUInt16BE(this.id.length);
    const authData = Buffer.concat([sha256(Buffer.from(RP_ID)), Buffer.from([0x41]), this.counterBytes(0), Buffer.alloc(16), idLen, this.id, this.cose]);
    const att = cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return { id: b64u(this.id), rawId: b64u(this.id), type: "public-key", response: { clientDataJSON: b64u(this.client("webauthn.create", options.challenge)), attestationObject: b64u(att), transports: ["usb"] }, clientExtensionResults: {} };
  }
  /** `counter`: override to test the cloned-key check. */
  assert(options, { counter = ++this.counter, id = this.id } = {}) {
    const authData = Buffer.concat([sha256(Buffer.from(RP_ID)), Buffer.from([0x01]), this.counterBytes(counter)]);
    const cd = this.client("webauthn.get", options.challenge);
    const signature = crypto.sign("sha256", Buffer.concat([authData, sha256(cd)]), this.priv);
    return { id: b64u(id), rawId: b64u(id), type: "public-key", response: { clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(signature) }, clientExtensionResults: {} };
  }
}

test("WebAuthn security keys", async (t) => {
  await prepareDatabase();
  await api.start();
  const owner = await makeUser("wa-owner", { role: "PLATFORM_OWNER" });
  const ownerKey = await enrolDirectly(owner);
  let O = await signIn(api, owner, ownerKey);
  const key = new SoftKey();
  const call = (m, p, token, body) => api.call(m, p, { token, body });
  // Adding/removing a key and resetting someone's 2FA are always-ask kinds (platform/auth/unlocks.js):
  // a code entered for that action. `unlock` is the portal's step-up dialog for one kind.
  const unlock = async (token, u, totpKey, kind) => {
    const x = await call("POST", "/platform/auth/step-up", token, { code: await fresh(u.id, totpKey), kind });
    if (x.status !== 200 || !x.data?.token) throw new Error(`step-up for ${kind} failed: ${JSON.stringify(x.data)}`);
    return x.data.token;
  };

  // Registration needs fresh two-factor.
  const stale = platformToken({ typ: "platform", id: owner.id, tv: owner.token_version, mfa: Math.floor(Date.now() / 1000) - 11 * 60 });
  let r = await call("POST", "/platform/auth/security-keys/options", stale);
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED", "registering a key needs fresh two-factor", r.data);
  r = await call("POST", "/platform/auth/security-keys/options", O);
  await check(t, r.status === 403 && r.data?.code === "STEP_UP_REQUIRED" && r.data.kind === "always.me.security_key_add", "a fresh sign-in alone doesn't unlock adding a key (always-ask action)", r.data);
  O = await unlock(O, owner, ownerKey, "always.me.security_key_add");
  r = await call("POST", "/platform/auth/security-keys/options", O);
  await check(t, r.status === 200 && r.data.options?.challenge && r.data.options.rp.id === RP_ID, "registration options", r.data?.options?.rp);
  const regOpts = r.data.options;
  r = await call("POST", "/platform/auth/security-keys", O, { name: "Test key", response: { ...key.attest(regOpts), response: { ...key.attest(regOpts).response, clientDataJSON: b64u(key.client("webauthn.create", "wrong-challenge")) } } });
  await check(t, r.status === 400 && r.data?.code === "WEBAUTHN_FAILED", "a response for another challenge → refused", r.data);
  r = await call("POST", "/platform/auth/security-keys", O, { name: "Test key", response: key.attest(regOpts) });
  await check(t, r.status === 400 && r.data?.code === "WEBAUTHN_CHALLENGE_EXPIRED", "the challenge was used up by the failed attempt (single use)", r.data);
  r = await call("POST", "/platform/auth/security-keys/options", O);
  r = await call("POST", "/platform/auth/security-keys", O, { name: "Test key", response: key.attest(r.data.options) });
  await check(t, r.status === 200 && r.data.key?.name === "Test key", "the key is registered", r.data);
  const keyId = r.data.key.id;
  r = await call("GET", "/platform/auth/me", O);
  await check(t, r.data?.securityKeys === 1, "me shows one security key", r.data?.securityKeys);

  // Sign-in with the key instead of the code.
  const login = async () => (await call("POST", "/platform/auth/login", null, { email: owner.email, password: PW })).data;
  let l = await login();
  await check(t, l.step === "verify" && l.securityKeyAvailable === true, "sign-in offers the security key", l);
  r = await call("POST", "/platform/auth/security-key/options", null, { ticket: l.ticket });
  await check(t, r.status === 200 && r.data.options.allowCredentials?.length === 1, "authentication options list the key", r.data);
  let opts = r.data.options;
  const good = key.assert(opts);
  r = await call("POST", "/platform/auth/security-key/verify", null, { ticket: l.ticket, response: good });
  await check(t, r.status === 200 && r.data.token, "a valid assertion → signed in", r.data);
  O = r.data.token;
  r = await call("POST", "/platform/auth/security-key/verify", null, { ticket: l.ticket, response: good });
  await check(t, r.status === 400 && r.data?.code === "WEBAUTHN_CHALLENGE_EXPIRED", "replaying the same assertion → refused", r.data);

  // Counter, foreign key, wrong user.
  l = await login();
  opts = (await call("POST", "/platform/auth/security-key/options", null, { ticket: l.ticket })).data.options;
  r = await call("POST", "/platform/auth/security-key/verify", null, { ticket: l.ticket, response: key.assert(opts, { counter: 1 }) });
  await check(t, r.status === 400 && r.data?.code === "WEBAUTHN_FAILED" && !r.data.token, "a signature counter that didn't increase (cloned key) → refused", r.data);
  l = await login();
  opts = (await call("POST", "/platform/auth/security-key/options", null, { ticket: l.ticket })).data.options;
  const stranger = new SoftKey();
  r = await call("POST", "/platform/auth/security-key/verify", null, { ticket: l.ticket, response: stranger.assert(opts) });
  await check(t, r.status === 400 && r.data?.code === "WEBAUTHN_FAILED", "an unregistered key → refused", r.data);
  l = await login();
  opts = (await call("POST", "/platform/auth/security-key/options", null, { ticket: l.ticket })).data.options;
  r = await call("POST", "/platform/auth/security-key/verify", null, { ticket: l.ticket, response: stranger.assert(opts, { id: key.id }) });
  await check(t, r.status === 400 && r.data?.code === "WEBAUTHN_FAILED", "the right credential id with the wrong private key → refused", r.data);
  {
    const fails = await prisma.auditLog.count({ where: { action: "platform.webauthn.failed", target_id: String(owner.id) } });
    const st = await prisma.platformAuthState.findUnique({ where: { user_id: owner.id } });
    await check(t, fails >= 4 && st.failed_count >= 3, "failures are audited and count toward the lock-out", { fails, attempts: st?.failed_count });
  }
  // The authenticator code still works (and clears the failure count).
  O = await signIn(api, owner, ownerKey);
  await check(t, (await call("GET", "/platform/auth/me", O)).status === 200, "TOTP sign-in still works with a key registered");

  // Step-up with the key.
  r = await call("POST", "/platform/auth/step-up/security-key/options", O);
  r = await call("POST", "/platform/auth/step-up/security-key", O, { response: key.assert(r.data.options) });
  await check(t, r.status === 200 && r.data.token, "step-up with the security key", r.data);

  // Another account's key can't be used for this account.
  const admin = await makeAdmin("wa-admin", { permissions: ["customers.view"] });
  const adminTotp = await enrolDirectly(admin);
  let AS = await signIn(api, admin, adminTotp);
  AS = await unlock(AS, admin, adminTotp, "always.me.security_key_add");
  const adminKey = new SoftKey();
  r = await call("POST", "/platform/auth/security-keys/options", AS);
  r = await call("POST", "/platform/auth/security-keys", AS, { name: "Admin key", response: adminKey.attest(r.data.options) });
  await check(t, r.status === 200, "an admin registers their own key", r.data);
  r = await call("POST", "/platform/auth/step-up/security-key/options", O);
  r = await call("POST", "/platform/auth/step-up/security-key", O, { response: adminKey.assert(r.data.options) });
  await check(t, r.status === 400 && r.data?.code === "WEBAUTHN_FAILED", "the owner can't step up with the admin's key", r.data);
  r = await call("DELETE", `/platform/auth/security-keys/${keyId}`, await unlock(AS, admin, adminTotp, "always.me.security_key_remove"));
  await check(t, r.status === 404, "an admin can't remove the owner's key", r.status);

  // 2FA reset revokes the admin's keys.
  O = await signIn(api, owner, ownerKey);
  r = await call("POST", `/platform/admins/${admin.id}/2fa/reset`, await unlock(O, owner, ownerKey, "always.admins.reset_2fa"), { reason: "Lost authenticator and key" });
  await check(t, r.status === 200 && (await prisma.webAuthnCredential.count({ where: { user_id: admin.id, revoked_at: null } })) === 0, "a 2FA reset revokes every security key of that admin", r.status);

  // Revocation of one's own key.
  r = await call("DELETE", `/platform/auth/security-keys/${keyId}`, await unlock(O, owner, ownerKey, "always.me.security_key_remove"));
  await check(t, r.status === 200 && r.data.keys.find((k) => k.id === keyId)?.revokedAt, "the owner removes their key", r.data);
  l = await login();
  r = await call("POST", "/platform/auth/security-key/options", null, { ticket: l.ticket });
  await check(t, r.status === 400 && r.data?.code === "WEBAUTHN_NONE" && !l.securityKeyAvailable, "a removed key can't be used; sign-in no longer offers it", r.data);
  {
    const rows = await prisma.webAuthnCredential.findMany({ where: { user_id: owner.id } });
    await check(t, rows.every((k) => !JSON.stringify(k, (x, v) => (typeof v === "bigint" ? String(v) : v)).includes(PW)), "stored: public key and counter only");
  }
});
