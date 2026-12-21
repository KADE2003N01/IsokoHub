// Owner-only "Delete account" from People (customers, vendors, candidates; administrators = revoke).
//
// Full delete (cascade): the account and EVERYTHING that belongs to it is removed, in one
// transaction:
//   - orders the person placed as a customer, and every order of their shop (with order items,
//     schedule events and the reviews on those orders);
//   - support cases they opened, or about their shop or their orders (with messages and notes);
//   - their shop, its listings, promotions and staff team; their favourites and reviews;
//   - their memberships as staff of other businesses;
//   - their candidate profile and job applications (documents, requests, interviews, offers);
//   - sign-in tokens, recovery codes, passkeys, presence.
// After the commit, their stored files are deleted: ImageKit images (avatar, shop logo and cover,
// listing photos, review photos) and private recruitment documents. Shops they reviewed get their
// rating recalculated.
//
// Kept: the audit log (append-only). Rows it holds about the person lose their link to the account
// (actor becomes empty); the deletion itself is recorded with the account's role, Account ID and
// counts, without the email.
//
//  - Accounts erased by the older "safe delete" (suspended_reason === DELETED_REASON) can be deleted
//    the same way: what was kept is removed now.
//  - Administrators: deleting = revoking (adminService.revoke), so their audit trail stays readable.
//  - The platform owner can't be deleted. Every delete needs a reason and is audited.
import fs from "node:fs/promises";
import prisma from "../../utils/prisma.js";
import * as audit from "../audit.js";
import * as admins from "../admins/adminService.js";
import { deleteImageKitFile } from "../../services/imageKit.js";
import { privatePath } from "../../middleware/privateUpload.js";
import { recomputeRating } from "../../utils/helpers.js";
import { authorize, auditActor, auditDetails, parseId, parseReason, NOT_FOUND, CONFLICT } from "../actors.js";
import { setActor } from "../../sync/actorContext.js";

// Marks accounts erased by the older "safe delete" (still shown as DELETED until fully deleted).
export const DELETED_REASON = "Account deleted";
export const DELETED_NAME = "Deleted account";
export const isDeleted = (u) => u?.suspended_reason === DELETED_REASON;

const ids = (rows) => rows.map((r) => r.id);

/** Everything that belongs to account `id`, found inside `tx` (rows locked by the caller). */
async function belongingsOf(tx, id) {
  const vendor = await tx.vendor.findUnique({ where: { user_id: id }, select: { id: true, image_file_id: true, cover_file_id: true } });
  const orders = await tx.order.findMany({ where: { OR: [{ customer_id: id }, ...(vendor ? [{ vendor_id: vendor.id }] : [])] }, select: { id: true } });
  const orderIds = ids(orders);
  const cases = await tx.supportCase.findMany({
    where: { OR: [{ opened_by_id: id }, ...(vendor ? [{ vendor_id: vendor.id }] : []), ...(orderIds.length ? [{ order_id: { in: orderIds } }] : [])] },
    select: { id: true },
  });
  // Reviews that go: theirs, on their shop, or on any order that goes.
  const reviews = await tx.review.findMany({
    where: { OR: [{ user_id: id }, ...(vendor ? [{ vendor_id: vendor.id }] : []), ...(orderIds.length ? [{ order_id: { in: orderIds } }] : [])] },
    select: { id: true, vendor_id: true, photos: { select: { image_file_id: true } } },
  });
  const items = vendor ? await tx.menuItem.findMany({ where: { vendor_id: vendor.id }, select: { image_file_id: true } }) : [];
  const documents = await tx.applicationDocument.findMany({ where: { application: { candidate: { user_id: id } } }, select: { stored_name: true } });
  const applications = await tx.application.count({ where: { candidate: { user_id: id } } });
  return { vendor, orderIds, caseIds: ids(cases), reviews, items, documents, applications };
}

