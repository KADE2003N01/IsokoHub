/**
 * Nine SAMPLE platform administrators, for looking at how the Admin Portal behaves with each
 * account state. Every sample uses an @isokohub-sample.test address and a name starting "SAMPLE",
 * so they are easy to spot and the remove command can only ever touch them.
 *
 *   node scripts/platform/sample-admins.js create   create the nine (skips any that already exist)
 *   node scripts/platform/sample-admins.js list     show them and their state
 *   node scripts/platform/sample-admins.js remove   delete all nine (audit entries are kept)
 *
 * States:
 *   verified    email confirmed, ACTIVE            → can sign in (sets up 2FA on first sign-in)
 *   unverified  email NOT confirmed, ACTIVE        → sign-in refused: email not verified
 *   pending     email confirmed, PENDING_ONBOARDING → goes to onboarding, no portal access until activated
 */
import bcrypt from "bcryptjs";
import prisma from "../../src/utils/prisma.js";
import * as audit from "../../src/platform/audit.js";

export const SAMPLE_DOMAIN = "@isokohub-sample.test";

export const SAMPLES = [
  { group: "verified", email: `verified1${SAMPLE_DOMAIN}`, name: "SAMPLE Aline Uwase", password: "Verified1!Isoko2026", resp: ["customer_support"] },
  { group: "verified", email: `verified2${SAMPLE_DOMAIN}`, name: "SAMPLE Eric Mugisha", password: "Verified2!Isoko2026", resp: ["business_verification", "trust_safety"] },
  { group: "verified", email: `verified3${SAMPLE_DOMAIN}`, name: "SAMPLE Grace Ingabire", password: "Verified3!Isoko2026", resp: ["finance", "order_operations"] },
  { group: "unverified", email: `unverified1${SAMPLE_DOMAIN}`, name: "SAMPLE Patrick Niyonzima", password: "Unverified1!Isoko2026", resp: ["customer_support"] },
  { group: "unverified", email: `unverified2${SAMPLE_DOMAIN}`, name: "SAMPLE Diane Mukamana", password: "Unverified2!Isoko2026", resp: ["marketplace"] },
  { group: "unverified", email: `unverified3${SAMPLE_DOMAIN}`, name: "SAMPLE Olivier Habimana", password: "Unverified3!Isoko2026", resp: ["recruitment_assistant"] },
  { group: "pending", email: `pending1${SAMPLE_DOMAIN}`, name: "SAMPLE Claudine Uwimana", password: "Pending1!Isoko2026", resp: ["customer_support"] },
  { group: "pending", email: `pending2${SAMPLE_DOMAIN}`, name: "SAMPLE Jean Bosco Nkurunziza", password: "Pending2!Isoko2026", resp: ["order_operations"] },
  { group: "pending", email: `pending3${SAMPLE_DOMAIN}`, name: "SAMPLE Sandrine Iradukunda", password: "Pending3!Isoko2026", resp: ["business_verification"] },
];

const isSample = { email: { endsWith: SAMPLE_DOMAIN } };

async function create() {
  const owner = await prisma.user.findFirst({ where: { role: "PLATFORM_OWNER" }, select: { id: true, email: true } });
  if (!owner) throw new Error("No platform owner exists; bootstrap the owner first.");
  const now = new Date();
  for (const s of SAMPLES) {
    if (await prisma.user.findUnique({ where: { email: s.email }, select: { id: true } })) {
      console.log(`  = ${s.email} already exists, skipped`);
      continue;
    }
    const password_hash = await bcrypt.hash(s.password, 12);
    const active = s.group !== "pending";
    await prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: {
          name: s.name,
          email: s.email,
          password_hash,
          role: "PLATFORM_ADMIN",
          email_verified_at: s.group === "unverified" ? null : now,
          platform_admin: {
            create: {
              status: active ? "ACTIVE" : "PENDING_ONBOARDING",
              appointed_by_id: owner.id,
              appointment_source: "LEGACY_CLI",
              appointment_reason: `Sample data (${s.group}) for testing the Admin Portal`,
              invitation_accepted_at: now,
              activated_at: active ? now : null,
              activated_by_id: active ? owner.id : null,
              responsibilities: { create: s.resp.map((key) => ({ responsibility_key: key, assigned_by_id: owner.id })) },
            },
          },
        },
        select: { id: true, user_ref: true },
      });
      await audit.record({ actor: { id: owner.id, role: "PLATFORM_OWNER", label: owner.email }, action: "admin.sample_created", target: { type: "User", id: u.id }, details: { group: s.group, sample: true } }, tx);
      console.log(`  + ${s.group.padEnd(10)} ${s.email}  Account ID ${u.user_ref}`);
    }, { maxWait: 15000, timeout: 30000 });
  }
}

async function list() {
  const rows = await prisma.user.findMany({ where: isSample, orderBy: { id: "asc" }, select: { email: true, name: true, user_ref: true, email_verified_at: true, platform_admin: { select: { status: true } } } });
  if (!rows.length) return console.log("  No sample administrators.");
  for (const r of rows) console.log(`  ${r.user_ref}  ${r.email.padEnd(36)} ${(r.platform_admin?.status || "-").padEnd(19)} email ${r.email_verified_at ? "verified" : "NOT verified"}`);
}

async function remove() {
  const rows = await prisma.user.findMany({ where: { ...isSample, role: "PLATFORM_ADMIN" }, select: { id: true, email: true } });
  for (const r of rows) {
    await prisma.$transaction(async (tx) => {
      await tx.staffRecord.deleteMany({ where: { user_id: r.id } });
      await tx.user.delete({ where: { id: r.id } });
    }, { maxWait: 15000, timeout: 30000 });
    console.log(`  - ${r.email}`);
  }
  console.log(`  Removed ${rows.length} sample administrator(s).`);
}

const cmd = process.argv[2];
const run = { create, list, remove }[cmd];
if (!run) {
  console.error("Use: node scripts/platform/sample-admins.js create | list | remove");
  process.exit(1);
}
try {
  await run();
} catch (e) {
  console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
