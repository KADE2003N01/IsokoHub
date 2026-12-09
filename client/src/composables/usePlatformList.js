// Loads a paged Admin Portal list: { items, total, page, pages } from the server.
//   const list = usePlatformList("/customers", () => ({ q: q.value, status: status.value }));
import { reactive } from "vue";
import platformApi from "../lib/platformApi.js";
import { platformError } from "../lib/platformActions.js";

export function usePlatformList(path, params = () => ({})) {
  const state = reactive({ items: [], total: 0, page: 1, pages: 1, loading: false, error: "", extra: {} });
  let seq = 0;
  async function load(page = state.page) {
    const mine = ++seq;
    state.loading = true;
    state.error = "";
    try {
      const clean = Object.fromEntries(Object.entries({ ...params(), page }).filter(([, v]) => v !== "" && v != null));
      const { data } = await platformApi.get(typeof path === "function" ? path() : path, { params: clean });
      if (mine !== seq) return;
      const { items = [], total = items.length, pages = 1, ...extra } = data;
      Object.assign(state, { items, total, page: data.page || page, pages, extra });
    } catch (e) {
      if (mine === seq) state.error = platformError(e);
    } finally {
      if (mine === seq) state.loading = false;
    }
  }
  return Object.assign(state, { load });
}

/** Loads one Admin Portal resource. */
export function usePlatformGet(path) {
  const state = reactive({ data: null, loading: false, error: "" });
  async function load() {
    state.loading = true;
    state.error = "";
    try {
      state.data = (await platformApi.get(typeof path === "function" ? path() : path)).data;
    } catch (e) {
      state.error = platformError(e);
    } finally {
      state.loading = false;
    }
  }
  return Object.assign(state, { load });
}
