const rwfFmt = new Intl.NumberFormat("en-US");

export const rwf = (n) => `${rwfFmt.format(Math.round(n || 0))} RWF`;
export const num = (n) => rwfFmt.format(Math.round(n || 0));

const valid = (d) => d !== null && d !== undefined && d !== "" && !Number.isNaN(new Date(d).getTime());

// The one timestamp style for the whole app: "Tue, Dec 8, 2026, 09:19 PM".
const STAMP = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
const DATE_ONLY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const CLOCK = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hour12: true });

/** Full timestamp: "Tue, Dec 8, 2026, 09:19 PM" ("" when there is no date). */
export function stamp(d) {
  return valid(d) ? STAMP.format(new Date(d)) : "";
}

/** For values that are a calendar day with no time (e.g. "2026-12-20"): "Sun, Dec 20, 2026". */
export function dateOnly(d) {
  if (!valid(d)) return "";
  const x = typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00`) : new Date(d);
  return DATE_ONLY.format(x);
}

/** Time of day: "09:19 PM". */
export function clock(d) {
  return valid(d) ? CLOCK.format(new Date(d)) : "";
}

export function shortDate(d) {
  return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function dayLabel(d) {
  const date = new Date(d);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === y.toDateString()) return "Yesterday";
  return date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

export function when(d) {
  return stamp(d);
}

/** Reference ID for a job application, shown instead of the raw database number. */
export const appRef = (id) => `APP-${String(id).padStart(6, "0")}`;

export function ago(d) {
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.round(h / 24);
  if (days < 7) return `${days} d ago`;
  if (days < 60) return `${Math.round(days / 7)} wk ago`;
  return shortDate(d);
}

/** Minutes from now until d (negative when past). */
export function minutesUntil(d) {
  return Math.round((new Date(d).getTime() - Date.now()) / 60000);
}

/**
 * Presence line for someone who is offline (24-hour clock, local time):
 *   null -> "Never seen"; "Last seen just now" / "5 min ago" / "today at 14:20" /
 *   "yesterday at 09:10" / "Mon at 18:05" (this week) / "12 Dec 2026".
 */
export function lastSeen(d, now = new Date()) {
  if (!valid(d)) return "Never seen";
  const t = new Date(d);
  const s = Math.max(0, Math.round((now.getTime() - t.getTime()) / 1000));
  if (s < 60) return "Last seen just now";
  if (s < 3600) return `Last seen ${Math.floor(s / 60)} min ago`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(t)) / 86400000);
  if (days === 0) return `Last seen today at ${hhmm24(t)}`;
  if (days === 1) return `Last seen yesterday at ${hhmm24(t)}`;
  if (days < 7) return `Last seen ${t.toLocaleDateString("en-GB", { weekday: "short" })} at ${hhmm24(t)}`;
  return `Last seen ${t.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
}

export function initials(name = "") {
  return name
    .replace(/[^A-Za-z\s]/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
}

// Status names follow the project brief (§2.4); `help` tells the customer what happens next.
export const STATUS = {
  SUBMITTED: { label: "Submitted", short: "New", tone: "honey", help: "Sent to the shop. You can still cancel until they accept." },
  ACCEPTED: { label: "Accepted", short: "Accepted", tone: "sky", help: "The shop has your order and will start on it soon." },
  PREPARING: { label: "Preparing", short: "Preparing", tone: "plum", help: "The shop is getting your order ready." },
  READY: { label: "Ready", short: "Ready", tone: "forest", help: "Collect it from the shop and show your pickup code." },
  COMPLETED: { label: "Completed", short: "Completed", tone: "muted", help: "Completed. Thank you for your order." },
  CANCELLED: { label: "Cancelled", short: "Cancelled", tone: "chili", help: "This order won't go ahead." },
};

export const PAYMENT = {
  MOMO: "MTN MoMo",
  AIRTEL: "Airtel Money",
  CASH: "Cash",
};

/** Is the shop inside its posted hours right now? A shop without fixed hours always is
 *  (whether it takes orders is then only its own on/off switch, `is_open`). */
export function withinHours(v, at = new Date()) {
  if (v?.fixed_hours === false) return true;
  const m = at.getHours() * 60 + at.getMinutes();
  const toM = (s) => {
    const [h, mm] = s.split(":").map(Number);
    return h * 60 + mm;
  };
  return m >= toM(v.opens_at) && m <= toM(v.closes_at);
}

// ── Scheduling (arranged collection / delivery) ──────────────────
// Appointments are always shown with a 24-hour clock: "Mon 22 Dec 2026, 15:30".
const APPT_DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const pad2 = (n) => String(n).padStart(2, "0");
export const hhmm24 = (d) => (valid(d) ? `${pad2(new Date(d).getHours())}:${pad2(new Date(d).getMinutes())}` : "");
export const apptDay = (d) => (valid(d) ? APPT_DAY.format(new Date(d)) : "");
export const appt = (d) => (valid(d) ? `${apptDay(d)}, ${hhmm24(d)}` : "—");

export const FULFILMENT = {
  PICKUP_SLOT: { label: "Pickup slot", short: "Pickup slot", noun: "pickup", help: "Collect it at a 10-minute time today." },
  PICKUP_ARRANGED: { label: "Pickup by arrangement", short: "Pickup (arranged)", noun: "collection", help: "You and the shop agree a date and time to collect it." },
  DELIVERY_ARRANGED: { label: "Delivery by arrangement", short: "Delivery", noun: "delivery", help: "The shop brings it to your address at an agreed date and time." },
};

/** The ways a shop lets customers receive orders (a shop always has at least one). */
export function shopMethods(v) {
  if (!v) return ["PICKUP_SLOT"];
  const out = [];
  if (v.pickup_slots !== false) out.push("PICKUP_SLOT");
  if (v.pickup_arranged) out.push("PICKUP_ARRANGED");
  if (v.delivery_arranged) out.push("DELIVERY_ARRANGED");
  return out.length ? out : ["PICKUP_SLOT"];
}

/** Short hours line for a shop: "07:00–20:00" or "No fixed hours". */
export const hoursText = (v) => (v?.fixed_hours === false ? "No fixed hours · by arrangement" : v?.opens_at && v?.closes_at ? `${v.opens_at}–${v.closes_at}` : "");

/**
 * Where an arranged order's appointment stands, worded for the person looking at it.
 * Never presents an unconfirmed time as agreed. `viewer`: "customer" | "vendor".
 */
export function scheduleState(o, viewer = "customer") {
  if (!o || o.fulfilment === "PICKUP_SLOT" || !o.schedule_status) return null;
  const mine = (by) => (viewer === "customer" ? by === "CUSTOMER" : by === "VENDOR");
  const changed = o.schedule_events?.length && o.schedule_events[o.schedule_events.length - 1].kind === "CHANGED";
  switch (o.schedule_status) {
    case "REQUESTED":
      return viewer === "customer"
        ? { key: "REQUESTED", label: "Requested — awaiting vendor confirmation", tone: "honey" }
        : { key: "REQUESTED", label: "Requested — confirm or propose a time", tone: "honey" };
    case "REVIEWING":
      return { key: "REVIEWING", label: viewer === "customer" ? "Vendor reviewing" : "Reviewing — no time agreed yet", tone: "sky" };
    case "PROPOSED":
      if (mine(o.proposal_by)) return { key: "PROPOSED", label: changed ? "Change proposed — awaiting customer response" : "Alternative proposed — awaiting customer response", tone: "plum" };
      return viewer === "customer"
        ? { key: "PROPOSED", label: changed ? "The shop needs to change the time — your answer is needed" : "Alternative proposed — your answer is needed", tone: "plum" }
        : { key: "PROPOSED", label: "Customer proposed a time", tone: "plum" };
    case "CONFIRMED":
      if (o.status === "COMPLETED") return { key: "COMPLETED", label: "Completed", tone: "muted" };
      if (o.status === "READY") return { key: "READY", label: `Ready for ${FULFILMENT[o.fulfilment].noun}`, tone: "forest" };
      return { key: "CONFIRMED", label: "Confirmed", tone: "forest" };
    case "CANCELLED":
      return { key: "CANCELLED", label: "Arrangement cancelled — a new time is needed", tone: "chili" };
    default:
      return null;
  }
}

export const SCHEDULE_EVENT = {
  REQUESTED: "Time requested",
  ESTIMATED: "Production estimate",
  CONFIRMED: "Time confirmed",
  PROPOSED: "Alternative proposed",
  CHANGED: "Change proposed",
  ACCEPTED: "Proposal accepted",
  DECLINED: "Proposal declined",
  CANCELLED: "Arrangement cancelled",
};
export const NOTICE = { SENT: "email sent", CAPTURED: "email captured locally (not sent)", FAILED: "email failed", NONE: "no email address" };
