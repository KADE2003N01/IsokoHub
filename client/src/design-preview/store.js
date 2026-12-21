// DESIGN PREVIEW ONLY. Local state for the Vendor Workspace visual exploration.
// Nothing here talks to the server: every "save" changes only this browser tab's memory.
import { reactive, computed } from "vue";
import { BUSINESSES } from "./data.js";
import { useToast } from "../composables/useToast.js";

export const db = reactive(structuredClone(BUSINESSES));

export const pv = reactive({
  key: "hardware",
  // owner · staff-manage (orders.view + orders.manage) · staff-view (orders.view only)
  role: "owner",
  // ready · empty · loading · error: shown on every page through PvState
  state: "ready",
  open: { hardware: true, beauty: false, bakery: true },
  banners: { ordering: false, suspended: false, twoFactor: false },
});

export const biz = computed(() => db[pv.key]);

const ROLE_PERMS = {
  owner: null,
  "staff-manage": ["orders.view", "orders.manage"],
  "staff-view": ["orders.view"],
};
export const isOwner = computed(() => pv.role === "owner");
export function can(...perms) {
  const mine = ROLE_PERMS[pv.role];
  return !mine || perms.length === 0 || perms.some((p) => mine.includes(p));
}

export function resetPreview() {
  Object.assign(db, structuredClone(BUSINESSES));
}

const toast = useToast();
export function notSaved(message = "Nothing was saved: this is a design preview with sample data.", title = "Design preview") {
  toast.info(message, title, { duration: 4000 });
}
export function done(message) {
  toast.success(`${message} (preview only, not saved)`, "Design preview");
}
