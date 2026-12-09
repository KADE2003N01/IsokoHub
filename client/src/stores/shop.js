// The shop of the vendor workspace: the vendor's own shop, or, for business staff, the business
// they chose to work in (its id is sent as X-Business-Id on every /vendor request, see useApi).
import { ref, computed } from "vue";
import { defineStore } from "pinia";
import api from "../composables/useApi.js";

export const BUSINESS_KEY = "isoko-business";

export const useShopStore = defineStore("shop", () => {
  const profile = ref(null);
  const loaded = ref(false);
  const newOrders = ref(0);
  // { role: "OWNER" | "STAFF", permissions: [...] } as the server reports it.
  const business = ref(null);
  const businessId = ref(localStorage.getItem(BUSINESS_KEY) || "");
  const isStaff = computed(() => business.value?.role === "STAFF");
  const can = (...perms) => business.value?.role === "OWNER" || perms.some((p) => business.value?.permissions?.includes(p));

  /** Work inside a business as staff ("" = your own shop). */
  function actAs(id) {
    businessId.value = id ? String(id) : "";
    if (businessId.value) localStorage.setItem(BUSINESS_KEY, businessId.value);
    else localStorage.removeItem(BUSINESS_KEY);
    profile.value = null;
    business.value = null;
    loaded.value = false;
  }

  async function load(force = false) {
    if (loaded.value && !force) return profile.value;
    const { data } = await api.get("/vendor/profile");
    profile.value = data.vendor;
    business.value = data.business ?? null;
    loaded.value = true;
    return profile.value;
  }

  async function create(payload) {
    const { data } = await api.post("/vendor/profile", payload);
    profile.value = data.vendor;
    return data.vendor;
  }

  async function update(payload) {
    const { data } = await api.put("/vendor/profile", payload);
    profile.value = data.vendor;
    return data.vendor;
  }

  async function uploadImages(formData) {
    const { data } = await api.post("/vendor/profile/images", formData);
    profile.value = data.vendor;
    return data.vendor;
  }

  async function toggleOpen() {
    const { data } = await api.patch("/vendor/status");
    profile.value = data.vendor;
    return data.vendor;
  }

  function reset() {
    profile.value = null;
    loaded.value = false;
    newOrders.value = 0;
    business.value = null;
  }

  return { profile, loaded, newOrders, business, businessId, isStaff, can, actAs, load, create, update, uploadImages, toggleOpen, reset };
});
