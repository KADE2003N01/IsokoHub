// Order documents (Stage 2): shared labels and helpers for every document page.
// Times on documents are always Kigali time, whatever the reader's device is set to.
const KIGALI = "Africa/Kigali";
const DT = new Intl.DateTimeFormat("en-GB", { timeZone: KIGALI, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const D = new Intl.DateTimeFormat("en-GB", { timeZone: KIGALI, day: "numeric", month: "short", year: "numeric" });

/** "22 Dec 2026, 19:50" in Kigali time; "—" when there's no value. */
export const kigali = (d) => (d ? DT.format(new Date(d)) : "—");
/** "22 Dec 2026" for a YYYY-MM-DD Kigali day or an instant. */
export const kigaliDate = (d) => (d ? D.format(typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T12:00:00+02:00`) : new Date(d)) : "—");
/** Today's date in Kigali as YYYY-MM-DD. */
export const kigaliToday = () => new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
export const addDays = (day, n) => new Date(new Date(`${day}T12:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);

export const EVIDENCE = {
  SIMULATED: "Simulated in the app — no money was moved",
  RECORDED_BY_SHOP: "Recorded by the shop as received in cash",
  PROVIDER_CONFIRMED: "Confirmed by the payment provider",
};
export const BY = { CUSTOMER: "the customer", VENDOR: "the shop", ADMIN: "IsokoHub" };
export const CANCELLED_BY = { CUSTOMER: "The customer", VENDOR: "The shop", ADMIN: "IsokoHub" };

/** Where a document lives, for the customer or for the vendor. */
export const documentPath = (audience, orderId, type) => (audience === "vendor" ? `/vendor/orders/${orderId}/documents/${type}` : `/orders/${orderId}/documents/${type}`);

/** File name the browser suggests when the document is saved as a PDF. */
export const pdfName = (title, ref) => `${title.replace(/\s+/g, "-")}-${String(ref || "").replace(/[^\w-]+/g, "")}`;

/** Periods offered on the report pages. */
export function periodPresets() {
  const today = kigaliToday();
  const [y, m] = today.split("-").map(Number);
  const first = `${y}-${String(m).padStart(2, "0")}-01`;
  const prevFirst = m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`;
  return [
    { key: "month", label: "This month", from: first, to: today },
    { key: "last-month", label: "Last month", from: prevFirst, to: addDays(first, -1) },
    { key: "30", label: "Last 30 days", from: addDays(today, -29), to: today },
    { key: "year", label: "This year", from: `${y}-01-01`, to: today },
  ];
}