export async function deleteAccount(actor, rawId, rawReason, req = null) {
  authorize(actor, { ownerOnly: true, kind: "remove" });
  const id = parseId(rawId, "Account");
  const reason = parseReason(rawReason);
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, user_ref: true, suspended_reason: true, avatar_file_id: true } });
  if (!target) throw NOT_FOUND("Account");
  if (target.role === "PLATFORM_OWNER") throw CONFLICT("The platform owner's account can't be deleted.");
  if (target.role === "PLATFORM_ADMIN") {
    await admins.revoke(actor, String(id), reason, req);
    return { result: "revoked", message: "Administrator access revoked permanently. Their audit trail is kept." };
  }

  const files = { imageKit: [], private: [] };
  const outcome = await prisma.$transaction(
    async (tx) => {
      await setActor(tx, actor);
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
      const b = await belongingsOf(tx, id);
      const ratedElsewhere = [...new Set(b.reviews.map((r) => r.vendor_id).filter((v) => v !== b.vendor?.id))];

      // Files to delete after the commit (never before: a rollback must not lose them).
      files.imageKit.push(target.avatar_file_id, b.vendor?.image_file_id, b.vendor?.cover_file_id, ...b.items.map((i) => i.image_file_id), ...b.reviews.flatMap((r) => r.photos.map((p) => p.image_file_id)));
      files.private.push(...b.documents.map((d) => d.stored_name));

      // Rows that would otherwise block the delete or outlive it, in dependency order.
      if (b.caseIds.length) await tx.supportCase.deleteMany({ where: { id: { in: b.caseIds } } });
      if (b.reviews.length) await tx.review.deleteMany({ where: { id: { in: ids(b.reviews) } } });
      if (b.orderIds.length) await tx.order.deleteMany({ where: { id: { in: b.orderIds } } }); // items, schedule events go with them
      await tx.businessMember.deleteMany({ where: { user_id: id } }); // staff of other businesses
      await tx.staffRecord.deleteMany({ where: { user_id: id } });
      await tx.user.delete({ where: { id } }); // cascades: shop, listings, promos, team, favourites, candidate profile, applications, tokens, presence…
      for (const vendorId of ratedElsewhere) await recomputeRating(vendorId, tx);

      const counts = { orders: b.orderIds.length, supportCases: b.caseIds.length, reviews: b.reviews.length, listings: b.items.length, applications: b.applications, documents: b.documents.length, shop: !!b.vendor };
      await audit.record(
        { actor: auditActor(actor), target: { type: "User", id }, reason, action: "account.deleted", details: auditDetails(actor, { role: target.role, account_id: target.user_ref, method: "removed_with_related_data", previously_erased: isDeleted(target), removed: counts }), req },
        tx,
      );
      return { result: "removed", counts };
    },
    { maxWait: 15000, timeout: 60000 },
  );

  // Stored files: best effort after the commit; failures are reported, not hidden.
  const fileFailures = [];
  for (const fileId of [...new Set(files.imageKit.filter(Boolean))]) {
    await deleteImageKitFile(fileId).catch(() => fileFailures.push(`image ${fileId}`));
  }
  for (const stored of new Set(files.private)) {
    try {
      await fs.rm(privatePath(stored), { force: true });
    } catch {
      fileFailures.push(`document ${stored}`);
    }
  }
  if (fileFailures.length) console.error(`Account delete: ${fileFailures.length} stored file(s) could not be deleted (they may need manual removal).`);

  const c = outcome.counts;
  const parts = [c.shop && "their shop and its listings", c.orders && `${c.orders} order${c.orders === 1 ? "" : "s"}`, c.reviews && `${c.reviews} review${c.reviews === 1 ? "" : "s"}`, c.supportCases && `${c.supportCases} support case${c.supportCases === 1 ? "" : "s"}`, c.applications && `${c.applications} job application${c.applications === 1 ? "" : "s"}`].filter(Boolean);
  return {
    result: "removed",
    removed: c,
    fileFailures: fileFailures.length,
    message: `Account deleted completely${parts.length ? `, with ${parts.join(", ")}` : ""}.${fileFailures.length ? ` ${fileFailures.length} stored file(s) couldn't be deleted and may need manual removal.` : ""}`,
  };
}

