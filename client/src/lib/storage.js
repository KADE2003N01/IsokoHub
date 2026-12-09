// Browser storage helpers.
//
// IsokoHub keys use the `isoko-` prefix. Earlier versions of the app used `cb-` keys, so
// migrateKey() moves a value across once:
//   1. If the new key already holds a value, nothing happens (the new key wins).
//   2. Otherwise the old value is copied to the new key.
//   3. The old key is removed only after the new key reads back the same value.
// If storage is unavailable or the write fails, the old key is left untouched, so nothing is lost.

/** Old key → new key, for every key the app migrates. */
export const LEGACY_KEYS = {
  "isoko-cart-v2": "cb-cart-v2",
  "isoko-theme": "cb-theme",
  "isoko-chime": "cb-chime",
};

export function migrateKey(newKey, oldKey = LEGACY_KEYS[newKey]) {
  if (!oldKey) return;
  try {
    if (localStorage.getItem(newKey) !== null) return;
    const old = localStorage.getItem(oldKey);
    if (old === null) return;
    localStorage.setItem(newKey, old);
    if (localStorage.getItem(newKey) === old) localStorage.removeItem(oldKey);
  } catch {
    /* storage unavailable or full: keep the old key */
  }
}
