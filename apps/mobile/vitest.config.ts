import { defineConfig } from "vitest/config";

// Only the plain TypeScript modules in src/ are unit-tested; screens need a device.
export default defineConfig({ test: { include: ["src/**/*.test.ts"], environment: "node" } });
