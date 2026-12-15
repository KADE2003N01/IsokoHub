// Personal data in terminal output: what is masked by default, what may be revealed, and the
// one way to reveal it.
//
//   Masked by default (revealable by the platform owner only, "personal_data.reveal"):
//     email addresses, phone numbers, postal addresses, pending email changes, IP addresses.
//   Never shown to anyone, revealed or not (see ALWAYS_REDACT in scripts/ops/cli.js):
//     passwords and hashes, reset/session/JWT tokens, TOTP secrets, recovery-code values,
//     enrolment PINs (outside the one command that issues one), keys and credentials.
//
// A reveal needs the owner's CURRENT authenticator code (the same check as every owner-approved
// terminal command) and writes one audit record BEFORE anything is shown. The record names the
// command, the records and the categories revealed; never the values themselves.
import prisma from "../utils/prisma.js";
import * as audit from "./audit.js";
import { authorize, auditActor, auditDetails, maskEmail, maskPhone } from "./actors.js";
import { OWNER_ONLY } from "./permissions.js";

export const REVEAL_PERMISSION = "personal_data.reveal";
export const REVEAL_ACTION = "platform.personal_data.revealed";

/** Output keys holding personal data, and the category each belongs to. */
export const PRIVATE_KEYS = {
  email: "email",
  platform_email: "email",
  platformEmail: "email",
  sentTo: "email",
  recipient: "email",
  pendingEmail: "email",
  pending_email: "email",
  // Administrator sign-in and work addresses (admin:show) are personal data too.
  signinEmail: "email",
  signin_email: "email",
  signInEmail: "email",
  pendingSigninEmail: "email",
  pending_signin_email: "email",
  workEmail: "email",
  work_email: "email",
  pending_work_email: "email",
  new_email: "email",
  phone: "phone",
  payment_phone: "phone",
  alternativePhone: "phone",
  shopPhone: "phone",
  ownerPhone: "phone",
  address: "address",
  ip: "ip",
  idNumber: "id_number",
};

/** National ID / passport: only the last three characters. */
export function maskIdNumber(value) {
  const s = String(value).replace(/\s+/g, "");
  return s.length <= 3 ? "***" : `***${s.slice(-3)}`;
}

export function maskAddress(value) {
  const s = String(value).trim();
  if (!s) return s;
  return `${s.slice(0, Math.min(3, Math.max(1, s.length - 3)))}*** (${s.length} characters)`;
}

/** 196.12.40.7 -> 196.12.*.*  ·  2001:db8::1 -> 2001:db8:*** */
export function maskIp(value) {
  const s = String(value);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) return s.split(".").slice(0, 2).concat("*", "*").join(".");
  return `${s.split(":").slice(0, 2).join(":")}:***`;
}

/**
 * Email addresses inside any text (an audit actor label is the actor's email, "approved by"
 * labels can be too). Masked by default wherever they appear; revealScope counts them.
 */
const EMAIL_IN_TEXT = /[^\s@<>"'(),;:*]+@[^\s@<>"'(),;:*]+\.[A-Za-z]{2,}/g;
export const hasEmbeddedEmail = (s) => typeof s === "string" && new RegExp(EMAIL_IN_TEXT.source).test(s);
export const maskEmbeddedEmails = (s) => (typeof s === "string" ? s.replace(EMAIL_IN_TEXT, (e) => maskEmail(e)) : s);

/** The masked form of one private value, by its key. */
export function maskValue(key, value) {
  if (typeof value !== "string" || !value) return value;
  switch (PRIVATE_KEYS[key]) {
    case "email":
      return value.includes("@") ? maskEmail(value) : value;
    case "phone":
      return maskPhone(value);
    case "address":
      return maskAddress(value);
    case "ip":
      return maskIp(value);
    case "id_number":
      return maskIdNumber(value);
    default:
      return value;
  }
}

/**
 * What a reveal of `data` would show: the categories present (with a value) and the ids of the
 * records holding them. Read-only, never returns a value.
 */
export function revealScope(data) {
  const categories = new Set();
  const records = new Set();
  const walk = (node, owner) => {
    if (Array.isArray(node)) return node.forEach((n) => walk(n, owner));
    if (!node || typeof node !== "object" || node instanceof Date) return;
    const id = node.id ?? node.applicationId ?? owner;
    for (const [k, v] of Object.entries(node)) {
      if (PRIVATE_KEYS[k] && typeof v === "string" && v) {
        categories.add(PRIVATE_KEYS[k]);
        if (id !== undefined && id !== null) records.add(String(id));
      } else if (hasEmbeddedEmail(v)) {
        categories.add("email");
        if (id !== undefined && id !== null) records.add(String(id));
      } else if (v && typeof v === "object") {
        walk(v, id);
      }
    }
  };
  walk(data, undefined);
  return { categories: [...categories].sort(), records: [...records].slice(0, 200), recordCount: records.size };
}

/**
 * Authorizes one terminal reveal and records it. Throws (nothing recorded, nothing shown) unless
 * the owner's current authenticator code is right. `ownerTerminalActor` is the existing check
 * (provisioning.js): owner ready, code verified with the sign-in rules (single use, failures
 * counted toward lock-out and audited).
 */
export async function authorizeTerminalReveal({ operator, ownerCode, host = null, command, scope }, { ownerTerminalActor, db = prisma }) {
  if (!OWNER_ONLY.includes(REVEAL_PERMISSION)) throw new Error("personal_data.reveal must be an owner-only power");
  const name = String(operator || "").trim();
  if (name.length < 3) throw Object.assign(new Error("A name is required to reveal personal data. Nothing was shown."), { statusCode: 400 });
  const actor = await ownerTerminalActor({ operator: name, ownerCode, host });
  authorize(actor, { ownerOnly: true, kind: "grant" });
  // Passing the client (not null) makes a failed audit write throw: no record, no reveal.
  await audit.record(
    {
      actor: auditActor(actor),
      action: REVEAL_ACTION,
      target: scope.records.length === 1 ? { type: "Record", id: scope.records[0] } : null,
      details: auditDetails(actor, {
        permission: REVEAL_PERMISSION,
        channel: "terminal",
        command: String(command).slice(0, 80),
        categories: scope.categories,
        records: scope.records,
        record_count: scope.recordCount,
      }),
    },
    db,
  );
  return { operator: name };
}
