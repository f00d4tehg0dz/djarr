import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// In development, the API and stream come from a running controller/edge.
const target = process.env.DJARR_URL ?? "http://localhost:80";

// Hosting the web app on its own (Vercel and friends) needs to know where the
// djarr server is; without it the player would look for the API on Vercel.
if (process.env.VERCEL && !process.env.VITE_DJARR_URL) {
  throw new Error("Set VITE_DJARR_URL to your djarr server's public address (e.g. https://radio.example.com) in the Vercel project's environment variables.");
}

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": { target, changeOrigin: true },
      "/stream": { target, changeOrigin: true },
      "/listen.m3u": { target, changeOrigin: true },
    },
  },
  build: { outDir: "dist", sourcemap: true },
  test: {
    // Component tests render into a simulated browser.
    environment: "jsdom",
    setupFiles: ["test/setup.ts"],
  },
});
