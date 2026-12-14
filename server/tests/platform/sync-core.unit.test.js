// Sync core (§G.1, Correction 9, D-8): canonical JSON, signatures, sealing and package
// verification. No database; every package is written to a temporary folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonicalize } from "../../src/sync/canonical.js";
import { generateKeyPair, privateKeyFromDer, publicKeyFromRaw, openSealed } from "../../src/sync/crypto.js";
import { writePackage, verifyPackage, PackageVerificationError } from "../../src/sync/package.js";

test("RFC 8785 published example canonicalizes byte for byte", () => {
  // RFC 8785 §3.2.2 sample input and output.
  const input = JSON.parse('{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001],"string":"\\u20ac$\\u000F\\u000aA\'\\u0042\\u0022\\u005c\\\\\\"\\/","literals":[null,true,false]}');
  assert.equal(canonicalize(input), '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}');
});

test("key order does not change canonical bytes; unsupported values are refused", () => {
  const a = { b: 1, a: { d: [3, { y: 1, x: 2 }], c: null } };
  const b = { a: { c: null, d: [3, { x: 2, y: 1 }] }, b: 1 };
  assert.equal(canonicalize(a), canonicalize(b));
  assert.equal(canonicalize({ "é": 1, e: 2, Z: 3 }), '{"Z":3,"e":2,"é":1}');
  assert.throws(() => canonicalize({ x: undefined }));
  assert.throws(() => canonicalize({ x: NaN }));
  assert.throws(() => canonicalize({ x: new Date() }));
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isokohub-sync-core-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const signer = generateKeyPair("ed25519");
  const recipient = generateKeyPair("x25519");
  const img = path.join(dir, "1765000000000-0123456789ab.png");
  fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]));
  return { dir, signer, recipient, img };
}
const manifestBase = (fp) => ({ manifest_id: "m-1", created_at: "2026-12-14T10:00:00.000Z", environment_id: "OFFLINE", entity_count: 1, schema_version: 1, package_type: "SUBMISSION", direction: "OFFLINE_TO_PRODUCTION", signing_key_fingerprint: fp, submitted_by: { actor_role: "PLATFORM_OWNER", actor_label: "terminal: Owner" }, snapshot_at: null });
const trust = (kp) => new Map([[kp.fingerprint, publicKeyFromRaw(kp.publicKey, "ed25519")]]);
const expected = { direction: "OFFLINE_TO_PRODUCTION", packageTypes: new Set(["SUBMISSION"]) };

test("a signed package verifies, and every alteration is detected before anything is applied", (t) => {
  const { dir, signer, img } = fixture(t);
  const write = (name) => {
    const pkg = path.join(dir, name);
    writePackage(pkg, {
      manifest: manifestBase(signer.fingerprint),
      payload: { entries: [{ sync_ref: "a", op: "INSERT" }] },
      files: [{ sourcePath: img, stored_name: path.basename(img), mime_type: "image/png", entity_ref: "a", field: "image_url" }],
      signingKey: privateKeyFromDer(signer.privateKeyDer),
    });
    return pkg;
  };
  const ok = verifyPackage(write("ok"), { trustedKeys: trust(signer), expected });
  assert.equal(ok.payload.entries[0].sync_ref, "a");
  assert.equal(ok.files.length, 1);

  const cases = [
    ["payload altered", (p) => fs.writeFileSync(path.join(p, "payload.json"), '{"entries":[]}'), "PAYLOAD_HASH_MISMATCH"],
    ["manifest altered", (p) => { const m = JSON.parse(fs.readFileSync(path.join(p, "manifest.json"))); m.entity_count = 9; fs.writeFileSync(path.join(p, "manifest.json"), canonicalize(m)); }, "BAD_SIGNATURE"],
    ["file altered", (p) => { const f = fs.readdirSync(path.join(p, "files"))[0]; fs.appendFileSync(path.join(p, "files", f), "x"); }, "FILE_HASH_MISMATCH"],
    ["file removed", (p) => { const f = fs.readdirSync(path.join(p, "files"))[0]; fs.rmSync(path.join(p, "files", f)); }, "FILE_MISSING"],
    ["file added", (p) => fs.writeFileSync(path.join(p, "files", "f".repeat(64)), "extra"), "UNDECLARED_FILE"],
    ["signature removed", (p) => fs.rmSync(path.join(p, "manifest.sig")), "PACKAGE_INCOMPLETE"],
  ];
  for (const [name, mutate, code] of cases) {
    const pkg = write(name.replace(/\s/g, "-"));
    mutate(pkg);
    assert.throws(() => verifyPackage(pkg, { trustedKeys: trust(signer), expected }), (e) => e instanceof PackageVerificationError && e.code === code, name);
  }
  // A different (untrusted) key, or the wrong direction.
  const other = generateKeyPair("ed25519");
  assert.throws(() => verifyPackage(write("untrusted"), { trustedKeys: trust(other), expected }), { code: "UNTRUSTED_SIGNING_KEY" });
  assert.throws(() => verifyPackage(write("direction"), { trustedKeys: trust(signer), expected: { direction: "PRODUCTION_TO_OFFLINE" } }), { code: "WRONG_DIRECTION" });
});

