// The one rendering layer of the IsokoHub terminal (scripts/ops). Every command's output goes
// through here unless --json is given:
//
//   table / cards / grid   collections (a table when it fits, cards when it doesn't)
//   record                 one record as Field | Value (long values wrap; nothing is cut off)
//   section / bullets      titled groups and "needs attention" lists
//   detail                 ANY result (read or write) as readable sections: the default for
//                          commands without their own layout, so nothing falls back to JSON
//
// Security: callers mask personal data and redact secrets BEFORE rendering (masked() in cli.js).
// detail() also redacts again by key, at every depth, so a secret can't reach the screen through
// the generic renderer even if a service adds a new field.

import { maskEmail } from "../../src/platform/actors.js";

export const NONE = "—";
const MAX_CELL = 40;
const SHORTENED_NOTE = "  (A value ending in … is shortened. Add --layout cards to see every value in full.)";

// ── Secrets ──
// Keys whose values are never shown, revealed or not. A yes/no flag or a count is never a secret,
// even when its name mentions one ("recoveryCodesLeft: 3", "hasPassword: true").
export const ALWAYS_REDACT = /password|jwt|token|ticket|secret|totp|manual.?key|recovery.?codes?|code_hash|public.?key|private.?key|credential.?id|challenge|enrollment.?pin|^pin$/i;
export const harmless = (k, v) => typeof v === "boolean" || v === null || (typeof v === "number" && /(left|count|keys)$/i.test(k));
export const isSecretKey = (k, v) => ALWAYS_REDACT.test(String(k)) && !harmless(String(k), v);
export const REDACTED = "[redacted]";

/**
 * Removes every secret-named value at any depth (arrays and nested objects included). Unless the
 * owner revealed personal data, an email address under any key naming an email that masking
 * missed is masked too (a second line of defence; masked() in cli.js is the first).
 */
export function scrubSecrets(value, { reveal = false } = {}) {
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (isPlainObject(v)) {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => {
        if (isSecretKey(k, x)) return [k, REDACTED];
        if (!reveal && typeof x === "string" && /e-?mail/i.test(k) && /^[^\s@*]+@[^\s@]+$/.test(x)) return [k, maskEmail(x)];
        return [k, walk(x)];
      }));
    }
    return v;
  };
  return walk(value);
}

