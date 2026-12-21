// People lists in the Admin Portal leave deleted accounts out by default. A deleted account
// whose person was erased (it had history) is kept as an empty record so orders, applications
// and the audit log stay correct (accounts/deleteService.js). It is only listed when the
// "Deleted" filter is chosen (?status=deleted). Nothing is removed from the database.
export const ACCOUNT_DELETED = "Account deleted"; // = deleteService.DELETED_REASON

/** A Prisma `where` fragment for User rows, by the list's status filter. */
export function deletedFilter(status) {
  return status === "deleted"
    ? { suspended_reason: ACCOUNT_DELETED }
    : { OR: [{ suspended_reason: null }, { suspended_reason: { not: ACCOUNT_DELETED } }] }; // `not` alone would drop NULLs
}
