import { defineConfig } from "vitest/config";

// logLevel error: the vendored x402 dist references sourcemaps that npm does not ship (vite would warn per chunk).
export default defineConfig({ logLevel: "error", test: { testTimeout: 30_000 } });
