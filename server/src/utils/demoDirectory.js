// Which accounts and shops are demo, with fail-safe caching. Pure (no database): demo.js wires it
// to Prisma and the settings, and the unit tests wire it to fakes.
//
// Fail-safe rules:
//   - A failed read (settings or accounts) never empties the list. The last list that was read
//     successfully (last-known-good) stays in force, however old, until a read succeeds again.
//   - With no last-known-good (e.g. the first read after start-up fails), the directory throws
//     DemoStatusUnavailable: callers refuse the request (503) instead of assuming "no demo accounts".
//   - A stored value that isn't a list of ids counts as a failed read, not as an empty list.
//   - `demo.edits_enabled` follows the same rules; with no last-known-good it is treated as OFF
//     (read-only is the safe side).
//   - Concurrent refreshes share one read.

export class DemoStatusUnavailable extends Error {
  constructor(cause) {
    super("Demo account status can't be confirmed right now.");
    this.name = "DemoStatusUnavailable";
    this.code = "DEMO_STATUS_UNAVAILABLE";
    this.statusCode = 503;
    this.cause = cause;
  }
}

const validIds = (raw) => Array.isArray(raw) && raw.every((n) => Number.isSafeInteger(n) && n > 0);

/**
 * readIds():          the `demo.account_ids` setting (throws on failure).
 * readEdits():        the `demo.edits_enabled` setting (throws on failure).
 * findDemoUsers(ids): ids of the listed accounts that qualify as demo (throws on failure).
 * findShops(userIds): [{ id, user_id }] shops owned by those accounts (throws on failure).
 * onStale(error):     told when a refresh failed and the last-known-good list is used.
 */
export function createDemoDirectory({ readIds, readEdits, findDemoUsers, findShops, ttlMs = 30_000, now = () => Date.now(), onStale = () => {} }) {
  let good = null; // { key, at, users: Set, vendors: Set }
  let inflight = null;
  let editsGood = null; // { value, at }

  async function refresh() {
    const raw = await readIds();
    if (!validIds(raw)) throw new Error("demo.account_ids is not a list of account ids");
    const listed = [...new Set(raw)].sort((a, b) => a - b);
    const key = listed.join(",");
    if (good && good.key === key && good.at > now() - ttlMs) return good;
    let users = new Set();
    let vendors = new Set();
    if (listed.length) {
      users = new Set(await findDemoUsers(listed));
      if (users.size) vendors = new Set((await findShops([...users])).map((s) => s.id));
    }
    good = { key, at: now(), users, vendors };
    return good;
  }

  async function load() {
    if (good && good.at > now() - ttlMs) return good;
    inflight ||= refresh().finally(() => { inflight = null; });
    try {
      return await inflight;
    } catch (error) {
      if (good) {
        onStale(error);
        return good; // last-known-good: a failed refresh never empties the list
      }
      throw new DemoStatusUnavailable(error);
    }
  }

  async function editsEnabled() {
    if (editsGood && editsGood.at > now() - ttlMs) return editsGood.value;
    try {
      const raw = await readEdits();
      if (typeof raw !== "boolean") throw new Error("demo.edits_enabled is not on/off");
      editsGood = { value: raw, at: now() };
      return raw;
    } catch (error) {
      if (editsGood) {
        onStale(error);
        return editsGood.value;
      }
      return false; // unknown → read-only
    }
  }

  return {
    load,
    editsEnabled,
    accountIds: async () => (await load()).users,
    vendorIds: async () => (await load()).vendors,
    isDemoUser: async (id) => (await load()).users.has(Number(id)),
    /** Forget everything, including the last-known-good list (tests only). */
    reset() {
      good = null;
      editsGood = null;
      inflight = null;
    },
  };
}
