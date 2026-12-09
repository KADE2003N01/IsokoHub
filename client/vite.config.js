import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";

const API = process.env.API_URL || "http://localhost:3001";

/** A port from the environment, or the default. Anything that isn't 1–65535 stops Vite with a clear message. */
function portFrom(name, fallback) {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(value >= 1 && value <= 65535)) throw new Error(`${name} must be a whole number from 1 to 65535 (got "${raw}")`);
  return value;
}

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  build: { target: "es2022" },
  // Fixed ports only: if a port is busy Vite stops instead of drifting to the next one.
  // CLIENT_URL, email links and the Google callback all point at 5173.
  server: {
    port: portFrom("CLIENT_PORT", 5173),
    strictPort: true,
    proxy: {
      "/api": { target: API, changeOrigin: true },
      "/uploads": { target: API, changeOrigin: true },
    },
  },
  preview: {
    port: portFrom("PREVIEW_PORT", 4173),
    strictPort: true,
    proxy: {
      "/api": { target: API, changeOrigin: true },
      "/uploads": { target: API, changeOrigin: true },
    },
  },
});
