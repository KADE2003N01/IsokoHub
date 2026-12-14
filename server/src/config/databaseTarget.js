const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

function hostOf(raw) {
  try { return new URL(raw).hostname.toLowerCase().replace(/-pooler(?=\.|$)/, ""); }
  catch { return null; }
}

function safeName(raw) {
  try {
    const name = decodeURIComponent(new URL(raw).pathname.slice(1));
    return name.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 63) || "UNKNOWN";
  } catch { return "UNKNOWN"; }
}

export function classifyDatabaseUrl(raw, { offline = false, productionEndpoint = "", testingUrls = [] } = {}) {
  let url;
  try { url = new URL(raw); } catch { return { environment: "UNKNOWN", databaseType: "Unknown", databaseName: "UNKNOWN", host: "UNKNOWN", port: null }; }
  const host = url.hostname.toLowerCase();
  const endpoint = host.replace(/-pooler(?=\.|$)/, "").split(".")[0];
  const databaseName = safeName(raw);
  let environment = "UNKNOWN";
  if (offline && LOOPBACK.has(host) && databaseName === "isokohub_local") environment = "OFFLINE";
  else if (productionEndpoint && endpoint === productionEndpoint.toLowerCase().replace(/-pooler$/, "")) environment = "PRODUCTION";
  else if (testingUrls.some((candidate) => hostOf(candidate) === hostOf(raw))) environment = "TESTING";
  return {
    environment,
    databaseType: environment === "OFFLINE" ? "Local PostgreSQL" : host.endsWith(".neon.tech") ? "Neon PostgreSQL" : "PostgreSQL",
    databaseName,
    host: host.replace(/[^a-zA-Z0-9.:-]/g, "").slice(0, 253) || "UNKNOWN",
    port: Number(url.port || 5432),
  };
}
