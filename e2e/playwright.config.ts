import { defineConfig } from "@playwright/test";

// Expects the stack to be up: `pnpm --filter @djarr/e2e stack:up`.
export default defineConfig({
  testDir: "tests",
  timeout: 240_000,
  expect: { timeout: 30_000 },
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${process.env.E2E_PORT ?? "8088"}`,
    trace: "off",
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  },
});
