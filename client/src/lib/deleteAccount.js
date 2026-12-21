// Owner-only "Delete" from People. Customers, vendors and candidates: the account and everything
// that belongs to it is removed (platform/accounts/deleteService.js). Administrators: access revoked.
import platformApi from "./platformApi.js";
import { runAction } from "./platformActions.js";

/** Asks for a reason (and a fresh 2FA code when needed), deletes, returns the server's answer or null. */
export function deleteAccount(person, { admin = false, alsoCustomer = false } = {}) {
  const body = admin
    ? `Deleting an administrator revokes their access permanently. Their account and audit trail are kept so past actions stay readable. This can't be undone.`
    : `Deleting ${person.name} removes the account and everything that belongs to it: orders (as a customer and at their shop), reviews, support cases, their shop and listings, job applications and uploaded files. Other businesses' records of those orders go too.${alsoCustomer ? " This is their whole account: it is also a customer account." : ""} This can't be undone.`;
  return runAction({
    title: `Delete ${person.name}`,
    body,
    danger: true,
    confirmLabel: admin ? "Revoke and delete" : "Delete account",
    request: (vals) => platformApi.post(`/people/${person.id}/delete`, vals),
  });
}
