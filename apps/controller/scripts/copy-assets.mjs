// Copy locale packs next to the compiled code; tsc only emits .ts files.
import { cpSync } from "node:fs";
cpSync("src/locales", "dist/locales", { recursive: true });
