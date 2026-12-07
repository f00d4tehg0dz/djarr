import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// In development, the API and stream come from a running controller/edge.
const target = process.env.DJARR_URL ?? "http://localhost:80";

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
