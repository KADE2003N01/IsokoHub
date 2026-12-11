// Marketplace sectors: how the storefront groups businesses for browsing.
//
// Presentation only. There is no sector column in the database: a business's type is the
// free-text `cuisine` field it chose in Shop settings (ShopForm suggests broad types). A
// business is placed in the first sector whose keywords appear in that text; anything that
// matches none goes to "Other local businesses". Add a sector here and it appears on the
// home page, /categories, /shops and the footer; no backend change is needed.
//
// Images are illustrative photos from src/assets/marketplace (web-sized copies of the
// owner's photos in src/assets/brand). They illustrate a CATEGORY only and must never be
// shown as a particular business's own photo.
import restaurant from "../assets/marketplace/restaurant.jpg";
import generalStore from "../assets/marketplace/general-store.jpg";
import fashionBoutique from "../assets/marketplace/fashion-boutique.jpg";
import shoesWall from "../assets/marketplace/shoes-wall.jpg";
import electronics from "../assets/marketplace/electronics-accessories.jpg";
import furnitureDining from "../assets/marketplace/furniture-dining.jpg";
import welding from "../assets/marketplace/welding.jpg";
import construction from "../assets/marketplace/construction.jpg";
import catering from "../assets/marketplace/catering.jpg";

export { default as heroFashion } from "../assets/marketplace/fashion-dresses.jpg";
export { default as heroWatch } from "../assets/marketplace/watch.jpg";
export { default as heroArmchair } from "../assets/marketplace/furniture-armchair.jpg";
export { default as heroBuffet } from "../assets/marketplace/food-buffet.jpg";
export { default as sellClothing } from "../assets/marketplace/clothing-rack.jpg";
export { default as sellHeels } from "../assets/marketplace/shoes-heels.jpg";
export { default as sellBedroom } from "../assets/marketplace/furniture-bedroom.jpg";

/**
 * Order matters: the first match wins, so specific trades (welding) come before broad ones
 * (hardware), and food comes late so words like "bakery" never pull a hardware shop in.
 * `kind` decides how a business's list is labelled on its page: "menu" (food), "services"
 * or "products".
 */
export const SECTORS = [
  {
    key: "welding",
    label: "Welding & metal fabrication",
    short: "Welding & metal",
    blurb: "Gates, grills, frames and metal repairs",
    image: welding,
    alt: "A welder joining a steel frame, sparks flying",
    kind: "services",
    keywords: ["weld", "metal", "fabricat", "iron", "steel", "gate", "forge"],
  },
  {
    key: "hardware",
    label: "Hardware & construction",
    short: "Hardware",
    blurb: "Building materials, tools and site supplies",
    image: construction,
    alt: "Builders working with steel rebar on a construction site",
    kind: "products",
    keywords: ["hardware", "building", "construction", "cement", "material", "plumb", "paint", "tools", "quincaillerie"],
  },
  {
    key: "furniture",
    label: "Furniture & carpentry",
    short: "Furniture",
    blurb: "Tables, beds, chairs and custom woodwork",
    image: furnitureDining,
    alt: "A wooden dining table with six chairs",
    kind: "products",
    keywords: ["furniture", "carpent", "wood", "joiner", "home decor", "decor", "interior", "upholster", "mattress"],
  },
  {
    key: "electronics",
    label: "Electronics & phones",
    short: "Electronics",
    blurb: "Phones, chargers, accessories and appliances",
    image: electronics,
    alt: "A phone case, power bank, charger, cables and a watch laid out on a dark surface",
    kind: "products",
    keywords: ["electronic", "phone", "mobile", "computer", "laptop", "appliance", "gadget", "tech"],
  },
  {
    key: "fashion",
    label: "Fashion & clothing",
    short: "Fashion",
    blurb: "Clothes, tailoring and fabrics",
    image: fashionBoutique,
    alt: "Dresses displayed on mannequins outside a clothing shop",
    kind: "products",
    keywords: ["fashion", "cloth", "wear", "dress", "tailor", "boutique", "apparel", "textile", "fabric", "shirt"],
  },
  {
    key: "shoes",
    label: "Shoes & accessories",
    short: "Shoes & bags",
    blurb: "Footwear, bags, watches and jewellery",
    image: shoesWall,
    alt: "Rows of shoes and sandals hanging on a shop display",
    kind: "products",
    keywords: ["shoe", "footwear", "sandal", "bag", "watch", "jewel", "accessor"],
  },
  {
    key: "beauty",
    label: "Beauty & personal care",
    short: "Beauty",
    blurb: "Salons, barbers, cosmetics and care products",
    image: null, // no suitable photo in the asset library yet: the tile uses a brand-colour panel
    alt: "",
    kind: "services",
    keywords: ["beauty", "salon", "hair", "barber", "cosmetic", "spa", "nail", "personal care", "skin"],
  },
  {
    key: "groceries",
    label: "Groceries & supermarkets",
    short: "Groceries",
    blurb: "Everyday essentials, household goods and fresh produce",
    image: generalStore,
    alt: "A neighbourhood shop with shelves of groceries and household goods",
    kind: "products",
    keywords: ["grocer", "supermarket", "market", "general store", "provision", "household", "alimentation"],
  },
  {
    key: "services",
    label: "Professional & local services",
    short: "Services",
    blurb: "Repairs, catering, printing, cleaning and more",
    image: catering,
    alt: "Guests being served at a catered buffet",
    kind: "services",
    keywords: ["service", "repair", "clean", "laundry", "print", "photo", "transport", "delivery", "consult", "design", "catering", "event", "garage", "mechanic"],
  },
  {
    key: "food",
    label: "Restaurants & food",
    short: "Food & drink",
    blurb: "Restaurants, cafés, bakeries and drinks",
    image: restaurant,
    alt: "Diners at a busy noodle bar under a neon sign",
    kind: "menu",
    keywords: [
      "restaurant", "café", "cafe", "food", "snack", "juice", "grill", "bakery", "coffee", "healthy", "african",
      "pizza", "burger", "asian", "noodle", "breakfast", "lunch", "drink", "bar", "tea", "cake", "pastry", "brochette", "kitchen",
    ],
  },
];

