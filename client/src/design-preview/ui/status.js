// DESIGN PREVIEW ONLY: labels and tones for the status tags (plan 2.2, payment wording 11.2).
export function orderStatus(s, labels) {
  return {
    NEW: ["New", "new"],
    ARRANGE: ["Time requested", "warn"],
    ACCEPTED: ["Accepted", "info"],
    PREPARING: [labels?.prepTitle || "In preparation", "progress"],
    READY: ["Ready", "ready"],
    COMPLETED: ["Completed", "done"],
    CANCELLED: ["Cancelled", "danger"],
  }[s] || [s, "muted"];
}
export function paymentStatus(p) {
  return {
    cash: ["Cash · collect at handover", "muted"],
    cash_done: ["Cash received", "progress"],
    momo_pending: ["Mobile money · not paid yet", "warn"],
    momo_sim: ["Mobile money · marked paid (simulated)", "sim"],
    refunded_sim: ["Marked refunded (simulated)", "sim"],
  }[p] || [p, "muted"];
}
export function itemStatus(it) {
  if (it.status === "removed") return [["Removed by IsokoHub", "danger"]];
  const out = [it.status === "draft" ? ["Draft", "warn"] : ["Published", "progress"]];
  if (!it.available) out.push(["Sold out", "muted"]);
  else if (it.stock != null && it.low != null && it.stock <= it.low) out.push([`Low stock (${it.stock})`, "new"]);
  return out;
}
export function promoStatus(s) {
  return { live: ["Live", "ready"], scheduled: ["Scheduled", "info"], expired: ["Expired", "muted"], used_up: ["Used up", "muted"], off: ["Off", "warn"] }[s] || [s, "muted"];
}
export function staffStatus(m) {
  return { active: ["Active", "progress"], invited: [`Invited · expires ${m.expires}`, "info"], suspended: ["Suspended", "warn"], removed: ["Removed", "muted"] }[m.status];
}
export function caseStatus(s) {
  return { "Waiting for you": "new", Open: "info", Resolved: "progress", Closed: "muted" }[s] || "muted";
}
