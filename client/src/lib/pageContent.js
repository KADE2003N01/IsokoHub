// Photos, videos and text blocks placed on the public pages (Admin Portal → Website → Page content).
// Loaded once at start-up, like site images. If the request fails, every spot is empty and the
// pages look exactly as they do without this feature.
import { ref } from "vue";
import api from "../composables/useApi.js";

const spots = ref({});
let loading = null;

export function loadPageContent(force = false) {
  if (loading && !force) return loading;
  loading = api
    .get("/page-content")
    .then(({ data }) => {
      spots.value = data?.spots && typeof data.spots === "object" ? data.spots : {};
    })
    .catch(() => {})
    .finally(() => {
      if (force) loading = null;
    });
  return loading;
}

/** Today in the visitor's own time zone, as YYYY-MM-DD. */
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** True when a block's optional date window includes `day`. */
export const inWindow = (b, day = today()) => (!b.from || b.from <= day) && (!b.until || b.until >= day);

/** The blocks to show in one spot right now. */
export const spotBlocks = (spot) => (spots.value[spot] || []).filter((b) => inWindow(b));
