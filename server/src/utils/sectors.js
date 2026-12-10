// Marketplace sectors on the server: the same first-keyword-match rule as the storefront
// (client/src/lib/marketplace.js), so "/products?sector=furniture" returns exactly the items of
// the businesses the storefront shows under Furniture. Keep the two keyword lists in step.
//
// There is no sector column: a business's type is the free-text `cuisine` field it chose.

export const SECTOR_KEYWORDS = [
  ["welding", ["weld", "metal", "fabricat", "iron", "steel", "gate", "forge"]],
  ["hardware", ["hardware", "building", "construction", "cement", "material", "plumb", "paint", "tools", "quincaillerie"]],
  ["furniture", ["furniture", "carpent", "wood", "joiner", "home decor", "decor", "interior", "upholster", "mattress"]],
  ["electronics", ["electronic", "phone", "mobile", "computer", "laptop", "appliance", "gadget", "tech"]],
  ["fashion", ["fashion", "cloth", "wear", "dress", "tailor", "boutique", "apparel", "textile", "fabric", "shirt"]],
  ["shoes", ["shoe", "footwear", "sandal", "bag", "watch", "jewel", "accessor"]],
  ["beauty", ["beauty", "salon", "hair", "barber", "cosmetic", "spa", "nail", "personal care", "skin"]],
  ["groceries", ["grocer", "supermarket", "market", "general store", "provision", "household", "alimentation"]],
  ["services", ["service", "repair", "clean", "laundry", "print", "photo", "transport", "delivery", "consult", "design", "catering", "event", "garage", "mechanic"]],
  [
    "food",
    ["restaurant", "café", "cafe", "food", "snack", "juice", "grill", "bakery", "coffee", "healthy", "african", "pizza", "burger", "asian", "noodle", "breakfast", "lunch", "drink", "bar", "tea", "cake", "pastry", "brochette", "kitchen"],
  ],
];

export const SECTOR_KEYS = [...SECTOR_KEYWORDS.map(([k]) => k), "other"];

/** Sector key of a business type text ("other" when nothing matches). */
export function sectorOfType(type) {
  const text = String(type || "").toLowerCase();
  if (!text) return "other";
  for (const [key, words] of SECTOR_KEYWORDS) if (words.some((w) => text.includes(w))) return key;
  return "other";
}