/** Businesses whose type matches no sector. Shown on /shops; not a browsing tile. */
export const OTHER_SECTOR = {
  key: "other",
  label: "Other local businesses",
  short: "Other",
  blurb: "Businesses that don't fit a category yet",
  image: null,
  alt: "",
  kind: "products",
  keywords: [],
};

const byKey = new Map([...SECTORS, OTHER_SECTOR].map((s) => [s.key, s]));

export const sectorByKey = (key) => byKey.get(key) || null;

/** The sector a business belongs to, from its own business-type text. */
export function sectorOf(vendor) {
  const text = (vendor?.cuisine || "").toLowerCase();
  if (!text) return OTHER_SECTOR;
  return SECTORS.find((s) => s.keywords.some((k) => text.includes(k))) || OTHER_SECTOR;
}

/** Vendors grouped by sector key, every sector present (possibly empty). */
export function groupBySector(vendors) {
  const groups = new Map([...SECTORS, OTHER_SECTOR].map((s) => [s.key, []]));
  for (const v of vendors) groups.get(sectorOf(v).key).push(v);
  return groups;
}

/** What a business's list is called on its page. */
export function listLabel(sector) {
  if (sector.kind === "menu") return "Menu";
  if (sector.kind === "services") return "Services & prices";
  return "Products";
}

/** Public businesses whose name, type, area, description or sector contain `term` (any case). */
export function matchVendors(vendors, term) {
  const t = (term || "").trim().toLowerCase();
  if (!t) return [];
  return vendors.filter((v) => [v.shop_name, v.cuisine, v.location, v.description, sectorOf(v).label].filter(Boolean).join(" ").toLowerCase().includes(t));
}

/** Sectors whose name or short name contain `term`. */
export function matchSectors(term) {
  const t = (term || "").trim().toLowerCase();
  if (!t) return [];
  return SECTORS.filter((s) => `${s.label} ${s.short}`.toLowerCase().includes(t));
}

// ---------------------------------------------------------------------------------------
// Example photos for empty image slots (owner decision 2026-12-11).
// A shop or item with no photo of its own shows an illustrative photo from
// src/assets/marketplace instead of an empty tile. FoodImage ALWAYS labels it "Example photo"
// so it is never taken for the business's real photo (rule D-3). A real upload always wins.
import fashionDresses from "../assets/marketplace/fashion-dresses.jpg";
import watchPhoto from "../assets/marketplace/watch.jpg";
import armchair from "../assets/marketplace/furniture-armchair.jpg";
import bedroom from "../assets/marketplace/furniture-bedroom.jpg";
import clothingRack from "../assets/marketplace/clothing-rack.jpg";
import heels from "../assets/marketplace/shoes-heels.jpg";
import buffet from "../assets/marketplace/food-buffet.jpg";
import { siteImage, GENERAL_PHOTO } from "./siteImages.js";

/** Item-level words that have a closer photo than their sector's. First match wins. */
const ITEM_PHOTOS = [
  [["watch", "clock"], watchPhoto],
  [["heel", "sandal", "women shoe", "ladies shoe"], heels],
  [["dress", "gown", "skirt"], fashionDresses],
  [["chair", "sofa", "couch", "armchair"], armchair],
  [["bed", "mattress", "wardrobe"], bedroom],
  [["shirt", "t-shirt", "trouser", "jean", "jacket", "cloth", "suit"], clothingRack],
  [["buffet", "catering", "platter"], buffet],
];

/**
 * A sector's photo: the Admin Portal replacement (site image "category.<key>") when there is
 * one, else its built-in photo. May be null (Beauty, Other): tiles then use a colour panel.
 */
export const sectorImage = (sector) => (sector ? siteImage(`category.${sector.key}`) : null);

const sectorPhoto = (text) => {
  const s = SECTORS.find((x) => sectorImage(x) && x.keywords.some((k) => text.includes(k)));
  return s ? sectorImage(s) : null;
};

/**
 * The example photo for an empty image slot.
 * `text`: what the thing is (item name + category, or a business type);
 * `vendor`: the business it belongs to, used when the text says nothing useful.
 */
export function examplePhoto({ text = "", vendor = null } = {}) {
  const t = String(text || "").toLowerCase();
  if (t) {
    const hit = ITEM_PHOTOS.find(([words]) => words.some((w) => t.includes(w)));
    if (hit) return hit[1];
    const s = sectorPhoto(t);
    if (s) return s;
  }
  return sectorImage(vendorSector(vendor)) || siteImage("category.other") || GENERAL_PHOTO;
}

/** A business's sector: the API's `sector` key when sent, else worked out from its type. */
const vendorSector = (vendor) => (vendor?.sector && sectorByKey(vendor.sector)) || sectorOf(vendor);

/** Example photo for a business card / cover. */
export const exampleShopPhoto = (vendor) => sectorImage(vendorSector(vendor)) || siteImage("category.other") || GENERAL_PHOTO;

/** Example photo for an item, using its own name/category first, then its business. */
export const exampleItemPhoto = (item, vendor) =>
  examplePhoto({ text: [item?.name, item?.category].filter(Boolean).join(" "), vendor: vendor || item?.vendor || null });