// ── Values ──
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);
const isScalar = (v) => v === null || v === undefined || v instanceof Date || typeof v !== "object";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
export const dateTime = (d) => { if (!d) return NONE; const t = new Date(d); return Number.isNaN(t.getTime()) ? String(d) : `${t.toISOString().slice(0, 16).replace("T", " ")} UTC`; };
export const bytes = (n) => (n == null ? NONE : n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

/** Counts by status ({ PENDING: 2, ACCEPTED: 5 }) as "PENDING 2 · ACCEPTED 5", or the empty text. */
export function counts(obj, empty = "None") {
  const e = Object.entries(obj || {}).filter(([, v]) => v !== null && v !== undefined);
  return e.length ? e.map(([k, v]) => `${k} ${v}`).join(" · ") : empty;
}

/** One value as text: "—" for nothing, Yes/No, UTC dates, sizes, lists, compact objects. */
export function fmt(v, key = "") {
  if (v === null || v === undefined || v === "") return NONE;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (v instanceof Date || (typeof v === "string" && ISO.test(v))) return dateTime(v);
  if (typeof v === "number" && /bytes$/i.test(key)) return bytes(v);
  if (Array.isArray(v)) return v.length ? v.map((x) => fmt(x)).join(", ") : "None";
  if (isPlainObject(v)) {
    const e = Object.entries(v);
    return e.length ? e.map(([k, x]) => `${humanize(k)}: ${fmt(x, k)}`).join("; ") : "None";
  }
  return String(v);
}

const LABELS = {
  id: "ID", userRef: "Account ID", ip: "IP address", new30d: "New in last 30 days", last30d: "Last 30 days", last7Days: "Last 7 days",
  lengthHours: "Session length (hours)", rssMB: "Memory (MB)", heapUsedMB: "Heap used (MB)", latencyMs: "Latency (ms)", sha256: "SHA-256",
  manifestId: "Manifest", syncRole: "Sync role", syncRef: "Sync ref",
};
const WORDS = { id: "ID", ip: "IP", url: "URL", totp: "TOTP", "2fa": "2FA", pin: "PIN", mb: "MB", gb: "GB", ms: "ms", utc: "UTC", api: "API", sha256: "SHA-256", pid: "PID", ok: "OK" };
/** "twoFactorEnabledAt" → "Two factor enabled at"; "vendor.shop_name" → "Vendor shop name". */
export function humanize(key) {
  const k = String(key);
  if (LABELS[k]) return LABELS[k];
  const words = k
    .replace(/\./g, " ")
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim()
    .split(/\s+/)
    .map((w) => WORDS[w.toLowerCase()] ?? w.toLowerCase());
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ── Text measurement ──
const len = (s) => [...s].length;
const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const cut = (s, w) => (len(s) > w ? `${[...s].slice(0, Math.max(0, w - 1)).join("")}…` : s);
/** Word-wraps to width w; words longer than w are split. Never loses characters. */
export function wrapText(text, w) {
  const out = [];
  let line = "";
  for (const word of clean(text).split(" ")) {
    let rest = word;
    while (len(rest) > w) {
      if (line) { out.push(line); line = ""; }
      out.push([...rest].slice(0, w).join(""));
      rest = [...rest].slice(w).join("");
    }
    if (!line) line = rest;
    else if (len(line) + 1 + len(rest) <= w) line += ` ${rest}`;
    else { out.push(line); line = rest; }
  }
  if (line || !out.length) out.push(line);
  return out;
}

// ── Tables ──
/**
 * Lays out a bordered table. `wrap` columns (indexes) wrap onto several lines instead of being
 * shortened. With maxWidth the widest columns shrink until the table fits. Returns
 * { text, width, truncated }.
 */
export function layoutTable(rows, cols, { maxWidth, wrap = [], maxCell = MAX_CELL } = {}) {
  const cells = rows.map((r) => cols.map(([, f]) => clean(f(r))));
  const wraps = cols.map((_, i) => wrap.includes(i));
  const widths = cols.map(([h], i) => {
    const longest = Math.max(len(h), ...cells.map((c) => len(c[i])));
    return wraps[i] ? longest : Math.min(Math.max(maxCell, len(h)), longest);
  });
  const total = () => 3 + widths.reduce((a, b) => a + b, 0) + 3 * widths.length;
  if (maxWidth) {
    const min = cols.map(([h], i) => (wraps[i] ? 12 : Math.max(4, Math.min(len(h), 10))));
    while (total() > maxWidth) {
      let widest = -1;
      for (let i = 0; i < widths.length; i++) if (widths[i] > min[i] && (widest < 0 || widths[i] > widths[widest])) widest = i;
      if (widest < 0) break;
      widths[widest]--;
    }
  }
  const numeric = cols.map((_, i) => cells.length > 0 && cells.every((c) => c[i] === "" || /^-?\d+(\.\d+)?$/.test(c[i])));
  let truncated = false;
  const lines = (v, i) => {
    if (wraps[i]) return wrapText(v, widths[i]);
    if (len(v) > widths[i]) truncated = true;
    return [cut(v, widths[i])];
  };
  const pad = (v, i) => (numeric[i] ? v.padStart(widths[i] + v.length - len(v)) : v.padEnd(widths[i] + v.length - len(v)));
  const row = (vals) => {
    const parts = vals.map(lines);
    const height = Math.max(...parts.map((p) => p.length));
    return Array.from({ length: height }, (_, n) => `  │ ${parts.map((p, i) => pad(p[n] ?? "", i)).join(" │ ")} │`).join("\n");
  };
  const rule = (l, m, r, ch = "─") => `  ${l}${widths.map((w) => ch.repeat(w + 2)).join(m)}${r}`;
  const header = `  │ ${cols.map(([h], i) => { const t = cut(h, widths[i]); return t.padEnd(widths[i] + t.length - len(t)); }).join(" │ ")} │`;
  const text = [rule("┌", "┬", "┐"), header, rule("╞", "╪", "╡", "═"), cells.map(row).join(`\n${rule("├", "┼", "┤")}\n`), rule("└", "┴", "┘")].join("\n");
  return { text, width: total(), truncated };
}

/** A bordered table, or the empty message. Shortened values are announced, with the way to see them. */
export function table(rows, cols, { maxWidth, wrap, empty = "  No records found." } = {}) {
  if (!rows.length) return empty;
  const t = layoutTable(rows, cols, { maxWidth, wrap });
  return t.truncated ? `${t.text}\n${SHORTENED_NOTE}` : t.text;
}

/** The same records as boxed cards, every field on its own line, nothing cut off (long values wrap). */
export function cards(rows, cols, title = (r, i) => `Record ${i + 1}`, { maxWidth, empty = "  No records found." } = {}) {
  if (!rows.length) return empty;
  const label = Math.max(...cols.map(([h]) => len(h)));
  const room = Math.max(20, (maxWidth || 100) - label - 8);
  return rows
    .map((r, i) => {
      const head = `  ┌─ ${title(r, i)} `;
      const lines = cols.flatMap(([h, f]) => wrapText(String(f(r) ?? ""), room).map((part, n) => `  │ ${(n ? "" : h).padEnd(label)}  ${part}`));
      return [head + "─".repeat(Math.max(4, 60 - len(head))), ...lines, `  └${"─".repeat(58)}`].join("\n");
    })
    .join("\n");
}

export function layoutOf(ctx) {
  const wanted = String(ctx?.opts?.layout || "auto").toLowerCase();
  if (!["auto", "table", "cards"].includes(wanted)) {
    const e = new Error('--layout must be "table", "cards" or "auto".');
    e.cliError = true;
    throw e;
  }
  return wanted;
}

/**
 * Table or cards: --layout table|cards, or by default a table when it fits the terminal and
 * cards when it doesn't (a wrapped table is unreadable). Output to a file or pipe: a table.
 * --layout table fits the table to the terminal, shortening the widest columns.
 */
export function grid(rows, cols, ctx = {}, { title, empty } = {}) {
  const wanted = layoutOf(ctx);
  if (!rows.length) return empty ?? "  No records found.";
  if (wanted === "cards") return cards(rows, cols, title, { maxWidth: ctx.width });
  if (wanted === "table") return table(rows, cols, { maxWidth: ctx.width });
  const natural = layoutTable(rows, cols);
  if (!ctx.width || natural.width <= ctx.width) return natural.truncated ? `${natural.text}\n${SHORTENED_NOTE}` : natural.text;
  return `${cards(rows, cols, title, { maxWidth: ctx.width })}\n  (Shown as cards: the table is ${natural.width} characters wide, this terminal ${ctx.width}. Use --layout table to force a table, e.g. in a maximised window.)`;
}

// ── Records and sections ──
/**
 * One record as a two-column Field | Value table. Values wrap inside their cell, so nothing is
 * shortened. --layout cards prints plain aligned lines instead. Rows with label null are skipped.
 */
export function record(pairs, ctx = {}, { headers = ["Field", "Value"] } = {}) {
  const rows = pairs.filter((p) => p && p[0] !== null && p[0] !== undefined).map(([k, v]) => [k, v === undefined || v === null || v === "" ? NONE : String(v)]);
  if (!rows.length) return "  Nothing recorded.";
  if (layoutOf(ctx) === "cards") {
    const label = Math.max(...rows.map(([k]) => len(k)));
    const room = Math.max(20, (ctx.width || 100) - label - 6);
    return rows.flatMap(([k, v]) => wrapText(v, room).map((part, n) => `  ${(n ? "" : k).padEnd(label)}   ${part}`)).join("\n");
  }
  return layoutTable(rows, [[headers[0], (r) => r[0]], [headers[1], (r) => r[1]]], { maxWidth: ctx.width || 110, wrap: [1] }).text;
}

export const section = (title, body) => `\n${String(title).toUpperCase()}\n${body}`;
export const bullets = (items, none = "  Nothing needs attention.") => (items?.length ? items.map((i) => `  • ${i}`).join("\n") : none);
export const join = (...parts) => parts.flat().filter((p) => p !== null && p !== undefined && p !== false && p !== "").join("\n");

// ── Generic renderer ──
/** Columns for an array of records: scalar fields, plus one level of nested scalars ("vendor.shop_name"). */
export function autoColumns(items) {
  const keys = [];
  const add = (k) => { if (!keys.includes(k)) keys.push(k); };
  for (const row of items.slice(0, 100)) {
    if (!isPlainObject(row)) continue;
    for (const [k, v] of Object.entries(row)) {
      if (isPlainObject(v)) for (const [k2, v2] of Object.entries(v)) { if (!isPlainObject(v2)) add(`${k}.${k2}`); }
      else add(k);
    }
  }
  const get = (r, path) => path.split(".").reduce((o, p) => (o == null ? o : o[p]), r);
  return keys.map((path) => {
    const last = path.split(".").pop();
    return [humanize(path), (r) => {
      const v = get(r, path);
      if (Array.isArray(v) && v.some((x) => !isScalar(x))) return `${v.length} item(s)`;
      return fmt(v, last);
    }];
  });
}

/** A list: records as a grid, plain values as one line. */
export function listBody(items, ctx = {}, { title, empty = "  None." } = {}) {
  if (!items.length) return empty;
  if (items.every(isScalar)) return `  ${items.map((x) => fmt(x)).join(", ")}`;
  const objs = items.map((x) => (isPlainObject(x) ? x : { value: x }));
  return grid(objs, autoColumns(objs), ctx, { title: title ?? ((r, i) => (r.id !== undefined ? `#${r.id}` : r.reference ?? r.name ?? `Item ${i + 1}`)) });
}

/**
 * Any result as readable sections: scalar fields in a Field | Value table, nested groups as their
 * own sections, lists as tables. A result that is a single wrapper ({ customer: {...} }) takes the
 * wrapper's name as its title. A `message` is printed as a sentence. Secrets are redacted again.
 */
export function detail(data, ctx = {}, { title = "Details", skip = [] } = {}) {
  const out = [];
  const walk = (v, heading, depth) => {
    if (v === null || v === undefined) { out.push(section(heading, "  Not available.")); return; }
    if (isScalar(v)) { out.push(section(heading, record([["Value", fmt(v)]], ctx))); return; }
    if (Array.isArray(v)) { out.push(section(heading, listBody(v, ctx))); return; }
    let entries = Object.entries(v).filter(([k]) => !(depth === 0 && skip.includes(k)));
    // A page of records: the records as a table, then the page line.
    if (Array.isArray(v.items) && typeof v.total === "number") {
      out.push(section(heading, join(listBody(v.items, ctx, { empty: "  No records found." }), `  Page ${v.page ?? 1}/${v.pages ?? 1}, ${v.total} total`)));
      entries = entries.filter(([k]) => !["items", "page", "pages", "total", "pageSize"].includes(k));
      if (!entries.length) return;
      heading = `${heading} › more`;
    }
    if (depth === 0 && entries.length === 1 && isPlainObject(entries[0][1])) { walk(entries[0][1], humanize(entries[0][0]), 0); return; }
    const flat = [];
    const nested = [];
    let message = null;
    for (const [k, x] of entries) {
      if (k === "message" && typeof x === "string") message = x;
      else if (isScalar(x) || (Array.isArray(x) && x.every(isScalar))) flat.push([humanize(k), fmt(x, k)]);
      else if (isPlainObject(x) && !Object.keys(x).length) flat.push([humanize(k), "None"]);
      else nested.push([k, x]);
    }
    if (message || flat.length) out.push(section(heading, join(message && `  ${message}`, flat.length && record(flat, ctx))));
    // A level with nothing of its own keeps its name in its children's headings ("Receipt › Entries").
    const own = !!(message || flat.length);
    for (const [k, x] of nested) walk(x, depth === 0 && own ? humanize(k) : `${heading} › ${humanize(k)}`, depth + 1);
  };
  walk(scrubSecrets(data, { reveal: !!ctx.reveal }), title, 0);
  return out.join("\n");
}
