// Owner-only "Delete account" from People (customers, vendors, candidates; administrators = revoke).
//
// Safe delete:
//  - No history (no orders as customer or shop, reviews, job applications or support cases):
//    the account is deleted completely (its shop, listings and candidate profile go with it).
//  - With history: the PERSON is erased but the records stay correct. Name, email, phone, password,
//    Google link, two-factor, photo and address are removed; the account can never sign in again;
//    a shop is hidden from the marketplace. Orders, payments, reviews and cases keep pointing at the
//    (now anonymous) account, so totals and the audit log stay true.
//  - Administrators: deleting = revoking (adminService.revoke), so their audit trail stays readable.
//  - The platform owner can't be deleted. Every delete needs a reason and is audited.
//
// An erased account is marked by suspended_reason === DELETED_REASON (no schema change needed).
import prisma from "../../utils/prisma.js";
import * as audit from "../audit.js";
import * as admins from "../admins/adminService.js";
import { deleteImageKitFile } from "../../services/imageKit.js";
import { authorize, auditActor, auditDetails, parseId, parseReason, NOT_FOUND, CONFLICT } from "../actors.js";
import { setActor } from "../../sync/actorContext.js";

export const DELETED_REASON = "Account deleted";
export const DELETED_NAME = "Deleted account";
export const isDeleted = (u) => u?.suspended_reason === DELETED_REASON;

async function historyOf(tx, id) {
  const [ordersAsCustomer, ordersAsShop, reviews, applications, cases] = await Promise.all([
    tx.order.count({ where: { customer_id: id } }),
    tx.order.count({ where: { vendor: { user_id: id } } }),
    tx.review.count({ where: { user_id: id } }),
    tx.application.count({ where: { candidate: { user_id: id } } }),
    tx.supportCase.count({ where: { opened_by_id: id } }),
  ]);
  return { ordersAsCustomer, ordersAsShop, reviews, applications, cases, any: ordersAsCustomer + ordersAsShop + reviews + applications + cases > 0 };
}

/** Erases the person, keeps the records. Runs inside `tx`. */
async function erase(tx, id, now) {
  await tx.user.update({
    where: { id },
    data: {
      name: DELETED_NAME,
      email: `deleted-${id}@deleted.isokohub.invalid`,
      phone: null,
      password_hash: null,
      google_id: null,
      totp_secret_enc: null,
      totp_enabled_at: null,
      avatar_url: null,
      avatar_file_id: null,
      avatar_storage_provider: null,
      address: null,
      pending_email: null,
      suspended_at: now,
      suspended_reason: DELETED_REASON,
      token_version: { increment: 1 }, // ends every session now
    },
  });
  await tx.authToken.deleteMany({ where: { user_id: id } });
  await tx.recoveryCode.deleteMany({ where: { user_id: id } });
  await tx.webAuthnCredential.deleteMany({ where: { user_id: id } });
  await tx.favorite.deleteMany({ where: { user_id: id } });
  // Presence: an erased person is never shown as online or "last seen".
  await tx.presenceDevice.deleteMany({ where: { user_id: id } });
  await tx.userPresence.deleteMany({ where: { user_id: id } });
  await tx.candidateProfile.updateMany({ where: { user_id: id }, data: { headline: null, phone: null, location: null, summary: null, links: [] } });
  await tx.vendor.updateMany({ where: { user_id: id }, data: { suspended_at: now, suspended_reason: "Owner account deleted", is_open: false } });
}

export async function deleteAccount(actor, rawId, rawReason, req = null) {
  authorize(actor, { ownerOnly: true, kind: "remove" });
  const id = parseId(rawId, "Account");
  const reason = parseReason(rawReason);
  const target = await prisma.user.findUnique({ where: { id }, select: {
    id: true, role: true, email: true, suspended_reason: true, avatar_file_id: true,
    vendor: { select: { image_file_id: true, cover_file_id: true, menu_items: { select: { image_file_id: true } } } },
  } });
  if (!target) throw NOT_FOUND("Account");
  if (target.role === "PLATFORM_OWNER") throw CONFLICT("The platform owner's account can't be deleted.");
  if (target.role === "PLATFORM_ADMIN") {
    await admins.revoke(actor, String(id), reason, req);
    return { result: "revoked", message: "Administrator access revoked permanently. Their audit trail is kept." };
  }
  if (isDeleted(target)) throw CONFLICT("This account was already deleted.");

  const now = new Date();
  const outcome = await prisma.$transaction(async (tx) => {
    await setActor(tx, actor);
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
    const history = await historyOf(tx, id);
    const base = { actor: auditActor(actor), target: { type: "User", id }, reason, req };
    if (!history.any) {
      await tx.staffRecord.deleteMany({ where: { user_id: id } });
      await tx.user.delete({ where: { id } }); // cascades: shop + listings, candidate profile, tokens…
      await audit.record({ ...base, action: "account.deleted", details: auditDetails(actor, { role: target.role, email: target.email, method: "removed" }) }, tx);
      return { result: "removed", message: "Account deleted completely (it had no orders or other history)." };
    }
    await erase(tx, id, now);
    await audit.record({ ...base, action: "account.deleted", details: auditDetails(actor, { role: target.role, email: target.email, method: "erased", kept: history }) }, tx);
    return { result: "erased", message: "Personal details erased and sign-in blocked. Orders, payments and other records were kept." };
  });
  if (target.avatar_file_id) await deleteImageKitFile(target.avatar_file_id);
  if (outcome.result === "removed" && target.vendor) {
    const fileIds = [target.vendor.image_file_id, target.vendor.cover_file_id, ...target.vendor.menu_items.map((item) => item.image_file_id)].filter(Boolean);
    await Promise.all(fileIds.map(deleteImageKitFile));
  }
  return outcome;
}
