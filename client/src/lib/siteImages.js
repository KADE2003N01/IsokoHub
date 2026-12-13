// Site images: the platform's own pictures, replaceable in the Admin Portal
// (Marketplace → Site images) by the Platform Owner or an admin with "marketplace.manage".
//
// Every slot has a built-in photo bundled with the app (src/assets/marketplace, the owner's
// photos). GET /site-images returns only the REPLACED slots; anything else, or any failure to
// load them, shows the built-in photo, so pages never wait for or depend on this request.
// Keep the slot keys in step with server/src/platform/marketplace/siteImages.js.
//
// Business photos (shop cover, logo, item photos) are NOT site images: each business uploads
// its own in its Vendor workspace.
import { reactive } from "vue";
import api from "../composables/useApi.js";
import { assetUrl } from "./urls.js";

import restaurant from "../assets/marketplace/restaurant.jpg";
import generalStore from "../assets/marketplace/general-store.jpg";
import fashionBoutique from "../assets/marketplace/fashion-boutique.jpg";
import shoesWall from "../assets/marketplace/shoes-wall.jpg";
import electronics from "../assets/marketplace/electronics-accessories.jpg";
import furnitureDining from "../assets/marketplace/furniture-dining.jpg";
import welding from "../assets/marketplace/welding.jpg";
import construction from "../assets/marketplace/construction.jpg";
import catering from "../assets/marketplace/catering.jpg";
import fashionDresses from "../assets/marketplace/fashion-dresses.jpg";
import watch from "../assets/marketplace/watch.jpg";
import armchair from "../assets/marketplace/furniture-armchair.jpg";
import buffet from "../assets/marketplace/food-buffet.jpg";
import clothingRack from "../assets/marketplace/clothing-rack.jpg";
import heels from "../assets/marketplace/shoes-heels.jpg";
import bedroom from "../assets/marketplace/furniture-bedroom.jpg";

/** Built-in photo per slot (null = the page's own design is used, e.g. a colour panel). */
export const DEFAULTS = {
  "auth.login": buffet,
  "auth.admin": buffet,
  "auth.register.shop": fashionBoutique,
  "auth.register.sell": generalStore,
  "home.hero.1": fashionDresses,
  "home.hero.2": watch,
  "home.hero.3": armchair,
  "home.sell.1": clothingRack,
  "home.sell.2": heels,
  "home.sell.3": bedroom,
  "category.welding": welding,
  "category.hardware": construction,
  "category.furniture": furnitureDining,
  "category.electronics": electronics,
  "category.fashion": fashionBoutique,
  "category.shoes": shoesWall,
  "category.beauty": null,
  "category.groceries": generalStore,
  "category.services": catering,
  "category.food": restaurant,
  "category.other": null,
};

/** The general photo used when a category has no photo at all (example photos only). */
export const GENERAL_PHOTO = generalStore;

const state = reactive({ replaced: {}, loaded: false });
let loading = null;

/** Fetch the replaced slots once (not awaited by pages: built-in photos show meanwhile). */
export function loadSiteImages(force = false) {
  if (loading && !force) return loading;
  loading = api
    .get("/site-images")
    .then(({ data }) => {
      const imgs = data?.images && typeof data.images === "object" ? data.images : {};
      state.replaced = Object.fromEntries(Object.entries(imgs).filter(([k, v]) => k in DEFAULTS && typeof v === "string" && (v.startsWith("/uploads/") || /^https:\/\//.test(v))));
    })
    .catch(() => {
      /* keep the built-in photos */
    })
    .finally(() => {
      state.loaded = true;
    });
  return loading;
}

/** The URL to show for a slot: the replacement when there is one, else the built-in photo. */
export function siteImage(slot) {
  const r = state.replaced[slot];
  return r ? assetUrl(r) : DEFAULTS[slot] ?? null;
}

/** True when the slot shows a replacement rather than the built-in photo. */
export const isReplaced = (slot) => !!state.replaced[slot];
