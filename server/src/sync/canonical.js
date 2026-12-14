// RFC 8785 JSON Canonicalization Scheme (JCS), as required by validation report §G.1.
//   - object members sorted by the UTF-16 code units of their keys, recursively
//     (JavaScript's default string sort compares UTF-16 code units)
//   - no insignificant whitespace; array order preserved
//   - numbers in ECMAScript shortest round-trip form (JSON.stringify does this; -0 -> 0)
//   - strings with the minimal JSON escaping JSON.stringify produces
// Non-finite numbers, undefined, functions, symbols and BigInt are refused: every payload field
// must be emitted explicitly (null when missing), never silently dropped.

export class CanonicalizationError extends Error {}

function serialize(value, path) {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new CanonicalizationError(`Non-finite number at ${path}`);
      return JSON.stringify(value);
    case "string":
      return JSON.stringify(value);
    case "object": {
      if (value instanceof Date) throw new CanonicalizationError(`Date object at ${path}: convert to an ISO string first`);
      if (Array.isArray(value)) return `[${value.map((v, i) => serialize(v, `${path}[${i}]`)).join(",")}]`;
      const keys = Object.keys(value).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${serialize(value[k], `${path}.${k}`)}`).join(",")}}`;
    }
    default:
      throw new CanonicalizationError(`Unsupported ${typeof value} at ${path}`);
  }
}

/** Canonical JSON text. */
export function canonicalize(value) {
  return serialize(value, "$");
}

/** Canonical UTF-8 bytes. */
export function canonicalBytes(value) {
  return Buffer.from(canonicalize(value), "utf8");
}

/** ISO-8601 UTC with milliseconds, or null (§G.1 value rules). */
export function isoOrNull(value) {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) throw new CanonicalizationError("Invalid timestamp");
  return d.toISOString();
}
