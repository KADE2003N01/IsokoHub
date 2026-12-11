// Owner-only "Delete" from People. The server decides what actually happens (safe delete):
// no history → removed completely; with orders/payments/reviews/applications/cases → personal
// details erased and sign-in blocked, records kept; administrators → access revoked.
import platformApi from "./platformApi.js";
import { runAction } from "./platformActions.js";

/** Asks for a reason (and a fresh 2FA code when needed), deletes, returns the server's answer or null. */
export function deleteAccount(person, { admin = false, alsoCustomer = false } = {}) {
  const body = admin
    ? `Deleting an administrator revokes their access permanently. Their account and audit trail are kept so past actions stay readable. This can't be undone.`
    : `If ${person.name} has no orders, payments, reviews, job applications or support cases, the account is removed completely. Otherwise their name, email, phone, password and sign-in methods are erased, they can never sign in again, and the orders and other records are kept so the books stay correct.${alsoCustomer ? " This is their whole account: it is also a customer account." : ""} This can't be undone.`;
  return runAction({
    title: `Delete ${person.name}`,
    body,
    danger: true,
    confirmLabel: admin ? "Revoke and delete" : "Delete account",
    request: (vals) => platformApi.post(`/people/${person.id}/delete`, vals),
  });
}