test("private documents and ineligible files can never be packaged", (t) => {
  const { dir, signer } = fixture(t);
  const doc = path.join(dir, `${"a".repeat(32)}.pdf`);
  fs.writeFileSync(doc, "%PDF-1.7");
  assert.throws(() => writePackage(path.join(dir, "p"), {
    manifest: manifestBase(signer.fingerprint), payload: {},
    files: [{ sourcePath: doc, stored_name: path.basename(doc), mime_type: "application/pdf", entity_ref: "a", field: "image_url" }],
    signingKey: privateKeyFromDer(signer.privateKeyDer),
  }), { code: "FILE_NOT_ELIGIBLE" });
});

test("sealed Production → Offline packages decrypt only with the recipient key and detect tampering", (t) => {
  const { dir, signer, recipient } = fixture(t);
  const pkg = path.join(dir, "sealed");
  const manifest = { ...manifestBase(signer.fingerprint), package_type: "FULL", direction: "PRODUCTION_TO_OFFLINE", submitted_by: null, snapshot_at: "2026-12-14T10:00:00.000Z" };
  writePackage(pkg, { manifest, payload: { users: [{ user_ref: "12345678", email: "c@example.test" }] }, signingKey: privateKeyFromDer(signer.privateKeyDer), sealTo: recipient });
  assert.equal(fs.existsSync(path.join(pkg, "payload.json")), false, "no plaintext payload on disk");
  assert.ok(!fs.readFileSync(path.join(pkg, "payload.sealed")).toString("latin1").includes("c@example.test"));
  const exp = { direction: "PRODUCTION_TO_OFFLINE", packageTypes: new Set(["FULL"]) };
  const opener = ({ envelope, ciphertext }) => openSealed(envelope, ciphertext, privateKeyFromDer(recipient.privateKeyDer), recipient.publicKey);
  const ok = verifyPackage(pkg, { trustedKeys: trust(signer), expected: exp, opener });
  assert.equal(ok.payload.users[0].user_ref, "12345678");

  const wrong = generateKeyPair("x25519");
  const wrongOpener = ({ envelope, ciphertext }) => openSealed(envelope, ciphertext, privateKeyFromDer(wrong.privateKeyDer), wrong.publicKey);
  assert.throws(() => verifyPackage(pkg, { trustedKeys: trust(signer), expected: exp, opener: wrongOpener }), { code: "UNSEAL_FAILED" });
  const ct = fs.readFileSync(path.join(pkg, "payload.sealed")); ct[0] ^= 0xff; fs.writeFileSync(path.join(pkg, "payload.sealed"), ct);
  assert.throws(() => verifyPackage(pkg, { trustedKeys: trust(signer), expected: exp, opener }), { code: "UNSEAL_FAILED" });
});
